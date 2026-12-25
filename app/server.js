const crypto = require('crypto');
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const WebSocket = require('ws');
const { createGameAuth, registerSiteRoutes, users, createStaticOptions } = require('./shared');
const {
  verifyImageMagicBytes,
  isAllowedWsOrigin,
  createIpConnLimiter,
  createSlidingWindowLimiter,
  createAntiCheatGuard
} = require('./shared/security');

// 统一加固 WS：关闭压缩防 RSV1 帧异常，并默认限制单帧最大 64KB 防 OOM 攻击
const WS_MAX_PAYLOAD = Math.max(8192, Number(process.env.WS_MAX_PAYLOAD) || 64 * 1024);
if (!WebSocket.__patchedNoDeflate) {
  const OrigServer = WebSocket.Server;
  WebSocket.Server = function PatchedServer(options, callback) {
    const opts = options && typeof options === 'object'
      ? { maxPayload: WS_MAX_PAYLOAD, ...options, perMessageDeflate: false }
      : options;
    return new OrigServer(opts, callback);
  };
  WebSocket.Server.prototype = OrigServer.prototype;
  WebSocket.__patchedNoDeflate = true;
}

const enabledGames = users.getEnabledGames();
const GAME_ATTACHERS = {
  huolong: () => require('./games/huolong'),
  gomoku: () => require('./games/gomoku'),
  xiangqi: () => require('./games/xiangqi'),
  go: () => require('./games/go')
};

// 仅在对应棋类启用时加载对应 AI 引擎（纯攉龙模式零引擎开销）
const loadedEngines = [];
const engineRefs = {};
if (enabledGames.includes('go')) {
  const goEngine = require('./engines/katago');
  goEngine.init();
  loadedEngines.push(goEngine);
  engineRefs.katago = goEngine;
}
if (enabledGames.includes('xiangqi')) {
  const xqEngine = require('./engines/pikafish');
  loadedEngines.push(xqEngine);
  engineRefs.pikafish = xqEngine;
}
if (enabledGames.includes('gomoku')) {
  const gmEngine = require('./engines/rapfi');
  loadedEngines.push(gmEngine);
  engineRefs.rapfi = gmEngine;
}

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);
server.headersTimeout = 15000;
server.requestTimeout = 30000;
server.keepAliveTimeout = 65000;

if (process.env.TRUST_PROXY === '1' || process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// 基础安全响应头
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  next();
});

const jsonDefault = express.json({ limit: '1mb' });
const jsonFeedback = express.json({ limit: '20mb' });
app.use((req, res, next) => {
  if (req.path === '/api/huolong/feedback') return jsonFeedback(req, res, next);
  return jsonDefault(req, res, next);
});

const useSecureCookies = () =>
  process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === '1';

const auth = createGameAuth({
  cookieName: 'site_token',
  useSecureCookies
});

const SHUTDOWN_LOGOUT_REASON = '服务器已关闭，请重新登录';
let isShuttingDown = false;

const GZIP_MIN_BYTES = 1024;
const GZIP_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const COMPRESSIBLE_TYPE_RE = /^(?:text\/|application\/(?:javascript|x-javascript|json|xml)|image\/svg\+xml)/i;
const SKIP_GZIP_EXT_RE = /\.(?:png|jpe?g|gif|webp|ico|woff2?|mp3|ogg|wav|zip|gz)$/i;

// 轻量内置 Gzip 压缩中间件：针对支持 gzip 的 GET 文本/脚本/样式/JSON 响应（>1KB）压缩，透传 304 与二进制流
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.headers.range) return next();
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding)) return next();
  if (SKIP_GZIP_EXT_RE.test(req.path || '')) return next();

  const origWrite = res.write;
  const origEnd = res.end;
  const chunks = [];
  let totalBytes = 0;
  let passthrough = false;
  let decided = false;

  const toBuffer = (chunk, encoding) => {
    if (Buffer.isBuffer(chunk)) return chunk;
    if (ArrayBuffer.isView(chunk)) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return Buffer.from(String(chunk), encoding || 'utf8');
  };

  const canBufferAndCompress = () => {
    if (res.headersSent) return false;
    const status = res.statusCode;
    if (status < 200 || status >= 300 || status === 204 || status === 206) return false;
    if (res.getHeader('Content-Encoding')) return false;
    const ct = String(res.getHeader('Content-Type') || '');
    return COMPRESSIBLE_TYPE_RE.test(ct);
  };

  const flushToOrigWrite = () => {
    passthrough = true;
    for (let i = 0; i < chunks.length; i++) {
      origWrite.call(res, chunks[i]);
    }
    chunks.length = 0;
  };

  res.write = function gzipWrite(chunk, enc, callback) {
    if (passthrough) return origWrite.apply(res, arguments);

    let encoding = 'utf8';
    let cb = null;
    if (typeof enc === 'function') {
      cb = enc;
    } else {
      if (typeof enc === 'string' && enc) encoding = enc;
      if (typeof callback === 'function') cb = callback;
    }

    if (!decided) {
      decided = true;
      if (!canBufferAndCompress()) {
        passthrough = true;
        return origWrite.apply(res, arguments);
      }
    }

    if (chunk != null && chunk.length > 0) {
      const buf = toBuffer(chunk, encoding);
      totalBytes += buf.length;
      if (totalBytes > GZIP_MAX_BUFFER_BYTES) {
        flushToOrigWrite();
        return origWrite.call(res, buf, cb);
      }
      chunks.push(buf);
    }
    if (cb) cb();
    return true;
  };

  res.end = function gzipEnd(chunk, enc, callback) {
    if (passthrough) return origEnd.apply(res, arguments);

    let data = null;
    let encoding = 'utf8';
    let cb = null;
    if (typeof chunk === 'function') {
      cb = chunk;
    } else if (chunk != null) {
      data = chunk;
      if (typeof enc === 'function') {
        cb = enc;
      } else {
        if (typeof enc === 'string' && enc) encoding = enc;
        if (typeof callback === 'function') cb = callback;
      }
    }

    if (!decided) {
      decided = true;
      if (!canBufferAndCompress()) {
        passthrough = true;
        return origEnd.apply(res, arguments);
      }
    }

    if (data != null && data.length > 0) {
      const buf = toBuffer(data, encoding);
      totalBytes += buf.length;
      if (totalBytes > GZIP_MAX_BUFFER_BYTES) {
        flushToOrigWrite();
        return origEnd.call(res, buf, cb);
      }
      chunks.push(buf);
    }

    if (chunks.length === 0) {
      return origEnd.call(res, cb);
    }

    const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    chunks.length = 0;

    if (body.length > GZIP_MIN_BYTES && !res.headersSent && !res.getHeader('Content-Encoding')) {
      try {
        const compressed = zlib.gzipSync(body);
        res.setHeader('Content-Encoding', 'gzip');
        res.vary('Accept-Encoding');
        res.removeHeader('Content-Length');
        res.setHeader('Content-Length', compressed.length);
        return origEnd.call(res, compressed, cb);
      } catch (_) {
        // 压缩异常时降级透传原文
      }
    }

    return origEnd.call(res, body, cb);
  };

  next();
});

