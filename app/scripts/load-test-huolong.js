/**
 * 攉龙并发压测基线脚本（阶段 79）
 *
 * 设计约束：
 * - 零新增第三方依赖：仅使用 Node 内置 http/net/fs/path/os/child_process 与仓库已有 ws；
 * - 不修改任何生产代码与 package.json，只读运行 app/server.js；
 * - 只打本地实例：默认自动拉起一个隔离临时库（data/loadtest-*.db）的本地服务进程，
 *   压测结束后停止服务并清理临时库；不会连接任何远端地址；
 * - 测试账号全部自行注册并登录，运行结束随临时库一并删除。
 *
 * 覆盖场景：
 *   auth      登录/注册风暴（含 express-rate-limit 命中阈值探测）
 *   ws        WS 并发连接 + identify + 入桌 + 开局（握手/鉴权失败率）
 *   fanout    房间广播扇出（真实 4 人开局后连续出牌，统计同房其他连接与观战者接收延迟 p50/p95/p99）
 *   slow      慢客户端背压（暂停读取若干连接，持续广播，观测服务端内存与在线连接是否无界增长）
 *   reconnect 断线重连（批量强断后同时重连，统计恢复率、重复入座、会话状态错乱）
 *   dblock    外部写锁竞争（验证 SQLITE_BUSY / busy_timeout=5000 阻塞事件循环的出现条件）
 *
 * 常用参数（每个场景的并发数 / 时长 / ramp 均可调）：
 *   --scenario all|auth|ws|fanout|slow|reconnect|dblock
 *   --concurrency N --duration SEC --ramp SEC
 *   --auth-concurrency N --auth-duration SEC --auth-ramp SEC
 *   --ws-connections N --ws-tables N --ws-ramp SEC --ws-duration SEC
 *   --fanout-tables N --fanout-duration SEC --fanout-spectators N
 *   --slow-rooms N --slow-duration SEC --slow-rate N --slow-playerid-pad BYTES
 *   --reconnect-tables N --reconnect-ramp SEC --reconnect-delay MS
 *   --dblock-hold MS --dblock-overflow MS
 *   --port N --keep-server --json-only
 *
 * 建议 package.json 增加（由负责人同步，本脚本不修改 package.json）：
 *   "test:load": "node app/scripts/load-test-huolong.js"
 *
 * 用法示例：
 *   node app/scripts/load-test-huolong.js --scenario all
 *   node app/scripts/load-test-huolong.js --scenario ws --ws-connections 1000 --ws-tables 25 --ws-ramp 8
 */
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..', '..');
const SERVER_ENTRY = path.join(ROOT, 'app', 'server.js');
const PASSWORD = 'Lt@12345';

const STATE = {
  port: 0,
  agent: null,
  server: null,
  accounts: [],
  runId: Math.random().toString(36).slice(2, 7),
  ipCounter: 0
};

function nowMs() {
  const t = process.hrtime();
  return t[0] * 1000 + t[1] / 1e6;
}

