const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/**
 * 攉龙 HTTP 路由与静态资源注册模块
 * 包含：页面访问保护、牌面静态资源、rules.md、玩家反馈、主题/牌面偏好、熟人房与快速匹配接口
 */
function registerHuolongRoutes(app, ctx) {
  const {
    GAME,
    auth,
    userStore,
    security,
    createStaticOptions,
    normalizeCardStyle,
    normalizeTheme,
    rooms,
    createRoomRecord,
    allocatePrivateRoomId,
    allocateDynamicPublicRoom
  } = ctx;

  const antiCheat = security && security.antiCheat;
  const verifyImageMagicBytes = (security && security.verifyImageMagicBytes) || (() => true);
  const createRoomLimiter = security && security.createSlidingWindowLimiter
    ? security.createSlidingWindowLimiter({ windowMs: 60 * 1000, maxHits: 8 })
    : null;
  const pwdFailLimiter = security && security.createSlidingWindowLimiter
    ? security.createSlidingWindowLimiter({ windowMs: 60 * 1000, maxHits: 15 })
    : null;

  // 页面访问保护：未登录禁止直接访问其它 html
  app.use((req, res, next) => {
    const p = (req.path || '').toLowerCase();
    if (!p.startsWith('/huolong') && !p.startsWith('/api/huolong')) return next();

    // 放行接口与静态资源
    if (
      p.startsWith('/api/huolong/') ||
      p.startsWith('/huolong/js/') ||
      p.startsWith('/css/') ||
      p.startsWith('/assets/') ||
      p.endsWith('.md') ||
      p.endsWith('.png') || p.endsWith('.jpg') || p.endsWith('.jpeg') || p.endsWith('.gif') || p.endsWith('.webp') ||
      p.endsWith('.ico') || p.endsWith('.svg') ||
      p.endsWith('.map')
    ) {
      return next();
    }

    // 访问任何 html：必须已登录
    if (p.startsWith('/huolong/') && p.endsWith('.html')) {
      const htmlBase = p.slice('/huolong/'.length);
      const sess = auth.getSession(req);

      if (htmlBase === 'room.html' || htmlBase === 'game.html') {
        const target = (htmlBase === 'room.html') ? 'room' : 'game';
        if (!auth.validateRoomAccess(req, sess, { htmlName: htmlBase, target, game: GAME })) {
          return res.redirect('/login.html');
        }
      }

      if (htmlBase === 'index.html') {
        if (!auth.validateRoomAccess(req, sess, { htmlName: htmlBase, target: 'home', game: GAME })) {
          return res.redirect('/login.html');
        }
      }

      return next();
    }

    return next();
  });

  // 静态资源
  const staticOpts = createStaticOptions('1h');
  const cardImageOpts = { maxAge: '30d', immutable: true, etag: true, lastModified: true };
  app.use('/huolong', express.static(path.join(__dirname, '../../public/huolong'), staticOpts));

  const APP_ROOT = path.join(__dirname, '../..');
  const DEPLOY_ROOT = path.join(__dirname, '../../..');
  function pickStaticDir(names) {
    const candidates = names.flatMap((name) => [
      path.join(DEPLOY_ROOT, name),
      path.join(APP_ROOT, name)
    ]);
    return candidates.find((p) => fs.existsSync(p)) || candidates[0];
  }

  /**
   * 牌面缩略图优先中间件：默认返回 thumb/ 下轻量缩略图（如 WebP/JPEG/PNG，112x164），带 ?orig=1 或缩略图缺失时回退原图
   */
  function serveThumbFirst(mountPrefix, staticRoot) {
    const resolvedRoot = path.resolve(staticRoot);
    return (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (req.query && String(req.query.orig || '') === '1') return next();

      let rawPath = req.path || '';
      if (!req.baseUrl && mountPrefix) {
        if (rawPath !== mountPrefix && !rawPath.startsWith(mountPrefix + '/')) return next();
        rawPath = rawPath.slice(mountPrefix.length);
      }

      let decoded;
      try {
        decoded = decodeURIComponent(rawPath);
      } catch (_) {
        return next();
      }
      if (!decoded || decoded.includes('\0') || decoded.includes('\\')) return next();
      if (decoded.split('/').some((seg) => seg === '..')) return next();

      const rel = path.posix.normalize('/' + decoded).replace(/^\/+/, '');
      if (!rel || rel.endsWith('/') || rel.includes('..')) return next();
      if (path.posix.basename(path.posix.dirname(rel)) === 'thumb') return next();

      const thumbPath = path.join(resolvedRoot, path.dirname(rel), 'thumb', path.basename(rel));
      if (!thumbPath.startsWith(resolvedRoot + path.sep)) return next();

      const contentTypeByExt = {
        '.webp': 'image/webp',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png'
      };

      fs.stat(thumbPath, (err, stat) => {
        if (err || !stat || !stat.isFile()) return next();
        const contentType = contentTypeByExt[path.extname(thumbPath).toLowerCase()];
        if (contentType) {
          res.setHeader('Content-Type', contentType);
        }
        res.sendFile(thumbPath, { maxAge: '30d', immutable: true }, (sendErr) => {
          if (sendErr && !res.headersSent) {
            if (contentType) res.removeHeader('Content-Type');
            next();
          }
        });
      });
    };
  }

  const doraStaticDir = pickStaticDir(['pokers/dora', 'dora']);
  if (!fs.existsSync(doraStaticDir)) console.warn('Dora 静态目录不存在', { path: doraStaticDir });
  app.use('/huolong/dora', serveThumbFirst('/huolong/dora', doraStaticDir));
  app.use('/huolong/dora', express.static(doraStaticDir, cardImageOpts));

  const dogsStaticDir = pickStaticDir(['pokers/dogs', 'dogs']);
  if (!fs.existsSync(dogsStaticDir)) console.warn('Dogs 静态目录不存在', { path: dogsStaticDir });
  app.use('/huolong/dogs', serveThumbFirst('/huolong/dogs', dogsStaticDir));
  app.use('/huolong/dogs', express.static(dogsStaticDir, cardImageOpts));

  const dora2StaticDir = pickStaticDir(['pokers/dora2', 'dora2']);
  if (!fs.existsSync(dora2StaticDir)) console.warn('Dora2 静态目录不存在', { path: dora2StaticDir });
  app.use('/huolong/dora2', serveThumbFirst('/huolong/dora2', dora2StaticDir));
  app.use('/huolong/dora2', express.static(dora2StaticDir, cardImageOpts));

  // rules.md：供大厅「游戏规则」读取
  app.get('/huolong/rules.md', (req, res) => {
    try {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    } catch (_) {}
    return res.sendFile(path.join(__dirname, 'rules.md'));
  });

  // Bug 反馈：登录后提交文字+图片（base64），写入 data/feedback_uploads 与 SQLite feedbacks 表
  const FEEDBACK_DIR = path.join(DEPLOY_ROOT, 'data', 'feedback_uploads');
  const FEEDBACK_RATE_WINDOW_MS = 60 * 60 * 1000;
  const FEEDBACK_RATE_MAX = 5;
  const feedbackRateMap = new Map();

  function ensureDir(dir) {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      console.error('创建目录失败', { dir, error: e.message });
    }
  }

  function checkFeedbackRateLimit(username) {
    const now = Date.now();
    const list = (feedbackRateMap.get(username) || []).filter(ts => now - ts < FEEDBACK_RATE_WINDOW_MS);
    if (list.length >= FEEDBACK_RATE_MAX) {
      feedbackRateMap.set(username, list);
      return false;
    }
    list.push(now);
    feedbackRateMap.set(username, list);
    return true;
  }

  app.post('/api/huolong/feedback', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess || !sess.username) {
      return res.status(401).json({ ok: false, message: '未登录' });
    }
    if (!checkFeedbackRateLimit(sess.username)) {
      return res.status(429).json({ ok: false, message: '提交反馈过于频繁，请 1 小时后再试' });
    }

    const { message, images } = req.body || {};
    const msgText = String(message || '').trim();
    if (!msgText) {
      return res.status(400).json({ ok: false, message: '反馈内容不能为空' });
    }
    if (msgText.length > 2000) {
      return res.status(400).json({ ok: false, message: '反馈内容过长（最多2000字）' });
    }

    let email = '';
    try {
      const { user } = userStore.findUserByName(sess.username);
      email = (user && user.email) ? String(user.email) : '';
    } catch (_) {}

    ensureDir(FEEDBACK_DIR);

    const savedImages = [];
    let rejectedImages = 0;
    const list = Array.isArray(images) ? images.slice(0, 3) : [];
    for (const it of list) {
      try {
        const dataUrl = String(it && it.dataUrl ? it.dataUrl : '');
        if (!dataUrl.startsWith('data:image/')) {
          if (dataUrl) rejectedImages++;
          continue;
        }
        const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
        if (!m) {
          rejectedImages++;
          continue;
        }
        const ext = (m[1] || 'png').toLowerCase().replace('jpg', 'jpeg');
        const b64 = m[2] || '';
        if (!b64 || b64.length > 1.5 * 1024 * 1024) {
          rejectedImages++;
          continue;
        }

        const buf = Buffer.from(b64, 'base64');
        const safeExt = ext === 'jpeg' ? 'jpg' : ext;
        if (!verifyImageMagicBytes(buf, safeExt)) {
          rejectedImages++;
          antiCheat?.recordViolation({
            username: sess.username,
            game: GAME,
            type: 'invalid_upload_magic',
            detail: `上传伪造 ${safeExt} 图片魔数头`
          });
          continue;
        }
        const fname = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${safeExt}`;
        const fpath = path.join(FEEDBACK_DIR, fname);
        fs.writeFileSync(fpath, buf);
        savedImages.push({ file: `data/feedback_uploads/${fname}`, bytes: buf.length });
      } catch (_) {}
    }

    const savedId = userStore.addFeedback({
      username: sess.username,
      email,
      message: msgText,
      images: savedImages,
      ua: String(req.headers['user-agent'] || '').slice(0, 300)
    });
    if (!savedId) {
      return res.status(500).json({ ok: false, message: '保存反馈失败' });
    }

    return res.json({ ok: true, message: '反馈已提交，感谢！', rejectedImages });
  });

  // 更新用户偏好（卡牌风格 / 主题背景）
  function registerUserPrefRoute(routePath, field, normalizeFn) {
    app.post(routePath, (req, res) => {
      const sess = auth.getSession(req);
      if (!sess || !sess.username) {
        return res.status(401).json({ ok: false, message: '未登录' });
      }
      const mode = normalizeFn(req.body && req.body.mode);
      try {
        const { user } = userStore.findUserByName(sess.username);
        if (!user) return res.status(404).json({ ok: false, message: '用户不存在' });
        const ok = userStore.updateUserFields(sess.username, { [field]: mode });
        if (!ok) return res.status(500).json({ ok: false, message: '保存失败' });
        return res.json({ ok: true, [field]: mode });
      } catch (_) {
        return res.status(500).json({ ok: false, message: '服务器错误' });
      }
    });
  }

  registerUserPrefRoute('/api/huolong/cardStyle', 'cardStyle', normalizeCardStyle);
  registerUserPrefRoute('/api/huolong/theme', 'theme', normalizeTheme);

  // 创建熟人密码房
  app.post('/api/huolong/rooms/create', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    if (createRoomLimiter && !createRoomLimiter.check(sess.username).ok) {
      return res.status(429).json({ ok: false, message: '创建房间过于频繁，请稍后再试' });
    }
    const password = String((req.body && req.body.password) || '').trim().slice(0, 16);
    const roomId = allocatePrivateRoomId();
    if (!roomId) return res.status(503).json({ ok: false, message: '房间已满，请稍后再试' });
    rooms[roomId] = createRoomRecord(roomId, { isPrivate: true, password, creator: sess.username });
    const token = auth.issueRoomAccessToken(sess, { roomId, target: 'room', game: GAME });
    return res.json({ ok: true, roomId, hasPassword: !!password, token });
  });

  // 按房号加入熟人房（校验密码）
  app.post('/api/huolong/rooms/join', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const roomId = parseInt(req.body && req.body.roomId, 10);
    const password = String((req.body && req.body.password) || '').trim();
    const room = rooms[roomId];
    if (!room) return res.status(404).json({ ok: false, message: '房间不存在或已解散' });
    const alreadyIn = room.players.some(p => p && !p.isBot && p.name === sess.username);
    if (!alreadyIn) {
      if (room.password && room.password !== password) {
        if (pwdFailLimiter && !pwdFailLimiter.check(`${sess.username}:${roomId}`).ok) {
          antiCheat?.recordViolation({
            username: sess.username,
            game: GAME,
            type: 'room_pwd_bruteforce',
            detail: `频繁尝试私人房 #${roomId} 密码`
          });
          return res.status(429).json({ ok: false, message: '密码尝试次数过多，请稍后再试' });
        }
        return res.status(403).json({ ok: false, message: '房间密码错误' });
      }
      if (room.status === 'playing' || room.players.length >= 4) {
        return res.status(409).json({ ok: false, message: '房间已满或正在对局中' });
      }
    }
    const target = (alreadyIn && room.status === 'playing') ? 'game' : 'room';
    const token = auth.issueRoomAccessToken(sess, { roomId, target, game: GAME });
    return res.json({ ok: true, roomId, target, token });
  });

  // 一键快速匹配公开桌（优先人数最多且未满的等待房间）
  app.post('/api/huolong/rooms/quickMatch', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const pubRooms = Object.values(rooms).filter(r => !r.isPrivate);
    const existing = Object.values(rooms).find(r => r.players.some(p => p && !p.isBot && p.name === sess.username));
    if (existing) {
      const target = existing.status === 'playing' ? 'game' : 'room';
      const token = auth.issueRoomAccessToken(sess, { roomId: existing.id, target, game: GAME });
      return res.json({ ok: true, roomId: existing.id, target, token });
    }
    const available = pubRooms
      .filter(r => r.status === 'waiting' && r.players.length < 4)
      .sort((a, b) => b.players.length - a.players.length || a.id - b.id);
    const chosen = available[0] || allocateDynamicPublicRoom();
    if (!chosen) {
      return res.status(409).json({ ok: false, message: '当前公开房间已满，可创建熟人房或稍后再试' });
    }
    const token = auth.issueRoomAccessToken(sess, { roomId: chosen.id, target: 'room', game: GAME });
    return res.json({ ok: true, roomId: chosen.id, target: 'room', token });
  });
}

module.exports = { registerHuolongRoutes };