// 站点静态：登录页、公共 JS/CSS
const siteStaticOpts = createStaticOptions('1h');
app.use('/js', express.static(path.join(__dirname, 'public', 'js'), siteStaticOpts));
app.use('/css', express.static(path.join(__dirname, 'public', 'css'), siteStaticOpts));

app.get('/', (req, res) => res.redirect('/login.html'));

app.get('/login.html', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/replay.html', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'replay.html'));
});

const GAME_LIST = ['huolong', 'gomoku', 'xiangqi', 'go'];
GAME_LIST.forEach((g) => {
  app.get(`/${g}/login.html`, (req, res) => res.redirect('/login.html'));
});

const huolongIndexPath = path.join(__dirname, 'public', 'huolong', 'index.html');

// 攉龙大厅：注入兜底脚本（基于 mtime 缓存，避免每次请求同步读盘）
let cachedHuolongIndexHtml = null;
let cachedHuolongIndexMtime = -1;
function getHuolongIndexHtml() {
  const stat = fs.statSync(huolongIndexPath);
  if (cachedHuolongIndexHtml !== null && stat.mtimeMs === cachedHuolongIndexMtime) {
    return cachedHuolongIndexHtml;
  }
  let html = fs.readFileSync(huolongIndexPath, 'utf8');
  if (!html.includes('/js/lobby-bridge.js')) {
    html = html.replace('</body>', '  <script src="/js/lobby-bridge.js"></script>\n</body>');
  }
  cachedHuolongIndexHtml = html;
  cachedHuolongIndexMtime = stat.mtimeMs;
  return html;
}

app.get('/huolong/index.html', (req, res) => {
  const sess = auth.getSession(req);
  if (!auth.validateRoomAccess(req, sess, { htmlName: 'index.html', target: 'home', game: 'huolong' })) {
    return res.redirect('/login.html');
  }
  try {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(getHuolongIndexHtml());
  } catch (e) {
    console.error('读取攉龙大厅失败', { error: e.message });
    res.redirect('/login.html');
  }
});

function kickGameSessions(gameExport, username, reason = '账号已经在其他地方登录') {
  const wss = gameExport && gameExport.wss;
  if (!wss) return;
  wss.clients.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN && ws.playerName === username) {
      try {
        ws.send(JSON.stringify({ type: 'forcedLogout', reason }));
        ws.close();
      } catch (_) {}
    }
  });
}

const ipConnLimiter = createIpConnLimiter(Number(process.env.WS_MAX_CONN_PER_IP) || 30);
const gamesMap = {};
let allGames = [];

const antiCheat = createAntiCheatGuard({
  onAutoKick: (username, reason) => {
    allGames.forEach(({ instance }) => kickGameSessions(instance, username, reason));
  }
});

const deps = {
  auth,
  users,
  security: {
    antiCheat,
    verifyImageMagicBytes,
    createSlidingWindowLimiter
  }
};

enabledGames.forEach((name) => {
  const mod = GAME_ATTACHERS[name]();
  gamesMap[name] = mod.attach(app, server, deps);
});
allGames = enabledGames.map((name) => ({ name, instance: gamesMap[name] }));

// 其他游戏大厅：统一认证（放在 attach 之后确保覆盖静态文件中间件）
function serveGameIndex(req, res, game, indexPath) {
  const sess = auth.getSession(req);
  if (!auth.validateRoomAccess(req, sess, { htmlName: 'index.html', target: 'home', game })) {
    return res.redirect('/login.html');
  }
  try {
    res.sendFile(indexPath);
  } catch (e) {
    console.error(`读取${game}大厅失败`, { error: e.message });
    res.redirect('/login.html');
  }
}

['gomoku', 'xiangqi', 'go'].forEach((g) => {
  if (!gamesMap[g]) return;
  const indexPath = path.join(__dirname, 'public', g, 'index.html');
  app.get(`/${g}/index.html`, (req, res) => serveGameIndex(req, res, g, indexPath));
});