function roundNum(v, digits = 2) {
  if (!Number.isFinite(v)) return v;
  const p = Math.pow(10, digits);
  return Math.round(v * p) / p;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function nextVirtualIp() {
  STATE.ipCounter++;
  const n = STATE.ipCounter;
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${(n & 255) || 1}`;
}

class Hist {
  constructor() {
    this.vals = [];
  }
  add(v) {
    if (Number.isFinite(v) && v >= 0) this.vals.push(v);
  }
  merge(other) {
    if (other && Array.isArray(other.vals)) {
      for (const v of other.vals) this.vals.push(v);
    }
  }
  summary() {
    const n = this.vals.length;
    if (n === 0) {
      return { count: 0, minMs: null, p50Ms: null, p90Ms: null, p95Ms: null, p99Ms: null, maxMs: null, avgMs: null };
    }
    const arr = this.vals.slice().sort((a, b) => a - b);
    const pick = (q) => {
      const idx = Math.min(n - 1, Math.max(0, Math.ceil((q / 100) * n) - 1));
      return roundNum(arr[idx], 3);
    };
    let sum = 0;
    for (const v of arr) sum += v;
    return {
      count: n,
      minMs: roundNum(arr[0], 3),
      p50Ms: pick(50),
      p90Ms: pick(90),
      p95Ms: pick(95),
      p99Ms: pick(99),
      maxMs: roundNum(arr[n - 1], 3),
      avgMs: roundNum(sum / n, 3)
    };
  }
}

function fmtHist(s) {
  if (!s || !s.count) return 'n=0';
  return `n=${s.count} p50=${s.p50Ms}ms p95=${s.p95Ms}ms p99=${s.p99Ms}ms max=${s.maxMs}ms avg=${s.avgMs}ms`;
}

function parseArgs(argv) {
  const opts = {
    scenario: 'all',
    port: 0,
    keepServer: false,
    jsonOnly: false,
    authConcurrency: 16,
    authDuration: 12,
    authRamp: 2,
    wsConnections: 120,
    wsTables: 12,
    wsRamp: 3,
    wsDuration: 5,
    fanoutTables: 4,
    fanoutDuration: 15,
    fanoutSpectators: 4,
    slowRooms: 2,
    slowDuration: 8,
    slowRate: 16,
    slowPlayerIdPad: 8192,
    reconnectTables: 6,
    reconnectRamp: 0,
    reconnectDelay: 150,
    dblockHold: 1500,
    dblockOverflow: 7000,
    dblockOverflowEnabled: true
  };
  const keyMap = {
    'auth-concurrency': 'authConcurrency',
    'auth-duration': 'authDuration',
    'auth-ramp': 'authRamp',
    'ws-connections': 'wsConnections',
    'ws-tables': 'wsTables',
    'ws-ramp': 'wsRamp',
    'ws-duration': 'wsDuration',
    'fanout-tables': 'fanoutTables',
    'fanout-duration': 'fanoutDuration',
    'fanout-spectators': 'fanoutSpectators',
    'slow-rooms': 'slowRooms',
    'slow-duration': 'slowDuration',
    'slow-rate': 'slowRate',
    'slow-playerid-pad': 'slowPlayerIdPad',
    'reconnect-tables': 'reconnectTables',
    'reconnect-ramp': 'reconnectRamp',
    'reconnect-delay': 'reconnectDelay',
    'dblock-hold': 'dblockHold',
    'dblock-overflow': 'dblockOverflow'
  };
  const generic = { concurrency: null, duration: null, ramp: null };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith('--')) continue;
    let key = raw.slice(2);
    let val = null;
    const eq = key.indexOf('=');
    if (eq >= 0) {
      val = key.slice(eq + 1);
      key = key.slice(0, eq);
    }
    if (val === null) {
      if (key === 'keep-server' || key === 'json-only') {
        val = 'true';
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        val = argv[++i];
      } else {
        val = 'true';
      }
    }
    if (key === 'scenario') opts.scenario = String(val);
    else if (key === 'port') opts.port = Number(val) || 0;
    else if (key === 'keep-server') opts.keepServer = val !== 'false' && val !== '0';
    else if (key === 'json-only') opts.jsonOnly = val !== 'false' && val !== '0';
    else if (key === 'concurrency') generic.concurrency = Number(val);
    else if (key === 'duration') generic.duration = Number(val);
    else if (key === 'ramp') generic.ramp = Number(val);
    else if (keyMap[key]) opts[keyMap[key]] = Number(val);
    else if (key === 'no-dblock-overflow') opts.dblockOverflowEnabled = false;
  }
  const sc = opts.scenario;
  if (Number.isFinite(generic.duration) && generic.duration >= 0) {
    if (sc === 'all' || sc === 'auth') opts.authDuration = generic.duration;
    if (sc === 'all' || sc === 'ws') opts.wsDuration = generic.duration;
    if (sc === 'all' || sc === 'fanout') opts.fanoutDuration = generic.duration;
    if (sc === 'all' || sc === 'slow') opts.slowDuration = generic.duration;
  }
  if (Number.isFinite(generic.ramp) && generic.ramp >= 0) {
    if (sc === 'all' || sc === 'auth') opts.authRamp = generic.ramp;
    if (sc === 'all' || sc === 'ws') opts.wsRamp = generic.ramp;
    if (sc === 'all' || sc === 'reconnect') opts.reconnectRamp = generic.ramp;
  }
  if (Number.isFinite(generic.concurrency) && generic.concurrency > 0) {
    const v = generic.concurrency;
    if (sc === 'all') {
      opts.authConcurrency = v;
      opts.wsConnections = v;
    } else if (sc === 'auth') opts.authConcurrency = v;
    else if (sc === 'ws') opts.wsConnections = v;
    else if (sc === 'fanout') opts.fanoutTables = v;
    else if (sc === 'slow') opts.slowRooms = v;
    else if (sc === 'reconnect') opts.reconnectTables = v;
  }
  const valid = ['all', 'auth', 'ws', 'fanout', 'slow', 'reconnect', 'dblock'];
  if (!valid.includes(opts.scenario)) {
    throw new Error(`未知场景: ${opts.scenario}（可选: ${valid.join(',')}）`);
  }
  return opts;
}

function httpRequest(method, pathname, options = {}) {
  const { body, headers = {}, timeoutMs = 20000, freshAgent = false } = options;
  return new Promise((resolve) => {
    const start = nowMs();
    const hdr = { ...headers };
    let payload = null;
    if (body !== undefined) {
      payload = Buffer.from(JSON.stringify(body));
      hdr['Content-Type'] = 'application/json';
      hdr['Content-Length'] = payload.length;
    }
    const reqOpts = {
      host: '127.0.0.1',
      port: STATE.port,
      path: pathname,
      method,
      headers: hdr
    };
    if (freshAgent) {
      reqOpts.agent = false;
      hdr.Connection = 'close';
    } else {
      reqOpts.agent = STATE.agent;
    }
    const req = http.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, json, raw, latencyMs: nowMs() - start });
      });
    });
    req.on('error', (err) => {
      resolve({ status: 0, error: err.message, latencyMs: nowMs() - start });
    });
    req.setTimeout(timeoutMs, () => {
      try { req.destroy(new Error('request_timeout')); } catch (_) {}
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen({ port: 0, host: '127.0.0.1' }, () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function getOsRssBytes(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve(null);
    if (process.platform === 'win32') {
      execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }, (err, stdout) => {
        if (err) return resolve(null);
        const lines = String(stdout || '').split(/\r?\n/);
        for (const line of lines) {
          if (!line.includes(`"${pid}"`)) continue;
          const cols = line.split('","').map((s) => s.replace(/^"|"$/g, ''));
          const kb = parseInt(String(cols[4] || '').replace(/[^0-9]/g, ''), 10);
          if (Number.isFinite(kb)) return resolve(kb * 1024);
        }
        resolve(null);
      });
    } else {
      fs.readFile(`/proc/${pid}/status`, 'utf8', (err, txt) => {
        if (err) return resolve(null);
        const m = /VmRSS:\s+(\d+)\s+kB/.exec(txt);
        resolve(m ? Number(m[1]) * 1024 : null);
      });
    }
  });
}

async function startServer(opts) {
  const port = opts.port || await findFreePort();
  const tempDb = path.join(ROOT, 'data', `loadtest-${process.pid}-${Date.now()}.db`);
  fs.mkdirSync(path.dirname(tempDb), { recursive: true });

  const env = {
    ...process.env,
    PORT: String(port),
    DB_FILE: tempDb,
    ENABLED_GAMES: 'huolong',
    TRUST_PROXY: '1',
    COOKIE_SECURE: '0',
    WS_MAX_CONN_PER_IP: '100000',
    HUOLONG_AUTO_TRUSTEE: '0',
    HUOLONG_TURN_TIMEOUT_SEC: '0',
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn'
  };
  const proc = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  const server = {
    proc,
    port,
    tempDb,
    pid: proc.pid,
    logs: [],
    errorLines: [],
    dbBusyLines: 0,
    exited: false,
    exitInfo: null
  };

  const handleLine = (line) => {
    if (!line) return;
    server.logs.push(line);
    if (server.logs.length > 3000) server.logs.shift();
    if (/database is locked|SQLITE_BUSY/i.test(line)) server.dbBusyLines++;
    if (/error|失败|FATAL|未捕获/i.test(line)) {
      server.errorLines.push(line);
      if (server.errorLines.length > 120) server.errorLines.shift();
    }
  };
  let outBuf = '';
  let errBuf = '';
  proc.stdout.on('data', (d) => {
    outBuf += d.toString();
    let idx;
    while ((idx = outBuf.indexOf('\n')) >= 0) {
      handleLine(outBuf.slice(0, idx).replace(/\r$/, ''));
      outBuf = outBuf.slice(idx + 1);
    }
  });
  proc.stderr.on('data', (d) => {
    errBuf += d.toString();
    let idx;
    while ((idx = errBuf.indexOf('\n')) >= 0) {
      handleLine(errBuf.slice(0, idx).replace(/\r$/, ''));
      errBuf = errBuf.slice(idx + 1);
    }
  });
  proc.on('exit', (code, signal) => {
    server.exited = true;
    server.exitInfo = { code, signal };
  });

  STATE.port = port;
  STATE.agent = new http.Agent({ keepAlive: true, maxSockets: 4096 });
  STATE.server = server;
  STATE.serverPid = proc.pid;

  const start = Date.now();
  let ready = false;
  while (Date.now() - start < 20000) {
    if (server.exited) break;
    const r = await httpRequest('GET', '/health', { timeoutMs: 3000 });
    if (r.status === 200 && r.json && r.json.ok) {
      ready = true;
      break;
    }
    await sleep(150);
  }
  if (!ready) {
    try { proc.kill(); } catch (_) {}
    throw new Error(`本地服务启动失败（port=${port}），日志: ${server.errorLines.slice(-5).join(' | ') || server.logs.slice(-5).join(' | ')}`);
  }
  return server;
}

async function stopServer(server, keepServer) {
  if (!server) return;
  if (STATE.agent) {
    try { STATE.agent.destroy(); } catch (_) {}
    STATE.agent = null;
  }
  if (keepServer) return;
  if (!server.exited) {
    try { server.proc.kill(); } catch (_) {}
    const start = Date.now();
    while (!server.exited && Date.now() - start < 4000) {
      await sleep(100);
    }
    if (!server.exited) {
      try { server.proc.kill('SIGKILL'); } catch (_) {}
      await sleep(300);
    }
  }
  const files = [server.tempDb, `${server.tempDb}-wal`, `${server.tempDb}-shm`];
  for (const f of files) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        if (fs.existsSync(f)) fs.rmSync(f, { force: true });
        break;
      } catch (_) {
        await sleep(120);
      }
    }
  }
}

class WsClient {
  constructor(port, token, tag, options = {}) {
    this.port = port;
    this.token = token || '';
    this.tag = tag || 'ws';
    this.trackQueue = options.trackQueue !== false;
    this.queue = [];
    this.waiters = [];
    this.handlers = [];
    this.ws = null;
    this.closed = false;
    this.lastError = null;
    this.lastRawBytes = 0;
    this.messageCount = 0;
    this.bytesReceived = 0;
  }

  connect(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const qs = this.token ? `?token=${encodeURIComponent(this.token)}` : '';
      const url = `ws://127.0.0.1:${this.port}/ws/huolong${qs}`;
      let settled = false;
      const ws = new WebSocket(url, { perMessageDeflate: false, handshakeTimeout: timeoutMs });
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.terminate(); } catch (_) {}
        reject(new Error('ws_handshake_timeout'));
      }, timeoutMs);
      ws.on('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(this);
      });
      ws.on('error', (err) => {
        this.lastError = err && err.message ? err.message : String(err);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
      ws.on('close', (code) => {
        this.closed = true;
        this.closeCode = code;
        const err = new Error(`ws_closed_${code}`);
        const wsList = this.waiters.splice(0);
        for (const w of wsList) {
          clearTimeout(w.timer);
          w.reject(err);
        }
      });
      ws.on('message', (raw) => {
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
        this.lastRawBytes = buf.length;
        this.messageCount++;
        this.bytesReceived += buf.length;
        let msg;
        try { msg = JSON.parse(buf.toString('utf8')); } catch (_) { return; }
        if (this.handlers.length > 0) {
          for (const h of this.handlers) {
            try { h(msg); } catch (_) {}
          }
        }
        for (let i = 0; i < this.waiters.length; i++) {
          if (this.waiters[i].pred(msg)) {
            const w = this.waiters.splice(i, 1)[0];
            clearTimeout(w.timer);
            w.resolve(msg);
            return;
          }
        }
        if (this.trackQueue) {
          this.queue.push(msg);
          if (this.queue.length > 500) this.queue.shift();
        }
      });
    });
  }

  onMessage(fn) {
    this.handlers.push(fn);
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch (_) {
      return false;
    }
  }

  sendRaw(text) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(text);
      return true;
    } catch (_) {
      return false;
    }
  }

  waitFor(pred, timeoutMs = 5000, label = 'ws message') {
    for (let i = 0; i < this.queue.length; i++) {
      if (pred(this.queue[i])) return Promise.resolve(this.queue.splice(i, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error(`ws_closed_before_${label}`));
      const entry = {
        pred,
        resolve: (m) => resolve(m),
        reject: (e) => reject(e),
        timer: setTimeout(() => {
          const idx = this.waiters.indexOf(entry);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new Error(`timeout:${label}`));
        }, timeoutMs)
      };
      this.waiters.push(entry);
    });
  }

  stopQueueing() {
    this.trackQueue = false;
    this.queue.length = 0;
  }

  pauseReading() {
    if (!this.ws) return;
    try {
      if (typeof this.ws.pause === 'function') this.ws.pause();
      else if (this.ws._socket) this.ws._socket.pause();
    } catch (_) {}
  }

  resumeReading() {
    if (!this.ws) return;
    try {
      if (typeof this.ws.resume === 'function') this.ws.resume();
      else if (this.ws._socket) this.ws._socket.resume();
    } catch (_) {}
  }

  close() {
    try { if (this.ws) this.ws.close(); } catch (_) {}
  }

  terminate() {
    try { if (this.ws) this.ws.terminate(); } catch (_) {}
  }
}

async function createWsClient(token, tag, options) {
  const c = new WsClient(STATE.port, token, tag, options);
  await c.connect(options && options.timeoutMs ? options.timeoutMs : 15000);
  return c;
}

class LoopProbe {
  constructor(label, options = {}) {
    this.label = label;
    this.healthIntervalMs = options.healthIntervalMs || 1000;
    this.pingIntervalMs = options.pingIntervalMs || 100;
    this.lags = new Hist();
    this.healthLatency = new Hist();
    this.health = [];
    this.running = false;
    this.stalls = 0;
    this.pings = 0;
    this.pendingStart = null;
    this.client = null;
  }

  async start() {
    this.running = true;
    try {
      this.client = await createWsClient('', `probe-${this.label}`, { trackQueue: false, timeoutMs: 5000 });
      this.client.onMessage((msg) => {
        if (msg.type === 'clientPong') this.onPong();
      });
      this.schedulePing(20);
      this.healthLoop();
    } catch (err) {
      this.error = err.message;
      this.running = false;
    }
  }

  schedulePing(delay) {
    if (!this.running) return;
    this.pingTimer = setTimeout(() => this.sendPing(), delay);
  }

  sendPing() {
    if (!this.running) return;
    if (this.pendingStart !== null) return;
    const t = nowMs();
    this.pendingStart = t;
    this.pings++;
    if (!this.client || !this.client.sendRaw('{"type":"clientPing"}')) {
      this.pendingStart = null;
      this.schedulePing(200);
      return;
    }
    this.pongTimer = setTimeout(() => {
      if (this.pendingStart === t) {
        this.lags.add(nowMs() - t);
        this.stalls++;
        this.pendingStart = null;
        this.schedulePing(50);
      }
    }, 12000);
  }

  onPong() {
    if (this.pendingStart === null) return;
    clearTimeout(this.pongTimer);
    this.lags.add(nowMs() - this.pendingStart);
    this.pendingStart = null;
    this.schedulePing(this.pingIntervalMs);
  }

  async healthLoop() {
    if (!this.running) return;
    const res = await httpRequest('GET', '/health', { timeoutMs: 15000 });
    if (res.status === 200 && res.json) {
      this.healthLatency.add(res.latencyMs);
      const osRss = await getOsRssBytes(STATE.serverPid);
      this.health.push({
        t: Date.now(),
        latencyMs: roundNum(res.latencyMs, 2),
        rssMb: res.json.memoryMB ? res.json.memoryMB.rss : null,
        heapMb: res.json.memoryMB ? res.json.memoryMB.heapUsed : null,
        osRssMb: osRss != null ? roundNum(osRss / 1048576, 2) : null,
        onlineWs: res.json.onlineWs
      });
    } else {
      this.health.push({
        t: Date.now(),
        latencyMs: roundNum(res.latencyMs, 2),
        error: res.error || `status_${res.status}`
      });
    }
    if (this.running) {
      this.healthTimer = setTimeout(() => this.healthLoop(), this.healthIntervalMs);
    }
  }

  stop() {
    this.running = false;
    clearTimeout(this.pingTimer);
    clearTimeout(this.pongTimer);
    clearTimeout(this.healthTimer);
    if (this.client) this.client.terminate();
  }

  snapshot() {
    const mem = this.health.filter((h) => h.osRssMb != null);
    const first = mem[0] || null;
    const last = mem[mem.length - 1] || null;
    let maxOs = null;
    for (const h of mem) {
      if (maxOs === null || h.osRssMb > maxOs) maxOs = h.osRssMb;
    }
    const healthMem = this.health.filter((h) => h.rssMb != null);
    const hFirst = healthMem[0] || null;
    const hLast = healthMem[healthMem.length - 1] || null;
    return {
      loopLagMs: this.lags.summary(),
      stalls: this.stalls,
      pings: this.pings,
      healthLatencyMs: this.healthLatency.summary(),
      memory: {
        samples: this.health.length,
        firstOsRssMb: first ? first.osRssMb : null,
        lastOsRssMb: last ? last.osRssMb : null,
        maxOsRssMb: maxOs,
        deltaOsRssMb: first && last ? roundNum(last.osRssMb - first.osRssMb, 2) : null,
        firstHealthRssMb: hFirst ? hFirst.rssMb : null,
        lastHealthRssMb: hLast ? hLast.rssMb : null,
        deltaHealthRssMb: hFirst && hLast ? hLast.rssMb - hFirst.rssMb : null,
        firstHeapMb: hFirst ? hFirst.heapMb : null,
        lastHeapMb: hLast ? hLast.heapMb : null,
        deltaHeapMb: hFirst && hLast ? hLast.heapMb - hFirst.heapMb : null,
        lastOnlineWs: hLast ? hLast.onlineWs : null,
        peakOnlineWs: healthMem.reduce((m, h) => (h.onlineWs > m ? h.onlineWs : m), 0)
      },
      healthSamples: this.health
    };
  }
}

async function ensureAccounts(count) {
  while (STATE.accounts.length < count) {
    const idx = STATE.accounts.length;
    const username = `_ls${STATE.runId}_${idx}`;
    const reg = await httpRequest('POST', '/api/register', {
      body: { username, email: `${username}@lt.local`, password: PASSWORD },
      headers: { 'X-Forwarded-For': nextVirtualIp() }
    });
    if (reg.status !== 200 || !reg.json || !reg.json.ok) {
      throw new Error(`注册压测账号失败 ${username}: ${reg.status} ${reg.raw || reg.error}`);
    }
    const login = await httpRequest('POST', '/api/login', {
      body: { username, password: PASSWORD },
      headers: { 'X-Forwarded-For': nextVirtualIp() }
    });
    if (login.status !== 200 || !login.json || !login.json.token) {
      throw new Error(`登录压测账号失败 ${username}: ${login.status} ${login.raw || login.error}`);
    }
    STATE.accounts.push({
      username,
      password: PASSWORD,
      token: login.json.token
    });
  }
}

async function createPrivateRoom(account) {
  const r = await httpRequest('POST', '/api/huolong/rooms/create', {
    body: { password: '' },
    headers: {
      Authorization: `Bearer ${account.token}`,
      'X-Forwarded-For': nextVirtualIp()
    }
  });
  if (r.status !== 200 || !r.json || !r.json.ok || !r.json.roomId) {
    throw new Error(`创建测试房间失败: ${r.status} ${r.raw || r.error}`);
  }
  return r.json.roomId;
}

function statusKey(r) {
  if (!r) return 'NO_RESULT';
  return r.status ? String(r.status) : 'ERR';
}

async function runAuthScenario(opts) {
  const result = { rateLimitProbe: null, register: null, login: null };

  const fixedIp = '203.0.113.77';
  const probeStatus = {};
  let allowed = 0;
  let blocked = 0;
  let first429At = null;
  for (let i = 0; i < 70; i++) {
    const r = await httpRequest('POST', '/api/login', {
      body: { username: '', password: '' },
      headers: { 'X-Forwarded-For': fixedIp }
    });
    const k = statusKey(r);
    probeStatus[k] = (probeStatus[k] || 0) + 1;
    if (r.status === 429) {
      blocked++;
      if (first429At === null) first429At = i + 1;
    } else {
      allowed++;
    }
  }
  result.rateLimitProbe = {
    requests: 70,
    sameIp: fixedIp,
    statusCounts: probeStatus,
    allowed,
    blocked,
    first429AtRequest: first429At
  };

  const loginWorkers = Math.max(4, Math.min(32, opts.authConcurrency));
  await ensureAccounts(loginWorkers);

  const probe = new LoopProbe('auth');
  await probe.start();
  const halfMs = Math.max(2000, (opts.authDuration * 1000) / 2);

  const regHist = new Hist();
  const regStatus = {};
  let regFail = 0;
  let regCounter = 0;
  const regDeadline = nowMs() + halfMs;
  const regStart = nowMs();
  const regWorkers = [];
  for (let i = 0; i < opts.authConcurrency; i++) {
    regWorkers.push((async () => {
      if (opts.authRamp > 0) {
        await sleep((i / Math.max(1, opts.authConcurrency)) * opts.authRamp * 1000);
      }
      while (nowMs() < regDeadline) {
        const idx = ++regCounter;
        const username = `_lr${STATE.runId}_${idx}`;
        const r = await httpRequest('POST', '/api/register', {
          body: { username, email: `${username}@lt.local`, password: PASSWORD },
          headers: { 'X-Forwarded-For': nextVirtualIp() }
        });
        regHist.add(r.latencyMs);
        const k = statusKey(r);
        regStatus[k] = (regStatus[k] || 0) + 1;
        if (r.status !== 200 || !r.json || !r.json.ok) regFail++;
      }
    })());
  }
  await Promise.all(regWorkers);
  const regElapsed = (nowMs() - regStart) / 1000;
  result.register = {
    concurrency: opts.authConcurrency,
    rampSec: opts.authRamp,
    elapsedSec: roundNum(regElapsed, 2),
    requests: regHist.summary().count,
    qps: roundNum(regHist.summary().count / Math.max(0.001, regElapsed), 2),
    failures: regFail,
    statusCounts: regStatus,
    latencyMs: regHist.summary()
  };

  const logHist = new Hist();
  const logStatus = {};
  let logFail = 0;
  let logCounter = 0;
  const logDeadline = nowMs() + halfMs;
  const logStart = nowMs();
  const logWorkers = [];
  for (let i = 0; i < opts.authConcurrency; i++) {
    logWorkers.push((async () => {
      if (opts.authRamp > 0) {
        await sleep((i / Math.max(1, opts.authConcurrency)) * opts.authRamp * 1000);
      }
      while (nowMs() < logDeadline) {
        const acct = STATE.accounts[(logCounter++) % STATE.accounts.length];
        const r = await httpRequest('POST', '/api/login', {
          body: { username: acct.username, password: acct.password },
          headers: { 'X-Forwarded-For': nextVirtualIp() }
        });
        logHist.add(r.latencyMs);
        const k = statusKey(r);
        logStatus[k] = (logStatus[k] || 0) + 1;
        if (r.status !== 200 || !r.json || !r.json.token) logFail++;
      }
    })());
  }
  await Promise.all(logWorkers);
  const logElapsed = (nowMs() - logStart) / 1000;
  result.login = {
    concurrency: opts.authConcurrency,
    rampSec: opts.authRamp,
    elapsedSec: roundNum(logElapsed, 2),
    requests: logHist.summary().count,
    qps: roundNum(logHist.summary().count / Math.max(0.001, logElapsed), 2),
    failures: logFail,
    statusCounts: logStatus,
    latencyMs: logHist.summary()
  };

  probe.stop();
  result.eventLoop = probe.snapshot();
  result.serverErrors = STATE.server.errorLines.slice(-5);
  return result;
}