// 统一 WebSocket 升级路由（含跨站 Origin 防护与单 IP 并发连接限制）
server.on('upgrade', (req, socket, head) => {
  const pathname = (req.url || '').split('?')[0];
  const match = pathname.match(/^\/ws\/(huolong|gomoku|xiangqi|go)$/);
  const target = match && gamesMap[match[1]];
  if (!target || !target.wss) {
    socket.destroy();
    return;
  }

  const clientIp = ipConnLimiter.getClientIp(req);
  if (!isAllowedWsOrigin(req)) {
    antiCheat.recordViolation({
      ip: clientIp,
      game: match[1],
      type: 'ws_origin_blocked',
      detail: `跨站 Origin 拦截: ${String(req.headers.origin || '').slice(0, 80)}`
    });
    try { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); } catch (_) {}
    socket.destroy();
    return;
  }

  const acq = ipConnLimiter.tryAcquire(clientIp);
  if (!acq.ok) {
    try { socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); } catch (_) {}
    socket.destroy();
    return;
  }

  let released = false;
  const releaseIp = () => {
    if (released) return;
    released = true;
    ipConnLimiter.release(clientIp);
  };
  socket.once('close', releaseIp);

  target.wss.handleUpgrade(req, socket, head, (ws) => {
    ws.once('close', releaseIp);
    target.wss.emit('connection', ws, req);
  });
});

function collectRuntimeStats() {
  const gamesSummary = {};
  let onlineWs = 0;
  allGames.forEach(({ name, instance }) => {
    const roomValues = Object.values(instance.rooms || {});
    const activeRooms = roomValues.filter(r => r && Array.isArray(r.players) && r.players.length > 0).length;
    const wsCount = instance.wss && instance.wss.clients ? instance.wss.clients.size : 0;
    onlineWs += wsCount;
    gamesSummary[name] = { roomCount: roomValues.length, activeRooms, wsCount };
  });
  const mem = process.memoryUsage();
  const rssMb = Math.round(mem.rss / 1024 / 1024);
  const heapUsedMb = Math.round(mem.heapUsed / 1024 / 1024);
  return {
    onlineWs,
    uptimeSec: Math.floor(process.uptime()),
    memoryMb: rssMb,
    memoryMB: { rss: rssMb, heapUsed: heapUsedMb },
    games: gamesSummary
  };
}

registerSiteRoutes(app, auth, {
  onResetSession: (username) => {
    allGames.forEach(({ instance }) => kickGameSessions(instance, username));
  },
  getStats: () => collectRuntimeStats(),
  getSecuritySnapshot: () => antiCheat.getSecuritySnapshot()
});

app.get('/api/lobby/:game/rooms', (req, res) => {
  const gameName = req.params.game;
  const target = gamesMap[gameName];
  if (!target) return res.status(404).json({ ok: false, message: '该游戏暂未开放' });
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  if (typeof target.getAllRooms !== 'function') {
    return res.status(503).json({ ok: false, message: '服务不可用' });
  }
  res.json({ ok: true, rooms: target.getAllRooms() });
});

app.get('/api/lobby/summary', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const summary = {};
  for (const [name, target] of Object.entries(gamesMap)) {
    if (!target || typeof target.getAllRooms !== 'function') continue;
    let roomsList = [];
    try { roomsList = target.getAllRooms(); } catch (_) { roomsList = []; }
    let playingRooms = 0;
    let waitingRooms = 0;
    let onlinePlayers = 0;
    for (const r of roomsList) {
      if (!r) continue;
      const players = Array.isArray(r.players) ? r.players : [];
      const humans = players.filter(p => p && !p.isBot).length;
      const spectators = Number.isFinite(r.spectatorCount) ? r.spectatorCount : 0;
      if (r.status === 'playing') playingRooms++;
      else if (humans >= 1) waitingRooms++;
      onlinePlayers += humans + spectators;
    }
    summary[name] = { playingRooms, waitingRooms, onlinePlayers };
  }
  res.json({ ok: true, summary });
});

const GO_ANALYZE_MIN_INTERVAL_MS = 500;
const goAnalyzeLastAt = new Map();

function takeGoAnalyzeSlot(key) {
  const now = Date.now();
  const k = String(key || '');
  const last = goAnalyzeLastAt.get(k);
  if (last !== undefined && now - last < GO_ANALYZE_MIN_INTERVAL_MS) return false;
  goAnalyzeLastAt.set(k, now);
  if (goAnalyzeLastAt.size > 500) {
    for (const [itemKey, ts] of goAnalyzeLastAt.entries()) {
      if (now - ts >= GO_ANALYZE_MIN_INTERVAL_MS) goAnalyzeLastAt.delete(itemKey);
    }
  }
  return true;
}

if (gamesMap.go && engineRefs.katago) {
  const goAnalyzeEngine = engineRefs.katago;
  app.post('/api/go/analyze', async (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const validated = goAnalyzeEngine.validateGoAnalyzeRequest(req.body);
    if (!validated.ok) {
      return res.status(400).json({ ok: false, message: validated.error });
    }
    if (!takeGoAnalyzeSlot(sess.username || sess.token)) {
      return res.status(429).json({ ok: false, message: '分析过于频繁，请稍后再试' });
    }
    let rawCandidates = null;
    try {
      rawCandidates = await goAnalyzeEngine.analyzePosition(
        null,
        validated.currentColor,
        validated.moves,
        { maxCandidates: 5, maxTimeMs: 800 }
      );
    } catch (error) {
      console.error('[go/analyze] 分析失败:', error && error.message ? error.message : error);
      rawCandidates = null;
    }
    if (!Array.isArray(rawCandidates) || rawCandidates.length === 0) {
      return res.json({ ok: true, evalWinrate: null, scoreLead: null, candidates: [], source: null });
    }
    const currentColor = validated.currentColor;
    const toBlackWinratePct = (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const black = currentColor === 2 ? 100 - v : v;
      return Math.max(0, Math.min(100, Math.round(black * 10) / 10));
    };
    const toBlackScoreLead = (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const black = currentColor === 2 ? -v : v;
      const rounded = Math.round(black * 10) / 10;
      return rounded === 0 ? 0 : rounded;
    };
    const candidates = rawCandidates.map(c => ({
      row: c.row,
      col: c.col,
      gtp: c.gtp,
      winratePct: toBlackWinratePct(c.winratePct),
      scoreLead: toBlackScoreLead(c.scoreLead),
      visits: c.visits,
      pv: Array.isArray(c.pv) ? c.pv.slice() : []
    }));
    return res.json({
      ok: true,
      evalWinrate: candidates[0].winratePct,
      scoreLead: candidates[0].scoreLead,
      candidates,
      source: 'katago'
    });
  });
}

function createAnalyzeSlotTaker(minIntervalMs) {
  const lastAt = new Map();
  return function take(key) {
    const now = Date.now();
    const k = String(key || '');
    const last = lastAt.get(k);
    if (last !== undefined && now - last < minIntervalMs) return false;
    lastAt.set(k, now);
    if (lastAt.size > 500) {
      for (const [itemKey, ts] of lastAt.entries()) {
        if (now - ts >= minIntervalMs) lastAt.delete(itemKey);
      }
    }
    return true;
  };
}

const takeGomokuAnalyzeSlot = createAnalyzeSlotTaker(500);
const takeXiangqiAnalyzeSlot = createAnalyzeSlotTaker(500);

function convertScoreToFirstSide(score, sideColor) {
  if (!score || typeof score !== 'object') return null;
  const value = Number(score.value);
  if (!Number.isFinite(value)) return null;
  const first = sideColor === 2 ? -value : value;
  return { type: score.type, value: first === 0 ? 0 : first };
}

if (gamesMap.gomoku && engineRefs.rapfi) {
  const gomokuAnalyzeEngine = engineRefs.rapfi;
  app.post('/api/gomoku/analyze', async (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const validated = gomokuAnalyzeEngine.validateGomokuAnalyzeRequest(req.body);
    if (!validated.ok) {
      return res.status(400).json({ ok: false, message: validated.error });
    }
    if (!takeGomokuAnalyzeSlot(sess.username || sess.token)) {
      return res.status(429).json({ ok: false, message: '分析过于频繁，请稍后再试' });
    }
    let rawCandidates = null;
    try {
      rawCandidates = await gomokuAnalyzeEngine.analyzePosition(
        validated.moves,
        { maxCandidates: 3, maxTimeMs: 500 }
      );
    } catch (error) {
      console.error('[gomoku/analyze] 分析失败:', error && error.message ? error.message : error);
      rawCandidates = null;
    }
    const rawList = Array.isArray(rawCandidates)
      ? rawCandidates.filter(c => c && Number.isInteger(c.row) && Number.isInteger(c.col))
      : [];
    if (rawList.length === 0) {
      return res.json({ ok: true, evalWinrate: null, score: null, candidates: [], source: null });
    }
    const currentColor = validated.currentColor;
    const toBlackWinratePct = (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const black = currentColor === 2 ? 100 - v : v;
      return Math.max(0, Math.min(100, Math.round(black * 10) / 10));
    };
    const candidates = rawList.map(c => ({
      row: c.row,
      col: c.col,
      winratePct: toBlackWinratePct(c.winratePct),
      score: convertScoreToFirstSide(c.score, currentColor),
      pv: Array.isArray(c.pv)
        ? c.pv.map(p => ({ row: p.row, col: p.col, label: p.label }))
        : []
    }));
    return res.json({
      ok: true,
      evalWinrate: candidates[0].winratePct,
      score: candidates[0].score,
      candidates,
      source: 'rapfi'
    });
  });
}

if (gamesMap.xiangqi && engineRefs.pikafish) {
  const xiangqiAnalyzeEngine = engineRefs.pikafish;
  app.post('/api/xiangqi/analyze', async (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const validated = xiangqiAnalyzeEngine.validateXiangqiAnalyzeRequest(req.body);
    if (!validated.ok) {
      return res.status(400).json({ ok: false, message: validated.error });
    }
    if (!takeXiangqiAnalyzeSlot(sess.username || sess.token)) {
      return res.status(429).json({ ok: false, message: '分析过于频繁，请稍后再试' });
    }
    let rawCandidates = null;
    try {
      rawCandidates = await xiangqiAnalyzeEngine.analyzePosition(
        validated.board,
        validated.currentColor,
        { maxCandidates: 3, maxTimeMs: 600 }
      );
    } catch (error) {
      console.error('[xiangqi/analyze] 分析失败:', error && error.message ? error.message : error);
      rawCandidates = null;
    }
    const rawList = Array.isArray(rawCandidates)
      ? rawCandidates.filter(c => c && c.from && c.to)
      : [];
    if (rawList.length === 0) {
      return res.json({ ok: true, evalWinrate: null, score: null, candidates: [], source: null });
    }
    const currentColor = validated.currentColor;
    const toRedWinratePct = (v) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const red = currentColor === 2 ? 100 - v : v;
      return Math.max(0, Math.min(100, Math.round(red * 10) / 10));
    };
    const candidates = rawList.map(c => ({
      from: { row: c.from.row, col: c.from.col },
      to: { row: c.to.row, col: c.to.col },
      uci: c.uci,
      winratePct: toRedWinratePct(c.winratePct),
      score: convertScoreToFirstSide(c.score, currentColor),
      pv: Array.isArray(c.pv)
        ? c.pv.map(p => ({
          from: { row: p.from.row, col: p.from.col },
          to: { row: p.to.row, col: p.to.col },
          uci: p.uci
        }))
        : []
    }));
    return res.json({
      ok: true,
      evalWinrate: candidates[0].winratePct,
      score: candidates[0].score,
      candidates,
      source: 'pikafish'
    });
  });
}