async function runWsScenario(opts) {
  const requested = opts.wsConnections;
  let tables = opts.wsTables;
  if (requested >= 4) tables = Math.min(opts.wsTables, Math.floor(requested / 4));
  else tables = 0;
  const needsExtraPool = requested > tables * 4;
  const neededAccounts = Math.max(1, tables * 4 + (needsExtraPool ? 1 : 0));
  await ensureAccounts(neededAccounts);
  if (process.env.LT_DEBUG) console.error(`[ws] accounts ready=${STATE.accounts.length}`);

  const roomIds = [];
  for (let t = 0; t < tables; t++) {
    const id = await createPrivateRoom(STATE.accounts[t * 4]);
    roomIds.push(id);
  }
  if (process.env.LT_DEBUG) console.error(`[ws] rooms created=${roomIds.length}`);

  const result = {
    requestedConnections: requested,
    tables,
    roomsCreated: roomIds.length,
    opened: 0,
    handshakeFailures: 0,
    handshakeErrors: [],
    identifyOk: 0,
    identifyFailures: 0,
    joinOk: 0,
    joinFailures: 0,
    gamesStarted: 0,
    gameStartFailures: 0,
    tablesStarted: 0,
    handshakeLatencyMs: null,
    identifyLatencyMs: null,
    joinLatencyMs: null,
    gameStartLatencyMs: null,
    authNegativeProbes: null,
    onlineWsAtHold: null,
    clientOpenAtHold: 0
  };

  const negative = { total: 0, rejected: 0, leaked: 0, details: [] };
  for (let i = 0; i < 2; i++) {
    negative.total++;
    try {
      const c = await createWsClient(`invalid_token_${STATE.runId}_${i}`, `bad-${i}`, { trackQueue: true, timeoutMs: 5000 });
      c.send({ type: 'identify', playerId: `bad_${i}`, name: `bad_${i}` });
      const m = await c.waitFor((x) => x.type === 'error' || x.type === 'identified', 3000, 'badIdentify');
      if (m.type === 'error') negative.rejected++;
      else negative.leaked++;
      negative.details.push(m.type);
      c.terminate();
    } catch (err) {
      negative.leaked++;
      negative.details.push(`error:${err.message}`);
    }
  }
  result.authNegativeProbes = negative;

  const handshakeHist = new Hist();
  const identifyHist = new Hist();
  const joinHist = new Hist();
  const startHist = new Hist();

  const probe = new LoopProbe('ws');
  await probe.start();

  const tableSlots = [];
  for (let t = 0; t < tables; t++) {
    tableSlots.push({ roomId: roomIds[t], clients: [null, null, null, null], joined: 0 });
  }
  const allClients = [];
  const total = requested;
  const connectTasks = [];
  for (let i = 0; i < total; i++) {
    connectTasks.push((async () => {
      if (opts.wsRamp > 0 && total > 1) {
        await sleep((i / (total - 1)) * opts.wsRamp * 1000);
      }
      const isTable = i < tables * 4;
      const tableIdx = isTable ? Math.floor(i / 4) : -1;
      const seat = isTable ? i % 4 : -1;
      // 额外“只连接不入桌”的连接统一使用独立大厅账号，避免与在房玩家同账号触发用户名重连接管
      const acctIdx = isTable ? tableIdx * 4 + seat : tables * 4;
      const acct = STATE.accounts[acctIdx];
      const playerId = isTable ? `lt_ws_${tableIdx}_${seat}` : `lt_ws_extra_${i}`;
      const client = new WsClient(STATE.port, acct.token, `ws-${i}`, { trackQueue: true });
      const t0 = nowMs();
      try {
        await client.connect(15000);
        result.opened++;
        handshakeHist.add(nowMs() - t0);
      } catch (err) {
        result.handshakeFailures++;
        if (result.handshakeErrors.length < 10) result.handshakeErrors.push(err.message);
        return;
      }
      allClients.push(client);

      const ti = nowMs();
      try {
        client.send({ type: 'identify', playerId, name: acct.username });
        const m = await client.waitFor((x) => x.type === 'identified' || x.type === 'error', 12000, `identify-${i}`);
        if (m.type !== 'identified') {
          result.identifyFailures++;
          client.terminate();
          return;
        }
        result.identifyOk++;
        identifyHist.add(nowMs() - ti);
      } catch (_) {
        result.identifyFailures++;
        client.terminate();
        return;
      }

      if (!isTable) {
        client.stopQueueing();
        return;
      }

      const tj = nowMs();
      try {
        client.send({ type: 'joinRoom', roomId: roomIds[tableIdx], playerId });
        const jm = await client.waitFor((x) => x.type === 'joinedRoom' || x.type === 'error', 8000, `join-${i}`);
        if (jm.type !== 'joinedRoom') {
          result.joinFailures++;
          client.terminate();
          return;
        }
        result.joinOk++;
        joinHist.add(nowMs() - tj);
        const slot = tableSlots[tableIdx];
        slot.clients[seat] = client;
        slot.joined++;
      } catch (_) {
        result.joinFailures++;
        client.terminate();
      }
    })());
  }
  await Promise.all(connectTasks);
  if (process.env.LT_DEBUG) {
    console.error(`[ws] connectTasks done opened=${result.opened} idOk=${result.identifyOk} joinOk=${result.joinOk} joinedTables=${tableSlots.filter(s => s.joined === 4).length}`);
  }

  const startJobs = [];
  for (const slot of tableSlots) {
    if (slot.joined < 4 || slot.clients.some((c) => !c)) {
      result.gameStartFailures++;
      continue;
    }
    const waits = slot.clients.map((c, idx) =>
      c.waitFor((x) => x.type === 'gameStarted' || x.type === 'error', 12000, `start-${slot.roomId}-${idx}`)
    );
    const readyAt = nowMs();
    for (const c of slot.clients) c.send({ type: 'ready' });
    startJobs.push({ slot, waits, readyAt });
  }
  const startResults = await Promise.all(startJobs.map(async (job) => {
    try {
      const msgs = await Promise.all(job.waits);
      return { job, msgs };
    } catch (err) {
      return { job, err };
    }
  }));
  for (const r of startResults) {
    const slot = r.job.slot;
    if (r.err) {
      result.gameStartFailures++;
      if (process.env.LT_DEBUG) console.error(`[ws] table ${slot.roomId} start err ${r.err.message}`);
      continue;
    }
    if (r.msgs.every((m) => m.type === 'gameStarted')) {
      result.gamesStarted++;
      result.tablesStarted++;
      startHist.add(nowMs() - r.job.readyAt);
      for (const c of slot.clients) c.stopQueueing();
      if (process.env.LT_DEBUG) console.error(`[ws] table ${slot.roomId} started in ${Math.round(nowMs() - r.job.readyAt)}ms`);
    } else {
      result.gameStartFailures++;
      if (process.env.LT_DEBUG) console.error(`[ws] table ${slot.roomId} start non-gameStarted ${r.msgs.map(m => m.type).join(',')}`);
    }
  }

  if (opts.wsDuration > 0) await sleep(opts.wsDuration * 1000);
  if (process.env.LT_DEBUG) console.error('[ws] hold done');
  const healthAtHold = await httpRequest('GET', '/health', { timeoutMs: 5000 });
  if (healthAtHold.status === 200 && healthAtHold.json) {
    // /health 的 onlineWs 含 LoopProbe 自身 1 条探测连接，剔除后为被测连接数
    result.onlineWsAtHold = Math.max(0, healthAtHold.json.onlineWs - 1);
    result.memoryAtHoldMb = healthAtHold.json.memoryMB;
  }
  result.clientOpenAtHold = allClients.filter((c) => !c.closed && c.ws && c.ws.readyState === WebSocket.OPEN).length;

  for (const slot of tableSlots) {
    for (const c of slot.clients) {
      if (c && !c.closed) c.send({ type: 'leaveRoom' });
    }
  }
  await sleep(250);
  for (const c of allClients) c.terminate();
  await sleep(150);

  probe.stop();
  result.handshakeLatencyMs = handshakeHist.summary();
  result.identifyLatencyMs = identifyHist.summary();
  result.joinLatencyMs = joinHist.summary();
  result.gameStartLatencyMs = startHist.summary();
  result.eventLoop = probe.snapshot();
  result.serverErrors = STATE.server.errorLines.slice(-5);
  result.dbBusyLines = STATE.server.dbBusyLines;
  return result;
}