// ===================== 攉龙复盘 AI 点评（Stage 93 任务 2） =====================
const HUOLONG_ANALYZE_MIN_INTERVAL_MS = 500;
const huolongAnalyzeLastAt = new Map();

function takeHuolongAnalyzeSlot(key) {
  const now = Date.now();
  const k = String(key || '');
  const last = huolongAnalyzeLastAt.get(k);
  if (last !== undefined && now - last < HUOLONG_ANALYZE_MIN_INTERVAL_MS) return false;
  huolongAnalyzeLastAt.set(k, now);
  if (huolongAnalyzeLastAt.size > 500) {
    for (const [itemKey, ts] of huolongAnalyzeLastAt.entries()) {
      if (now - ts >= HUOLONG_ANALYZE_MIN_INTERVAL_MS) huolongAnalyzeLastAt.delete(itemKey);
    }
  }
  return true;
}

if (gamesMap.huolong) {
  app.post('/api/huolong/analyze', jsonDefault, async (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });

    const { replayId, mode, seat, trickIndex, playIndex } = req.body || {};

    // 参数校验
    if (!Number.isInteger(replayId) || replayId <= 0) {
      return res.status(400).json({ ok: false, message: 'replayId 必须为正整数' });
    }
    if (mode !== 'step' && mode !== 'summary') {
      return res.status(400).json({ ok: false, message: 'mode 必须为 step 或 summary' });
    }
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) {
      return res.status(400).json({ ok: false, message: 'seat 必须为 0-3' });
    }
    if (mode === 'step') {
      if (!Number.isInteger(trickIndex) || trickIndex < 0) {
        return res.status(400).json({ ok: false, message: 'step 模式需要 trickIndex' });
      }
      if (!Number.isInteger(playIndex) || playIndex < 0) {
        return res.status(400).json({ ok: false, message: 'step 模式需要 playIndex' });
      }
    }

    // 频率限制
    if (!takeHuolongAnalyzeSlot(sess.username || sess.token)) {
      return res.status(429).json({ ok: false, message: '分析过于频繁，请稍后再试' });
    }

    // 从数据库读取对局记录并校验参与方/超级管理员权限（对齐 GET /api/records/:id/replay）
    let match = null;
    try {
      match = users.getMatchRecordById(replayId);
    } catch (err) {
      console.error('[huolong/analyze] 读取复盘失败:', err.message || err);
    }
    if (!match || match.game !== 'huolong' || !match.replay) {
      return res.status(404).json({ ok: false, message: '复盘不存在或尚未结束' });
    }
    const isParticipant = (Array.isArray(match.players) ? match.players : []).some(p => {
      if (typeof p === 'string') return p === sess.username;
      return !!(p && !p.isBot && p.name === sess.username);
    });
    if (!isParticipant && !users.userIsSuperAdmin(sess.username)) {
      return res.status(403).json({ ok: false, message: '无权分析该局复盘' });
    }
    const replayData = match.replay;

    // 尝试加载 ai-review 模块（可能尚未就绪）
    let aiReview = null;
    try {
      aiReview = require('./games/huolong/ai-review');
    } catch (_) {
      // ai-review.js 尚未创建
    }
    if (!aiReview) {
      return res.status(503).json({ ok: false, message: 'AI 点评服务尚未就绪' });
    }

    // 调用异步线程池分析（内部自动处理闲家底牌脱敏与降级兜底）
    try {
      let result;
      if (mode === 'step') {
        result = await aiReview.analyzeStepAsync({
          replayData,
          seat,
          trickIndex,
          playIndex
        });
      } else {
        result = await aiReview.analyzeSummaryAsync({
          replayData,
          seat
        });
      }
      return res.json({ ok: true, ...result });
    } catch (err) {
      console.error('[huolong/analyze] 分析失败:', err.message || err);
      return res.status(500).json({ ok: false, message: '分析失败' });
    }
  });
}

app.post('/api/reconnectState', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const { username } = req.body || {};
  const requested = String(username || '').trim();
  if (requested && requested !== sess.username) {
    return res.status(403).json({ ok: false, message: '无权查询他人重连状态' });
  }
  const uname = sess.username;
  for (const { name, instance } of allGames) {
    const info = instance.checkReconnect && instance.checkReconnect(uname);
    if (info && info.canReconnect) {
      return res.json({ ok: true, canReconnect: true, game: name, roomId: info.roomId, target: info.target, status: info.status });
    }
  }
  res.json({ ok: true, canReconnect: false });
});

// ===================== 好友系统与约战（NF-1） =====================
const GAME_LABEL_MAP = { huolong: '攉龙', gomoku: '五子棋', xiangqi: '中国象棋', go: '围棋' };
const INVITE_TTL_MS = 15 * 1000;
const INVITE_REJECT_COOLDOWN_MS = 60 * 1000;
const battleInvites = new Map(); // inviteId -> { id, from, to, game, roomId, expiresAt, timer }
const inviteCooldowns = new Map(); // `${from}>>${to}` -> expiresAt
const friendSearchLimiter = createSlidingWindowLimiter({ windowMs: 10000, maxHits: 12 });
const friendActionLimiter = createSlidingWindowLimiter({ windowMs: 10000, maxHits: 15 });

function getUserPresence(username) {
  const uname = String(username || '').trim();
  if (!uname) return { online: false, game: null, roomId: null, status: null };
  for (const { name, instance } of allGames) {
    const wss = instance && instance.wss;
    if (!wss || !wss.clients) continue;
    for (const ws of wss.clients) {
      if (ws.readyState === WebSocket.OPEN && ws.playerName === uname) {
        const rid = ws.roomId != null ? Number(ws.roomId) : null;
        const room = (rid != null && instance.rooms) ? instance.rooms[rid] : null;
        return {
          online: true,
          game: name,
          gameLabel: GAME_LABEL_MAP[name] || name,
          roomId: rid,
          status: room ? room.status : (ws.currentPage || 'home')
        };
      }
    }
  }
  return { online: false, game: null, gameLabel: null, roomId: null, status: null };
}

function sendToUserAcrossGames(username, payload) {
  const uname = String(username || '').trim();
  if (!uname) return 0;
  const text = JSON.stringify(payload);
  let sent = 0;
  for (const { instance } of allGames) {
    const wss = instance && instance.wss;
    if (!wss || !wss.clients) continue;
    for (const ws of wss.clients) {
      if (ws.readyState === WebSocket.OPEN && ws.playerName === uname) {
        try { ws.send(text); sent++; } catch (_) {}
      }
    }
  }
  return sent;
}

function clearBattleInvite(inviteId) {
  const inv = battleInvites.get(inviteId);
  if (!inv) return null;
  if (inv.timer) clearTimeout(inv.timer);
  battleInvites.delete(inviteId);
  return inv;
}

app.get('/api/friends', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const data = users.listFriends(sess.username);
  const friends = (data.friends || []).map(f => {
    const p = getUserPresence(f.username);
    return {
      ...f,
      avatar: users.normalizeAvatar ? users.normalizeAvatar(f.avatar, f.username) : (f.avatar || ''),
      rank: users.getScoreRank(f.score),
      online: p.online,
      game: p.game,
      gameLabel: p.gameLabel,
      roomId: p.roomId,
      status: p.status
    };
  });
  // 在线好友优先，其次按积分降序
  friends.sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0) || b.score - a.score);
  const incoming = (data.incoming || []).map(r => ({ ...r, rank: users.getScoreRank(r.score) }));
  const outgoing = (data.outgoing || []).map(r => ({ ...r, rank: users.getScoreRank(r.score) }));
  res.json({
    ok: true,
    friends,
    incoming,
    outgoing,
    pendingCount: incoming.length
  });
});

app.get('/api/friends/search', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  if (!friendSearchLimiter.check(sess.username).ok) {
    return res.status(429).json({ ok: false, message: '搜索过于频繁，请稍后再试' });
  }
  const q = String(req.query.q || '').trim().slice(0, 20);
  if (!q) return res.json({ ok: true, results: [] });
  const list = users.searchUsersForFriend(sess.username, q, 10).map(u => {
    const p = getUserPresence(u.username);
    return {
      ...u,
      rank: users.getScoreRank(u.score),
      online: p.online
    };
  });
  res.json({ ok: true, results: list });
});

app.post('/api/friends/request', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  if (!friendActionLimiter.check(sess.username).ok) {
    return res.status(429).json({ ok: false, message: '操作过于频繁，请稍后再试' });
  }
  const target = String((req.body && req.body.target) || '').trim();
  if (!users.isValidUsername(target)) {
    return res.status(400).json({ ok: false, message: '目标用户名格式无效' });
  }
  const result = users.sendFriendRequest(sess.username, target);
  if (!result.ok) {
    const statusMap = { self: 400, invalid: 400, not_found: 404, already_friends: 409, already_pending: 409, rate_limit: 429 };
    return res.status(statusMap[result.code] || 400).json(result);
  }
  if (result.autoAccepted && typeof users.checkSocialAchievements === 'function') {
    users.checkSocialAchievements(sess.username);
    users.checkSocialAchievements(target);
  }
  sendToUserAcrossGames(target, {
    type: 'friendNotice',
    kind: result.autoAccepted ? 'accepted' : 'request',
    from: sess.username,
    message: result.autoAccepted ? `${sess.username} 已同意你的好友请求！` : `${sess.username} 向你发送了好友请求`
  });
  res.json(result);
});

app.post('/api/friends/respond', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const from = String((req.body && req.body.from) || '').trim();
  const action = String((req.body && req.body.action) || '').trim().toLowerCase();
  if (!from || (action !== 'accept' && action !== 'reject')) {
    return res.status(400).json({ ok: false, message: '参数无效' });
  }
  const result = users.respondFriendRequest(sess.username, from, action === 'accept');
  if (!result.ok) {
    return res.status(result.code === 'not_found' ? 404 : 400).json(result);
  }
  if (result.accepted) {
    if (typeof users.checkSocialAchievements === 'function') {
      users.checkSocialAchievements(sess.username);
      users.checkSocialAchievements(from);
    }
    sendToUserAcrossGames(from, {
      type: 'friendNotice',
      kind: 'accepted',
      from: sess.username,
      message: `${sess.username} 已同意你的好友请求！`
    });
  }
  res.json(result);
});