async function withTimeout(promise, ms, label) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timeout:${label}`)), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function isMainCardLocal(card, trumpSuit, currentLevel) {
  if (!card) return false;
  if (card.isJoker) return true;
  if (card.value === currentLevel) return true;
  if (card.value === '2') return true;
  if (card.suit === trumpSuit) return true;
  return false;
}

function chooseFanoutCard(table, client) {
  const hand = client.hand || [];
  const usable = hand.filter((c) => !client.excludeIds.has(c.id));
  if (usable.length === 0) return hand[0] || null;
  const lead = table.roundLead;
  if (!lead) return usable[0];
  const leadIsMain = isMainCardLocal(lead, table.trumpSuit, table.currentLevel);
  const leadSuit = leadIsMain ? '__main__' : lead.suit;
  const matches = usable.filter((c) => {
    const m = isMainCardLocal(c, table.trumpSuit, table.currentLevel);
    return leadIsMain ? m : (!m && c.suit === leadSuit);
  });
  if (matches.length > 0) return matches[0];
  return usable[0];
}

function scheduleFanoutPlay(table) {
  if (!table.gate || table.ended) return;
  for (const client of table.clients) {
    if (!client || !client.playing) continue;
    if (client.myIndex !== table.currentTurn) continue;
    if (client.pendingPlay) continue;
    if (!client.hand || client.hand.length === 0) continue;
    const card = chooseFanoutCard(table, client);
    if (!card) continue;
    client.pendingPlay = true;
    client.lastTriedId = card.id;
    const sentAt = nowMs();
    // 本墩内该玩家只会出一次牌，未知服务端 roundCount 时同时登记 1..4，
    // 接收端用 cardsPlayed 自带的 roundCount 精确匹配，避免跨客户端处理时序造成错配。
    for (let r = 1; r <= 4; r++) table.sendTimes.set(`${r}:${client.myIndex}`, sentAt);
    table.playsSent++;
    client.send({ type: 'playCards', cardIds: [card.id] });
  }
}

function installFanoutHandler(client, table) {
  client.onMessage((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'gameStarted') {
      client.myIndex = msg.playerIndex;
      client.position = msg.position;
      client.hand = [];
      client.pendingPlay = false;
      client.excludeIds = new Set();
      client.roundCountInTrick = 0;
      client.lastPlayKey = null;
      table.trumpSuit = msg.trumpSuit;
      table.currentLevel = msg.currentLevel;
      return;
    }
    if (msg.type === 'cardDealt') {
      if (msg.card && msg.card.id) client.hand.push(msg.card);
      return;
    }
    if (msg.type === 'canDeclare') {
      if (!table.declaredOnce) {
        table.declaredOnce = true;
        client.send({ type: 'declareJoker' });
      }
      return;
    }
    if (msg.type === 'startBurying') {
      if (Array.isArray(msg.hand)) {
        client.hand = msg.hand.slice();
        const ids = msg.hand.slice(0, 6).map((c) => c.id);
        if (ids.length === 6) client.send({ type: 'buryCards', cardIds: ids });
      }
      return;
    }
    if (msg.type === 'jokerClaimStart') {
      if (Array.isArray(msg.hand)) client.hand = msg.hand.slice();
      if (typeof msg.bankerIndex === 'number' && msg.bankerIndex !== client.myIndex) {
        client.send({ type: 'jokerClaimChoice', count: 0 });
      }
      return;
    }
    if (msg.type === 'jokerClaimDone') {
      if (Array.isArray(msg.hand)) client.hand = msg.hand.slice();
      table.trumpSuit = msg.trumpSuit;
      table.currentLevel = msg.currentLevel;
      table.currentTurn = msg.currentTurn;
      table.roundLead = null;
      client.pendingPlay = false;
      client.excludeIds = new Set();
      client.roundCountInTrick = 0;
      client.lastPlayKey = null;
      client.playing = true;
      table.playingCount++;
      if (table.playingCount === 4) table.resolvePlaying();
      scheduleFanoutPlay(table);
      return;
    }
    if (msg.type === 'newRound') {
      table.roundLead = null;
      table.currentTurn = msg.currentTurn;
      client.roundCountInTrick = 0;
      client.lastPlayKey = null;
      scheduleFanoutPlay(table);
      return;
    }
    if (msg.type === 'nextTurn') {
      table.currentTurn = msg.currentTurn;
      if (client.lastPlayKey) {
        const st = table.sendTimes.get(client.lastPlayKey);
        if (st != null) table.latNext.add(nowMs() - st);
        client.lastPlayKey = null;
      }
      scheduleFanoutPlay(table);
      return;
    }
    if (msg.type === 'cardsPlayed') {
      const key = `${msg.roundCount}:${msg.playerIndex}`;
      client.roundCountInTrick = (client.roundCountInTrick || 0) + 1;
      const st = table.sendTimes.get(key);
      if (msg.playerIndex === client.myIndex) {
        client.pendingPlay = false;
        client.excludeIds = new Set();
        if (st != null) table.latPlayAck.add(nowMs() - st);
        if (Array.isArray(msg.cards)) {
          const ids = new Set(msg.cards.map((c) => c.id));
          client.hand = client.hand.filter((c) => !ids.has(c.id));
        }
      } else if (st != null) {
        table.latCards.add(nowMs() - st);
        client.lastPlayKey = key;
      }
      if (msg.roundCount === 1) {
        table.roundLead = (msg.cards && msg.cards[0]) || null;
      }
      return;
    }
    if (msg.type === 'error') {
      table.errors++;
      table.lastError = msg.message || '';
      if (client.pendingPlay) {
        client.pendingPlay = false;
        if (client.lastTriedId) client.excludeIds.add(client.lastTriedId);
        setTimeout(() => scheduleFanoutPlay(table), 25);
      }
      return;
    }
    if (msg.type === 'gameEnd') {
      table.ended = true;
      return;
    }
  });
}

async function runFanoutScenario(opts) {
  const tables = Math.max(1, Math.min(10, opts.fanoutTables));
  const specsPerRoom = Math.max(0, Math.min(20, opts.fanoutSpectators));
  const neededAccounts = tables * 4 + specsPerRoom;
  await ensureAccounts(neededAccounts);

  const result = {
    tables,
    roomIds: [],
    spectatorsPerRoom: specsPerRoom,
    tablesReachedPlaying: 0,
    spectatorsConnected: 0,
    spectatorFailures: 0,
    setupMs: null,
    durationSec: opts.fanoutDuration,
    playsSent: 0,
    errors: 0,
    lastError: null,
    cardsPlayedLatencyMs: null,
    nextTurnLatencyMs: null,
    playAckLatencyMs: null,
    perTable: [],
    eventLoop: null
  };

  const probe = new LoopProbe('fanout');
  const setupStart = nowMs();
  await probe.start();

  const tableStates = [];
  for (let t = 0; t < tables; t++) {
    const roomId = t + 1;
    result.roomIds.push(roomId);
    const table = {
      index: t,
      roomId,
      clients: [],
      spectators: [],
      declaredOnce: false,
      roundLead: null,
      currentTurn: null,
      trumpSuit: null,
      currentLevel: null,
      playingCount: 0,
      playsSent: 0,
      errors: 0,
      lastError: null,
      ended: false,
      gate: false,
      sendTimes: new Map(),
      latCards: new Hist(),
      latNext: new Hist(),
      latPlayAck: new Hist()
    };
    table.playingPromise = new Promise((resolve) => { table.resolvePlaying = resolve; });
    for (let seat = 0; seat < 4; seat++) {
      const acct = STATE.accounts[t * 4 + seat];
      const playerId = `lt_f_${t}_${seat}`;
      const client = await createWsClient(acct.token, `fanout-${t}-${seat}`, { trackQueue: true, timeoutMs: 10000 });
      installFanoutHandler(client, table);
      client.send({ type: 'identify', playerId, name: acct.username });
      const im = await client.waitFor((x) => x.type === 'identified' || x.type === 'error', 8000, 'fan-identify');
      if (im.type !== 'identified') throw new Error(`fanout identify 失败: ${im.message || ''}`);
      client.stopQueueing();
      client.send({ type: 'joinRoom', roomId, playerId });
      const jm = await client.waitFor((x) => x.type === 'joinedRoom' || x.type === 'error', 8000, 'fan-join');
      if (jm.type !== 'joinedRoom') throw new Error(`fanout join 失败: ${jm.message || ''}`);
      table.clients.push(client);
    }
    tableStates.push(table);
  }

  await Promise.all(tableStates.map(async (table) => {
    for (const client of table.clients) {
      client.send({ type: 'ready' });
    }
    await withTimeout(table.playingPromise, 45000, `fanout-playing-${table.index}`);
    result.tablesReachedPlaying++;
  }));

  if (specsPerRoom > 0) {
    for (const table of tableStates) {
      for (let k = 0; k < specsPerRoom; k++) {
        const acct = STATE.accounts[tables * 4 + k];
        const pid = `lt_fs_${table.index}_${k}`;
        try {
          const c = await createWsClient(acct.token, `spec-${table.index}-${k}`, { trackQueue: true, timeoutMs: 8000 });
          const spec = { lastPlayKey: null, msgCount: 0, typeCounts: {} };
          c.onMessage((msg) => {
            if (!msg || !msg.type) return;
            spec.msgCount++;
            spec.typeCounts[msg.type] = (spec.typeCounts[msg.type] || 0) + 1;
            if (msg.type === 'newRound') {
              spec.lastPlayKey = null;
            } else if (msg.type === 'cardsPlayed') {
              const key = `${msg.roundCount}:${msg.playerIndex}`;
              const st = table.sendTimes.get(key);
              if (st != null) table.latCards.add(nowMs() - st);
              spec.lastPlayKey = key;
            } else if (msg.type === 'nextTurn') {
              if (spec.lastPlayKey) {
                const st = table.sendTimes.get(spec.lastPlayKey);
                if (st != null) table.latNext.add(nowMs() - st);
                spec.lastPlayKey = null;
              }
            }
          });
          c.send({ type: 'identify', playerId: pid, name: acct.username });
          const im = await c.waitFor((x) => x.type === 'identified' || x.type === 'error', 8000, 'spec-identify');
          if (im.type !== 'identified') {
            result.spectatorFailures++;
            c.terminate();
            continue;
          }
          c.send({ type: 'spectateRoom', roomId: table.roomId });
          const sm = await c.waitFor((x) => x.type === 'spectating' || x.type === 'error', 8000, 'spectate');
          if (sm.type !== 'spectating') {
            result.spectatorFailures++;
            c.terminate();
            continue;
          }
          c.stopQueueing();
          c.spectatorTypeCounts = spec.typeCounts;
          table.spectators.push(c);
          result.spectatorsConnected++;
        } catch (_) {
          result.spectatorFailures++;
        }
      }
    }
  }

  result.setupMs = roundNum(nowMs() - setupStart, 1);
  for (const table of tableStates) {
    table.gate = true;
    scheduleFanoutPlay(table);
  }

  if (opts.fanoutDuration > 0) await sleep(opts.fanoutDuration * 1000);
  for (const table of tableStates) table.ended = true;
  probe.stop();

  const allCards = new Hist();
  const allNext = new Hist();
  const allAck = new Hist();
  for (const table of tableStates) {
    allCards.merge(table.latCards);
    allNext.merge(table.latNext);
    allAck.merge(table.latPlayAck);
    result.playsSent += table.playsSent;
    result.errors += table.errors;
    if (table.lastError) result.lastError = table.lastError;
    result.perTable.push({
      table: table.index,
      roomId: table.roomId,
      spectators: table.spectators.length,
      spectatorMsgTypes: table.spectators.length ? table.spectators[0].spectatorTypeCounts || {} : {},
      playsSent: table.playsSent,
      errors: table.errors,
      cardsPlayed: table.latCards.summary(),
      nextTurn: table.latNext.summary(),
      playAck: table.latPlayAck.summary()
    });
  }
  result.cardsPlayedLatencyMs = allCards.summary();
  result.nextTurnLatencyMs = allNext.summary();
  result.playAckLatencyMs = allAck.summary();
  result.eventLoop = probe.snapshot();

  for (const table of tableStates) {
    for (const s of table.spectators) s.terminate();
    for (const c of table.clients) c.send({ type: 'leaveRoom' });
  }
  await sleep(350);
  for (const table of tableStates) {
    for (const c of table.clients) c.terminate();
  }
  await sleep(150);
  result.serverErrors = STATE.server.errorLines.slice(-5);
  result.dbBusyLines = STATE.server.dbBusyLines;
  return result;
}

async function runSlowScenario(opts) {
  const rooms = Math.max(1, opts.slowRooms);
  await ensureAccounts(rooms * 4);
  const result = {
    rooms,
    connectionsPerRoom: 4,
    slowClients: rooms,
    spammersPerRoom: 3,
    durationSec: opts.slowDuration,
    ratePerSpammerPerSec: opts.slowRate,
    spamPacketsSent: 0,
    readerReceivedBytesAvg: 0,
    approxBytesQueuedForSlow: 0,
    healthBefore: null,
    healthAfter: null,
    memory: null,
    serverAliveAfter: null,
    onlineWsDuring: null,
    slowConnectionsStillOpenOnServer: null,
    eventLoop: null
  };

  const probe = new LoopProbe('slow', { healthIntervalMs: 500 });
  await probe.start();

  const roomStates = [];
  for (let r = 0; r < rooms; r++) {
    const roomId = await createPrivateRoom(STATE.accounts[r * 4]);
    const clients = [];
    for (let seat = 0; seat < 4; seat++) {
      const acct = STATE.accounts[r * 4 + seat];
      const pad = opts.slowPlayerIdPad > 0 ? `_${'x'.repeat(opts.slowPlayerIdPad)}` : '';
      const pid = `lt_slow_${r}_${seat}${pad}`;
      const c = await createWsClient(acct.token, `slow-${r}-${seat}`, { trackQueue: true, timeoutMs: 10000 });
      c.send({ type: 'identify', playerId: pid, name: acct.username });
      const im = await c.waitFor((x) => x.type === 'identified' || x.type === 'error', 8000, 'slow-identify');
      if (im.type !== 'identified') throw new Error(`slow identify 失败: ${im.message || ''}`);
      c.send({ type: 'joinRoom', roomId, playerId: pid });
      const jm = await c.waitFor((x) => x.type === 'joinedRoom' || x.type === 'error', 8000, 'slow-join');
      if (jm.type !== 'joinedRoom') throw new Error(`slow join 失败: ${jm.message || ''}`);
      c.stopQueueing();
      clients.push(c);
    }
    roomStates.push({ roomId, clients, slow: clients[0], spammers: clients.slice(1) });
  }

  const hb = await httpRequest('GET', '/health', { timeoutMs: 5000 });
  result.healthBefore = hb.json ? { onlineWs: Math.max(0, hb.json.onlineWs - 1), rawOnlineWs: hb.json.onlineWs, memoryMB: hb.json.memoryMB } : { status: hb.status };
  const osRssBefore = await getOsRssBytes(STATE.serverPid);

  for (const rs of roomStates) {
    rs.slow.stopQueueing();
    rs.slow.pauseReading();
  }
  const baseBytes = roomStates.map((rs) => rs.spammers.map((s) => s.bytesReceived));

  let rateLimitedErrors = 0;
  const spamDeadline = nowMs() + opts.slowDuration * 1000;
  const intervalMs = Math.max(10, Math.floor(1000 / Math.max(1, opts.slowRate)));
  const spamTasks = [];
  for (const rs of roomStates) {
    for (let si = 0; si < rs.spammers.length; si++) {
      const spammer = rs.spammers[si];
      spammer.onMessage((msg) => {
        if (msg && msg.type === 'error') rateLimitedErrors++;
      });
      spamTasks.push((async () => {
        let toggle = si % 2;
        while (nowMs() < spamDeadline) {
          if (spammer.send(toggle % 2 === 0 ? { type: 'ready' } : { type: 'cancelReady' })) {
            result.spamPacketsSent++;
          }
          toggle++;
          await sleep(intervalMs);
        }
      })());
    }
  }
  await Promise.all(spamTasks);

  let readerReceivedBytes = 0;
  let readerCount = 0;
  roomStates.forEach((rs, ri) => {
    rs.spammers.forEach((s, si) => {
      const delta = s.bytesReceived - baseBytes[ri][si];
      readerReceivedBytes += delta;
      readerCount++;
    });
  });
  result.readerReceivedBytesAvg = readerCount ? Math.round(readerReceivedBytes / readerCount) : 0;
  result.approxBytesQueuedForSlow = result.readerReceivedBytesAvg;
  result.spamRateLimitedErrors = rateLimitedErrors;

  const ha = await httpRequest('GET', '/health', { timeoutMs: 5000 });
  result.healthAfter = ha.json ? { onlineWs: Math.max(0, ha.json.onlineWs - 1), rawOnlineWs: ha.json.onlineWs, memoryMB: ha.json.memoryMB } : { status: ha.status };
  result.serverAliveAfter = ha.status === 200 && !!ha.json && !!ha.json.ok;
  result.onlineWsDuring = ha.json ? Math.max(0, ha.json.onlineWs - 1) : null;
  if (ha.json) {
    result.slowConnectionsStillOpenOnServer = Math.max(0, ha.json.onlineWs - 1 - rooms * 3);
  }
  const osRssAfter = await getOsRssBytes(STATE.serverPid);

  probe.stop();
  const snap = probe.snapshot();
  result.eventLoop = {
    loopLagMs: snap.loopLagMs,
    healthLatencyMs: snap.healthLatencyMs,
    healthSamples: snap.healthSamples
  };
  result.memory = snap.memory;
  if (osRssBefore != null && osRssAfter != null) {
    result.memory.beforeBufferOsRssMb = roundNum(osRssBefore / 1048576, 2);
    result.memory.afterBufferOsRssMb = roundNum(osRssAfter / 1048576, 2);
    result.memory.deltaBufferOsRssMb = roundNum((osRssAfter - osRssBefore) / 1048576, 2);
    result.memory.deltaBufferOsRssMbPerSec = roundNum(((osRssAfter - osRssBefore) / 1048576) / Math.max(0.001, opts.slowDuration), 3);
  }

  for (const rs of roomStates) {
    rs.slow.resumeReading();
    for (const c of rs.clients) c.send({ type: 'leaveRoom' });
  }
  await sleep(300);
  for (const rs of roomStates) {
    for (const c of rs.clients) c.terminate();
  }
  await sleep(200);
  result.serverErrors = STATE.server.errorLines.slice(-5);
  return result;
}

async function runReconnectScenario(opts) {
  const tables = Math.max(1, opts.reconnectTables);
  await ensureAccounts(tables * 4);
  const result = {
    tables,
    reconnectDelayMs: opts.reconnectDelay,
    reconnectRampSec: opts.reconnectRamp,
    preDisconnectHands: [],
    reconnectState: null,
    attempted: 0,
    success: 0,
    failed: 0,
    successRatePct: null,
    latencyMs: null,
    duplicateSeatAccounts: 0,
    wrongSeatCountTables: 0,
    stateMissing: 0,
    handShort: 0,
    positionMismatch: 0,
    indexConflictTables: 0,
    failedDetails: [],
    eventLoop: null,
    onlineWsAfter: null
  };

  const tableLookup = [];
  for (let t = 0; t < tables; t++) {
    const roomId = await createPrivateRoom(STATE.accounts[t * 4]);
    const clients = [];
    for (let seat = 0; seat < 4; seat++) {
      const acct = STATE.accounts[t * 4 + seat];
      const playerId = `lt_rc_${t}_${seat}`;
      const c = await createWsClient(acct.token, `rc-${t}-${seat}`, { trackQueue: true, timeoutMs: 10000 });
      c.dealtCount = 0;
      c.onMessage((msg) => {
        if (msg.type === 'cardDealt') c.dealtCount++;
      });
      c.send({ type: 'identify', playerId, name: acct.username });
      const im = await c.waitFor((x) => x.type === 'identified' || x.type === 'error', 8000, 'rc-identify');
      if (im.type !== 'identified') throw new Error(`reconnect identify 失败: ${im.message || ''}`);
      c.stopQueueing();
      c.send({ type: 'joinRoom', roomId, playerId });
      const jm = await c.waitFor((x) => x.type === 'joinedRoom' || x.type === 'error', 8000, 'rc-join');
      if (jm.type !== 'joinedRoom') throw new Error(`reconnect join 失败: ${jm.message || ''}`);
      c.position = jm.position;
      c.playerId = playerId;
      c.account = acct;
      clients.push(c);
    }
    const startWaits = clients.map((c, idx) =>
      c.waitFor((x) => x.type === 'gameStarted' || x.type === 'error', 12000, `rc-start-${t}-${idx}`)
    );
    for (const c of clients) c.send({ type: 'ready' });
    const starts = await Promise.all(startWaits);
    for (let seat = 0; seat < 4; seat++) {
      if (starts[seat].type === 'gameStarted') {
        clients[seat].myIndex = starts[seat].playerIndex;
        clients[seat].position = starts[seat].position;
      }
    }
    tableLookup.push({ table: t, roomId, clients });
  }

  await sleep(2300);
  for (const t of tableLookup) {
    const tablePre = [];
    for (const c of t.clients) {
      tablePre.push({
        username: c.account.username,
        token: c.account.token,
        playerId: c.playerId,
        position: c.position,
        myIndex: c.myIndex,
        dealtCount: c.dealtCount
      });
    }
    result.preDisconnectHands.push(tablePre.map((p) => p.dealtCount));
  }

  const probe = new LoopProbe('reconnect');
  await probe.start();

  const rsHist = new Hist();
  let rsOk = 0;
  let rsFail = 0;
  const rsTasks = [];
  for (const t of tableLookup) {
    for (const c of t.clients) {
      const acct = c.account;
      rsTasks.push((async () => {
        const r = await httpRequest('POST', '/api/reconnectState', {
          body: { username: acct.username },
          headers: {
            Authorization: `Bearer ${acct.token}`,
            'X-Forwarded-For': nextVirtualIp()
          }
        });
        rsHist.add(r.latencyMs);
        const ok = r.status === 200 && r.json && r.json.ok && r.json.canReconnect === true && r.json.roomId === t.roomId;
        if (ok) rsOk++;
        else rsFail++;
      })());
    }
  }
  await Promise.all(rsTasks);
  result.reconnectState = {
    requests: rsOk + rsFail,
    canReconnectOk: rsOk,
    failures: rsFail,
    latencyMs: rsHist.summary()
  };

  for (const t of tableLookup) {
    for (const c of t.clients) c.terminate();
  }
  if (opts.reconnectDelay > 0) await sleep(opts.reconnectDelay);

  const reconnectHist = new Hist();
  const reconnectResults = [];
  const reconTasks = [];
  for (const t of tableLookup) {
    const tableResults = new Array(4).fill(null);
    reconnectResults.push(tableResults);
    for (let seat = 0; seat < 4; seat++) {
      const c = t.clients[seat];
      const pre = {
        username: c.account.username,
        token: c.account.token,
        playerId: c.playerId,
        position: c.position,
        myIndex: c.myIndex,
        dealtCount: c.dealtCount
      };
      reconTasks.push((async () => {
        if (opts.reconnectRamp > 0) {
          await sleep(((t.table * 4 + seat) / Math.max(1, tables * 4)) * opts.reconnectRamp * 1000);
        }
        const start = nowMs();
        const entry = {
          seat,
          ok: false,
          latencyMs: null,
          msg: null,
          error: null,
          game: null
        };
        const client = new WsClient(STATE.port, pre.token, `recon-${t.table}-${seat}`, { trackQueue: true });
        try {
          await client.connect(12000);
          client.send({ type: 'identify', playerId: pre.playerId, name: pre.username, roomId: t.roomId });
          const m = await client.waitFor((x) => x.type === 'reconnected' || x.type === 'error', 12000, `recon-${t.table}-${seat}`);
          if (m.type !== 'reconnected') {
            entry.error = m.message || 'ws_error';
            client.terminate();
          } else {
            entry.ok = true;
            entry.latencyMs = nowMs() - start;
            entry.msg = m;
            reconnectHist.add(entry.latencyMs);
            client.stopQueueing();
            entry.game = client;
          }
        } catch (err) {
          entry.error = err.message;
          client.terminate();
        }
        tableResults[seat] = entry;
      })());
    }
  }
  await Promise.all(reconTasks);
  result.attempted = tables * 4;
  for (let t = 0; t < tables; t++) {
    const preList = result.preDisconnectHands[t];
    const entries = reconnectResults[t];
    const indices = [];
    for (let seat = 0; seat < 4; seat++) {
      const e = entries[seat];
      if (!e || !e.ok) {
        result.failed++;
        if (result.failedDetails.length < 10) result.failedDetails.push(`t${t}s${seat}:${e ? e.error : 'none'}`);
        continue;
      }
      result.success++;
      const m = e.msg;
      const players = m.roomInfo && Array.isArray(m.roomInfo.players) ? m.roomInfo.players : [];
      const names = new Set(players.map((p) => p && p.name));
      if (players.length !== 4 || names.size !== 4) {
        result.wrongSeatCountTables++;
        if (players.length > 4 || players.length < 4) result.duplicateSeatAccounts++;
      }
      const gs = m.gameState;
      if (!gs || !Array.isArray(gs.hand)) {
        result.stateMissing++;
      } else if (gs.hand.length < preList[seat]) {
        result.handShort++;
      }
      const prePos = tableLookup[t].clients[seat].position;
      if (m.position !== prePos) result.positionMismatch++;
      indices.push(m.playerIndex);
    }
    const uniq = new Set(indices);
    if (indices.length > 0 && (uniq.size !== indices.length || !indices.includes(0) || !indices.includes(3))) {
      result.indexConflictTables++;
    }
  }
  await sleep(250);
  const healthAfterReconnect = await httpRequest('GET', '/health', { timeoutMs: 5000 });
  result.onlineWsAfter = healthAfterReconnect.status === 200 && healthAfterReconnect.json
    ? Math.max(0, healthAfterReconnect.json.onlineWs - 1)
    : null;
  for (let t = 0; t < tables; t++) {
    for (let seat = 0; seat < 4; seat++) {
      const e = reconnectResults[t][seat];
      if (e && e.ok && e.game) {
        e.game.send({ type: 'leaveRoom' });
      }
    }
  }
  await sleep(300);
  for (let t = 0; t < tables; t++) {
    for (let seat = 0; seat < 4; seat++) {
      const e = reconnectResults[t][seat];
      if (e && e.ok && e.game) e.game.terminate();
    }
  }
  await sleep(200);

  result.successRatePct = result.attempted > 0 ? roundNum((result.success / result.attempted) * 100, 2) : 0;
  result.latencyMs = reconnectHist.summary();
  probe.stop();
  result.eventLoop = probe.snapshot();
  result.serverErrors = STATE.server.errorLines.slice(-5);
  result.dbBusyLines = STATE.server.dbBusyLines;
  return result;
}

function waitForChildLine(child, matcher, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    let buf = '';
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(`等待子进程输出超时: ${label}`));
    }, timeoutMs);
    const onData = (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (matcher(line)) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          child.stdout.removeListener('data', onData);
          resolve(line);
          return;
        }
      }
    };
    child.stdout.on('data', onData);
    child.once('error', (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error(`子进程提前退出 code=${code} label=${label}`));
    });
  });
}

async function runLockCycle(cycleName, holdMs) {
  const beforeErrorCount = STATE.server.errorLines.length;
  const beforeBusy = STATE.server.dbBusyLines;
  const probe = new LoopProbe(`db-${cycleName}`, { healthIntervalMs: 1000 });
  await probe.start();
  await ensureAccounts(1);
  const acct = STATE.accounts[0];
  const baseHealth = await httpRequest('GET', '/health', { timeoutMs: 5000, freshAgent: true });

  const childCode = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(${JSON.stringify(STATE.server.tempDb)});
    db.exec('PRAGMA busy_timeout = 5000');
    const hold = ${Number(holdMs)};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      db.exec('BEGIN IMMEDIATE');
      process.stdout.write('LOCKED\\n');
      await sleep(hold);
      db.exec('COMMIT');
      process.stdout.write('RELEASED\\n');
      db.close();
    })().catch((e) => {
      process.stderr.write(String(e && e.stack ? e.stack : e) + '\\n');
      process.exit(1);
    });
  `;
  const child = spawn(process.execPath, ['--no-warnings', '-e', childCode], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let childStderr = '';
  child.stderr.on('data', (d) => { childStderr += d.toString(); });
  let released = false;
  child.stdout.on('data', (d) => {
    if (d.toString().includes('RELEASED')) released = true;
  });
  let lockedLine = '';
  try {
    lockedLine = await waitForChildLine(child, (line) => line === 'LOCKED', 6000, 'LOCKED');
  } catch (err) {
    try { child.kill(); } catch (_) {}
    probe.stop();
    return { cycle: cycleName, holdMs, error: err.message, stderr: childStderr };
  }

  const username = `_ld${STATE.runId}_${Date.now().toString(36)}`;
  const lockStart = nowMs();
  const regP = httpRequest('POST', '/api/register', {
    body: { username, email: `${username}@lt.local`, password: PASSWORD },
    headers: { 'X-Forwarded-For': nextVirtualIp() },
    timeoutMs: 12000,
    freshAgent: true
  });
  const loginP = httpRequest('POST', '/api/login', {
    body: { username: acct.username, password: acct.password },
    headers: { 'X-Forwarded-For': nextVirtualIp() },
    timeoutMs: 12000,
    freshAgent: true
  });
  await sleep(120);
  const healthP = httpRequest('GET', '/health', { timeoutMs: 12000, freshAgent: true });
  const [regRes, loginRes, healthRes] = await Promise.all([regP, loginP, healthP]);
  const lockEnd = nowMs();

  const exitPromise = new Promise((resolve) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    child.once('exit', (code) => resolve(code));
  });
  let exitTimer = null;
  const exitCode = await Promise.race([
    exitPromise,
    new Promise((resolve) => { exitTimer = setTimeout(() => resolve('TIMEOUT'), Math.max(500, holdMs + 3000)); })
  ]);
  clearTimeout(exitTimer);
  if (exitCode === 'TIMEOUT') {
    try { child.kill(); } catch (_) {}
  }
  probe.stop();
  const snap = probe.snapshot();
  const newErrors = STATE.server.errorLines.slice(beforeErrorCount);
  return {
    cycle: cycleName,
    holdMs,
    lockedObserved: !!lockedLine,
    childExitCode: exitCode === 'TIMEOUT' ? 'timeout' : exitCode,
    releasedObserved: released,
    baseHealthLatencyMs: roundNum(baseHealth.latencyMs, 2),
    register: {
      status: regRes.status,
      ok: !!(regRes.json && regRes.json.ok),
      latencyMs: roundNum(regRes.latencyMs, 2),
      message: regRes.json ? regRes.json.message : (regRes.error || null)
    },
    login: {
      status: loginRes.status,
      ok: !!(loginRes.json && loginRes.json.ok),
      hasToken: !!(loginRes.json && loginRes.json.token),
      latencyMs: roundNum(loginRes.latencyMs, 2),
      message: loginRes.json ? loginRes.json.message : (loginRes.error || null)
    },
    healthDuringLock: {
      status: healthRes.status,
      latencyMs: roundNum(healthRes.latencyMs, 2),
      error: healthRes.error || null
    },
    lockWindowMs: roundNum(lockEnd - lockStart, 1),
    eventLoop: {
      loopLagMs: snap.loopLagMs,
      maxPingLagMs: snap.loopLagMs.maxMs,
      healthLatencyMs: snap.healthLatencyMs
    },
    sqliteBusyLogDelta: STATE.server.dbBusyLines - beforeBusy,
    newServerErrors: newErrors.slice(-6),
    childStderr: childStderr.trim() || null
  };
}