app.post('/api/friends/remove', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const target = String((req.body && req.body.target) || '').trim();
  if (!target) return res.status(400).json({ ok: false, message: '参数无效' });
  const result = users.removeFriend(sess.username, target);
  res.json({ ok: true, removed: !!result.removed, message: result.removed ? `已删除好友 ${target}` : '好友关系不存在' });
});

app.get('/api/friends/:username/summary', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const target = String(req.params.username || '').trim();
  if (!target) return res.status(400).json({ ok: false, message: '用户名无效' });
  if (target !== sess.username && !users.areFriends(sess.username, target)) {
    return res.status(403).json({ ok: false, message: '仅可查看本人或好友的公开战绩摘要' });
  }
  const summary = users.getFriendSummary(target);
  if (!summary) return res.status(404).json({ ok: false, message: '玩家不存在' });
  if (users.normalizeAvatar) {
    summary.avatar = users.normalizeAvatar(summary.avatar, summary.username);
  }
  res.json({ ok: true, summary });
});

app.post('/api/friends/invite', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const target = String((req.body && req.body.target) || '').trim();
  const game = String((req.body && req.body.game) || 'huolong').trim().toLowerCase();
  if (!target || !gamesMap[game]) {
    return res.status(400).json({ ok: false, message: '目标好友或游戏类型无效' });
  }
  if (!users.areFriends(sess.username, target)) {
    return res.status(403).json({ ok: false, message: '仅可向已添加的好友发送约战' });
  }
  const cdKey = `${sess.username}>>${target}`;
  const cdUntil = inviteCooldowns.get(cdKey) || 0;
  if (cdUntil > Date.now()) {
    const waitSec = Math.ceil((cdUntil - Date.now()) / 1000);
    return res.status(429).json({ ok: false, message: `对方刚刚拒绝了邀请，请 ${waitSec} 秒后再试` });
  }
  const presence = getUserPresence(target);
  if (!presence.online) {
    return res.status(409).json({ ok: false, message: '好友当前不在线' });
  }
  const gameInst = gamesMap[game];
  const roomId = typeof gameInst.createInviteRoom === 'function' ? gameInst.createInviteRoom(sess.username) : null;
  if (!roomId) {
    return res.status(503).json({ ok: false, message: '暂时无法分配空房，请稍后重试' });
  }
  const inviterToken = auth.issueRoomAccessToken(sess, { game, roomId, target: 'room' });
  const inviteId = crypto.randomBytes(8).toString('hex');
  const expiresAt = Date.now() + INVITE_TTL_MS;
  const timer = setTimeout(() => {
    const expired = clearBattleInvite(inviteId);
    if (expired) {
      sendToUserAcrossGames(expired.from, {
        type: 'friendInviteResult',
        inviteId,
        target: expired.to,
        accepted: false,
        expired: true,
        message: `${expired.to} 的约战邀请已超时`
      });
    }
  }, INVITE_TTL_MS);
  timer.unref?.();

  battleInvites.set(inviteId, { id: inviteId, from: sess.username, to: target, game, roomId, expiresAt, timer });
  const gameLabel = GAME_LABEL_MAP[game] || game;
  sendToUserAcrossGames(target, {
    type: 'friendInvite',
    inviteId,
    from: sess.username,
    game,
    gameLabel,
    roomId,
    expiresAt
  });
  res.json({
    ok: true,
    inviteId,
    game,
    gameLabel,
    roomId,
    token: inviterToken,
    url: `/${game}/room.html?roomId=${roomId}&t=${encodeURIComponent(inviterToken)}`,
    expiresAt
  });
});

app.post('/api/friends/invite/respond', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) {
    const hasAuth = !!(req.headers.authorization || req.headers.Authorization);
    const hasCookie = !!(req.headers.cookie && req.headers.cookie.includes('site_token'));
    console.log(`[invite/respond] 401 未登录 | hasAuthHeader=${hasAuth} hasCookie=${hasCookie} origin=${req.headers.origin || 'none'}`);
    return res.status(401).json({ ok: false, message: '未登录' });
  }
  const inviteId = String((req.body && req.body.inviteId) || '').trim();
  const accept = !!(req.body && req.body.accept);
  const inv = battleInvites.get(inviteId);
  if (!inv || inv.to !== sess.username) {
    return res.status(404).json({ ok: false, message: '约战邀请不存在或已失效' });
  }
  if (Date.now() > inv.expiresAt) {
    clearBattleInvite(inviteId);
    return res.status(410).json({ ok: false, message: '约战邀请已过期' });
  }
  clearBattleInvite(inviteId);

  if (!accept) {
    inviteCooldowns.set(`${inv.from}>>${inv.to}`, Date.now() + INVITE_REJECT_COOLDOWN_MS);
    sendToUserAcrossGames(inv.from, {
      type: 'friendInviteResult',
      inviteId,
      target: sess.username,
      accepted: false,
      message: `${sess.username} 拒绝了你的约战邀请`
    });
    return res.json({ ok: true, accepted: false });
  }

  const token = auth.issueRoomAccessToken(sess, { game: inv.game, roomId: inv.roomId, target: 'room' });
  const url = `/${inv.game}/room.html?roomId=${inv.roomId}&t=${encodeURIComponent(token)}`;
  sendToUserAcrossGames(inv.from, {
    type: 'friendInviteResult',
    inviteId,
    target: sess.username,
    accepted: true,
    game: inv.game,
    roomId: inv.roomId,
    message: `${sess.username} 已接受约战！正在进入房间 ${inv.roomId}`
  });
  res.json({ ok: true, accepted: true, game: inv.game, roomId: inv.roomId, token, url });
});

// ===================== 精彩对局观战列表（NF-2） =====================
app.get('/api/spectate/featured', (req, res) => {
  const sess = auth.getSession(req);
  if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
  const matches = [];
  for (const { name, instance } of allGames) {
    const roomsObj = instance && instance.rooms;
    if (!roomsObj) continue;
    for (const r of Object.values(roomsObj)) {
      if (!r || r.status !== 'playing' || r.isPrivate || r.allowSpectate === false) continue;
      const specCnt = Array.isArray(r.spectators) ? r.spectators.length : 0;
      const players = (r.players || []).map(p => ({ name: p.name, isBot: !!p.isBot }));
      const humanCount = players.filter(p => !p.isBot).length;
      matches.push({
        game: name,
        gameLabel: GAME_LABEL_MAP[name] || name,
        roomId: r.id,
        spectatorCount: specCnt,
        playerCount: players.length,
        humanCount,
        players
      });
    }
  }
  matches.sort((a, b) => b.spectatorCount - a.spectatorCount || b.humanCount - a.humanCount || a.roomId - b.roomId);
  res.json({ ok: true, matches: matches.slice(0, 5) });
});

app.get('/health', (req, res) => {
  const st = collectRuntimeStats();
  res.json({
    ok: !isShuttingDown,
    shuttingDown: isShuttingDown,
    uptime: process.uptime(),
    ts: Date.now(),
    storage: users.storageType || 'sqlite',
    onlineWs: st.onlineWs,
    memoryMB: st.memoryMB,
    enabledGames,
    games: st.games,
    engines: {
      katago: engineRefs.katago
        ? {
            ok: !!engineRefs.katago.getStatus().ok,
            reason: engineRefs.katago.getStatus().reason || null,
            model: engineRefs.katago.getCurrentModel ? engineRefs.katago.getCurrentModel() : null
          }
        : { ok: false, reason: 'not_loaded' },
      pikafish: engineRefs.pikafish
        ? {
            ok: !!engineRefs.pikafish.getStatus().ok,
            reason: engineRefs.pikafish.getStatus().reason || null
          }
        : { ok: false, reason: 'not_loaded' },
      rapfi: engineRefs.rapfi
        ? {
            ok: !!engineRefs.rapfi.getStatus().ok,
            reason: engineRefs.rapfi.getStatus().reason || null
          }
        : { ok: false, reason: 'not_loaded' }
    }
  });
});

// 全局安全错误兜底中间件（统一 JSON 返回，禁止向公网泄露堆栈或路径）
app.use((err, req, res, _next) => {
  if (res.headersSent) return _next(err);
  if (!err) return res.status(500).json({ ok: false, message: '服务器内部错误' });
  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ ok: false, message: '请求 JSON 格式错误' });
  }
  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({ ok: false, message: '请求内容过大' });
  }
  console.error('[Express 错误]', err.message || err);
  return res.status(500).json({ ok: false, message: '服务器内部错误' });
});

process.on('uncaughtException', (err) => {
  console.error('[FATAL] 未捕获异常', err && err.stack ? err.stack : err);
  if (process.env.EXIT_ON_UNCAUGHT === '1') {
    shutdownServer('uncaughtException');
  }
});

process.on('unhandledRejection', (reason) => {
  console.error('未处理的 Promise 拒绝', reason instanceof Error ? reason : { reason: String(reason) });
});

const PORT = process.env.PORT || 3000;

function forceDisconnectGame(wss) {
  if (!wss || !wss.clients) return 0;
  let count = 0;
  wss.clients.forEach((ws) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    count++;
    try {
      ws.send(JSON.stringify({
        type: 'forcedLogout',
        reason: SHUTDOWN_LOGOUT_REASON,
        serverShutdown: true
      }));
    } catch (_) {}
    try {
      ws.close(1001, 'server shutdown');
    } catch (_) {
      try { ws.terminate(); } catch (_) {}
    }
  });
  return count;
}

function shutdownServer(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  allGames.forEach(({ instance }) => forceDisconnectGame(instance.wss));
  if (process.env.CLEAR_SESSIONS_ON_SHUTDOWN === '1') {
    try { auth.clearAllSessions(); } catch (_) {}
  }
  try { auth.clearAllRoomAccessTokens(); } catch (_) {}

  const finish = () => {
    loadedEngines.forEach((eng) => {
      try { eng.shutdown && eng.shutdown(); } catch (_) {}
    });
    allGames.forEach(({ instance }) => {
      try { instance.wss && instance.wss.close(); } catch (_) {}
    });
    try { users.closeStore && users.closeStore(); } catch (_) {}
    process.exit(0);
  };

  server.close(finish);
  setTimeout(finish, 3000).unref();
}

process.on('SIGTERM', () => shutdownServer('SIGTERM'));
process.on('SIGINT', () => shutdownServer('SIGINT'));

server.listen(PORT, () => {
  const actualPort = server.address() && server.address().port;
  const labelMap = { huolong: '攉龙', gomoku: '五子棋', xiangqi: '中国象棋', go: '围棋' };
  console.log(`\n🎮  游戏中心已启动`);
  console.log(`🌐  访问: http://localhost:${actualPort || PORT}/login.html`);
  console.log(`📁  已启用游戏: ${enabledGames.map(g => labelMap[g] || g).join(' / ')}`);
  console.log('');
});