async function runDblockScenario(opts) {
  const result = { cycles: [] };
  result.cycles.push(await runLockCycle('held_below_busy_timeout', opts.dblockHold));
  if (opts.dblockOverflowEnabled) {
    result.cycles.push(await runLockCycle('held_beyond_busy_timeout', opts.dblockOverflow));
  }
  return result;
}

function printHeader(opts, server) {
  if (opts.jsonOnly) return;
  console.log('\n================ 攉龙并发压测基线（阶段 79） ================');
  console.log(`[环境] Node ${process.version} | ${process.platform}/${process.arch} | CPU ${os.cpus().length} 核 | 内存 ${roundNum(os.totalmem() / 1073741824, 1)} GB`);
  console.log(`[隔离实例] http://127.0.0.1:${server.port} | PID ${server.pid} | 临时库 ${path.relative(ROOT, server.tempDb)}`);
  console.log(`[场景] ${opts.scenario}`);
}

function printResult(scenario, data) {
  const line = (s) => console.log(s);
  if (scenario === 'auth') {
    line('\n--- [场景1] 登录/注册风暴（express-rate-limit + bcryptjs 同步哈希） ---');
    line(`限流探测（同一 IP 70 次 /api/login）: 放行 ${data.rateLimitProbe.allowed}，429 拦截 ${data.rateLimitProbe.blocked}，首次 429 出现在第 ${data.rateLimitProbe.first429AtRequest} 次；状态 ${JSON.stringify(data.rateLimitProbe.statusCounts)}`);
    line(`注册风暴: 并发 ${data.register.concurrency}，ramp ${data.register.rampSec}s，${data.register.requests} 次，${data.register.qps} req/s，失败 ${data.register.failures}；延迟 ${fmtHist(data.register.latencyMs)}`);
    line(`登录风暴: 并发 ${data.login.concurrency}，ramp ${data.login.rampSec}s，${data.login.requests} 次，${data.login.qps} req/s，失败 ${data.login.failures}；延迟 ${fmtHist(data.login.latencyMs)}`);
    line(`事件循环延迟（clientPing RTT）: ${fmtHist(data.eventLoop.loopLagMs)}，卡顿 ${data.eventLoop.stalls} 次`);
    line(`服务端内存: OS RSS ${data.eventLoop.memory.firstOsRssMb}MB -> ${data.eventLoop.memory.lastOsRssMb}MB（+${data.eventLoop.memory.deltaOsRssMb}MB），heap ${data.eventLoop.memory.firstHeapMb}MB -> ${data.eventLoop.memory.lastHeapMb}MB`);
  } else if (scenario === 'ws') {
    line('\n--- [场景2] WS 并发连接 + identify + 入桌 + 开局 ---');
    line(`连接: 请求 ${data.requestedConnections}，握手成功 ${data.opened}，握手失败 ${data.handshakeFailures}；identify 成功 ${data.identifyOk}，失败 ${data.identifyFailures}；join 成功 ${data.joinOk}，失败 ${data.joinFailures}`);
    line(`开局: ${data.tablesStarted}/${data.tables} 桌成功（gameStartFailures=${data.gameStartFailures}）；鉴权负向探针 ${data.authNegativeProbes.rejected}/${data.authNegativeProbes.total} 被拒绝，泄露 ${data.authNegativeProbes.leaked}`);
    line(`握手延迟: ${fmtHist(data.handshakeLatencyMs)}`);
    line(`identify 延迟: ${fmtHist(data.identifyLatencyMs)}`);
    line(`joinRoom 延迟: ${fmtHist(data.joinLatencyMs)}`);
    line(`ready->gameStarted 延迟: ${fmtHist(data.gameStartLatencyMs)}`);
    line(`服务端在线连接 ${data.onlineWsAtHold}，客户端仍打开 ${data.clientOpenAtHold}，内存 ${JSON.stringify(data.memoryAtHoldMb || null)}`);
    line(`事件循环延迟（停留阶段）: ${fmtHist(data.eventLoop.loopLagMs)}，内存 ${data.eventLoop.memory.firstOsRssMb}MB -> ${data.eventLoop.memory.lastOsRssMb}MB`);
  } else if (scenario === 'fanout') {
    line('\n--- [场景3] 房间广播扇出（真实 4 人出牌 + 观战者） ---');
    line(`房间 ${data.tables} 桌，全部进入 playing=${data.tablesReachedPlaying}/${data.tables}（部署/发牌等准备 ${data.setupMs}ms），观战连接 ${data.spectatorsConnected}，失败 ${data.spectatorFailures}`);
    line(`出牌 ${data.playsSent} 手，错误 ${data.errors}${data.lastError ? `（${data.lastError}）` : ''}`);
    line(`cardsPlayed 接收延迟: ${fmtHist(data.cardsPlayedLatencyMs)}`);
    line(`nextTurn 接收延迟: ${fmtHist(data.nextTurnLatencyMs)}`);
    line(`出牌者收到自身 cardsPlayed 回执（服务端处理+回放）: ${fmtHist(data.playAckLatencyMs)}`);
    line(`事件循环延迟: ${fmtHist(data.eventLoop.loopLagMs)}，内存 ${data.eventLoop.memory.firstOsRssMb}MB -> ${data.eventLoop.memory.lastOsRssMb}MB`);
  } else if (scenario === 'slow') {
    line('\n--- [场景4] 慢客户端背压（暂停读取 + 持续广播） ---');
    line(`房间 ${data.rooms}，每房 1 个暂停读取客户端 + 3 个高频广播端；持续 ${data.durationSec}s，发送包 ${data.spamPacketsSent}，限流错误 ${data.spamRateLimitedErrors}`);
    line(`正常读者平均收到字节 ≈ ${data.readerReceivedBytesAvg} B，慢客户端应积压 ≈ ${data.approxBytesQueuedForSlow} B`);
    line(`服务端存活 ${data.serverAliveAfter}，/health onlineWs ${data.onlineWsDuring}（含慢连接≈${data.slowConnectionsStillOpenOnServer}），内存: ${JSON.stringify(data.memory)}`);
    line(`事件循环延迟: ${fmtHist(data.eventLoop.loopLagMs)}，/health 延迟: ${fmtHist(data.eventLoop.healthLatencyMs)}`);
  } else if (scenario === 'reconnect') {
    line('\n--- [场景5] 批量断线同时重连 ---');
    line(`桌数 ${data.tables}，重连 ${data.success}/${data.attempted} 成功（${data.successRatePct}%），失败 ${data.failed}`);
    line(`重连前 /api/reconnectState: ${data.reconnectState.canReconnectOk}/${data.reconnectState.requests} 正确（延迟 ${fmtHist(data.reconnectState.latencyMs)}）`);
    line(`重连延迟: ${fmtHist(data.latencyMs)}`);
    line(`重复入座/座位数异常 ${data.duplicateSeatAccounts}，座位数错误桌 ${data.wrongSeatCountTables}，状态缺失 ${data.stateMissing}，手牌回退 ${data.handShort}，位置错乱 ${data.positionMismatch}，playerIndex 冲突桌 ${data.indexConflictTables}`);
    line(`事件循环延迟: ${fmtHist(data.eventLoop.loopLagMs)}，重连后 onlineWs ${data.onlineWsAfter}`);
  } else if (scenario === 'dblock') {
    line('\n--- [场景6] SQLite 外部写锁竞争（busy_timeout=5000） ---');
    for (const c of data.cycles) {
      line(`[${c.cycle}] 持锁 ${c.holdMs}ms：register ${c.register.status} ${c.register.latencyMs}ms（${c.register.message || ''}）；login ${c.login.status} token=${c.login.hasToken} ${c.login.latencyMs}ms；/health 基线 ${c.baseHealthLatencyMs}ms -> 锁内 ${c.healthDuringLock.latencyMs}ms`);
      line(`  事件循环 ping 最大滞后 ${c.eventLoop.maxPingLagMs}ms；SQLITE_BUSY 日志 +${c.sqliteBusyLogDelta}；新增错误日志 ${JSON.stringify(c.newServerErrors)}`);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let server = null;
  let report = null;
  try {
    server = await startServer(opts);
    printHeader(opts, server);
    report = {
      meta: {
        stage: '79-concurrency-baseline',
        startedAt: new Date().toISOString(),
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        cpus: os.cpus().length,
        totalMemGb: roundNum(os.totalmem() / 1073741824, 2),
        serverPort: server.port,
        isolatedTempDb: path.relative(ROOT, server.tempDb),
        dbCleanedAfterRun: !opts.keepServer,
        options: opts,
        suggestedPackageScript: '"test:load": "node app/scripts/load-test-huolong.js"'
      },
      scenarios: {}
    };
    const order = ['auth', 'ws', 'fanout', 'slow', 'reconnect', 'dblock'];
    const runList = opts.scenario === 'all' ? order : [opts.scenario];
    for (const sc of runList) {
      const t0 = nowMs();
      let data;
      if (sc === 'auth') data = await runAuthScenario(opts);
      else if (sc === 'ws') data = await runWsScenario(opts);
      else if (sc === 'fanout') data = await runFanoutScenario(opts);
      else if (sc === 'slow') data = await runSlowScenario(opts);
      else if (sc === 'reconnect') data = await runReconnectScenario(opts);
      else data = await runDblockScenario(opts);
      data.wallTimeSec = roundNum((nowMs() - t0) / 1000, 2);
      report.scenarios[sc] = data;
      if (!opts.jsonOnly) printResult(sc, data);
      if (server.exited) {
        report.serverExitedEarly = server.exitInfo;
        break;
      }
    }
    report.server = {
      exited: server.exited,
      exitInfo: server.exitInfo,
      dbBusyLogLines: server.dbBusyLines,
      lastErrorLines: server.errorLines.slice(-10)
    };
  } finally {
    if (server) await stopServer(server, opts.keepServer);
  }
  if (!opts.jsonOnly) {
    if (opts.keepServer) {
      console.log(`\n[保留服务] http://127.0.0.1:${server.port}（PID ${server.pid}，临时库 ${server.tempDb} 未删除）`);
    } else if (server) {
      console.log(`\n[清理完成] 已停止本地服务并删除临时库 ${path.relative(ROOT, server.tempDb)}*`);
    }
    console.log('\n[LOADTEST_JSON_BEGIN]');
    console.log(JSON.stringify(report));
    console.log('[LOADTEST_JSON_END]');
  } else {
    console.log(JSON.stringify(report));
  }
}

main().catch((err) => {
  console.error('[load-test-huolong] 失败:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
