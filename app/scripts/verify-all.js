/**
 * 全项目自动化回归测试套件
 * 覆盖：认证/账户、页面鉴权、静态资源、大厅接口、引擎配置接口、四款游戏 WebSocket 联机对局流程
 * 用法：node app/scripts/verify-all.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..', '..');
const PORT = Number(process.env.VERIFY_PORT) || 3199;
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
let passed = 0;

function ok(name) {
  passed++;
  console.log(`  [PASS] ${name}`);
}

function fail(name, detail) {
  failures++;
  console.error(`  [FAIL] ${name}: ${detail}`);
}

function assert(cond, name, detail = '') {
  if (cond) ok(name);
  else fail(name, detail || 'assertion failed');
}

function request(method, reqPath, { body, headers, binary } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE);
    const opts = {
      method,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      headers: { ...(headers || {}) }
    };
    let rawBody = null;
    if (body !== undefined) {
      rawBody = JSON.stringify(body);
      opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(rawBody);
    }
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (binary) {
          return resolve({ status: res.statusCode, headers: res.headers, buffer: buf });
        }
        const text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, json, raw: text });
      });
    });
    req.on('error', reject);
    if (rawBody !== null) req.write(rawBody);
    req.end();
  });
}

function waitForHealth(timeoutMs = 10000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = async () => {
      try {
        const r = await request('GET', '/health');
        if (r.status === 200 && r.json && r.json.ok) return resolve(r.json);
      } catch (_) {}
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('Server health check timed out'));
      }
      setTimeout(poll, 150);
    };
    poll();
  });
}

function connectWs(wsPath, token) {
  return new Promise((resolve, reject) => {
    const sep = wsPath.includes('?') ? '&' : '?';
    const url = token
      ? `ws://127.0.0.1:${PORT}${wsPath}${sep}token=${encodeURIComponent(token)}`
      : `ws://127.0.0.1:${PORT}${wsPath}`;
    const ws = new WebSocket(url, { perMessageDeflate: false });
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].pred(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      queue.push(msg);
    });

    ws.waitFor = (pred, timeoutMs = 4000, label = 'ws message') => {
      for (let i = 0; i < queue.length; i++) {
        if (pred(queue[i])) return Promise.resolve(queue.splice(i, 1)[0]);
      }
      return new Promise((res, rej) => {
        const entry = {
          pred,
          resolve: res,
          timer: setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx >= 0) waiters.splice(idx, 1);
            rej(new Error(`Timeout waiting for ${label}`));
          }, timeoutMs)
        };
        waiters.push(entry);
      });
    };

    ws.sendJson = (obj) => ws.send(JSON.stringify(obj));

    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

async function registerAndLogin(username, email, password) {
  const reg = await request('POST', '/api/register', { body: { username, email, password } });
  if (reg.status !== 200 || !reg.json?.ok) {
    throw new Error(`register ${username} failed: ${reg.status} ${reg.raw}`);
  }
  const login = await request('POST', '/api/login', { body: { username, password } });
  if (login.status !== 200 || !login.json?.ok || !login.json?.token) {
    throw new Error(`login ${username} failed: ${login.status} ${login.raw}`);
  }
  return {
    username,
    token: login.json.token,
    user: login.json.user,
    headers: { Authorization: `Bearer ${login.json.token}` }
  };
}

async function runTests(tempDb) {
  const suffix = Date.now().toString(36);
  const u1Name = `_vt_u1_${suffix}`;
  const u2Name = `_vt_u2_${suffix}`;
  const u3Name = `_vt_u3_${suffix}`;
  const u4Name = `_vt_u4_${suffix}`;

  console.log('\n=== 1. 健康检查与基础路由 ===');
  const health = await request('GET', '/health');
  assert(
    health.status === 200 && health.json?.ok === true &&
    typeof health.json?.onlineWs === 'number' && health.json?.memoryMB?.rss > 0,
    'GET /health 返回 ok 及在线连接/内存监控指标'
  );
  assert(
    health.headers['x-content-type-options'] === 'nosniff' &&
    health.headers['x-frame-options'] === 'SAMEORIGIN' &&
    !health.headers['x-powered-by'],
    '基础安全响应头生效且已隐藏 X-Powered-By 指纹'
  );

  const boardCssRes = await request('GET', '/css/board-common.css');
  assert(boardCssRes.status === 200 && boardCssRes.raw.includes('.rooms-grid'), '公共棋类样式 /css/board-common.css 加载正常');
  assert(
    health.json?.games?.huolong?.roomCount === 10 &&
    health.json?.games?.gomoku?.roomCount === 10 &&
    health.json?.games?.xiangqi?.roomCount === 10 &&
    health.json?.games?.go?.roomCount === 10,
    '四个游戏各初始化 10 个房间'
  );

  const rootRedir = await request('GET', '/');
  assert(rootRedir.status === 302 && rootRedir.headers.location === '/login.html', '根路径重定向到 /login.html');

  const loginPage = await request('GET', '/login.html');
  assert(
    loginPage.status === 200 && loginPage.raw.includes('loginForm') &&
    loginPage.raw.includes('openRecordsModal') && loginPage.raw.includes('openLeaderboardModal'),
    'GET /login.html 正常且包含战绩与积分榜入口'
  );

  const [siteUtilsRes, siteUtilsExtraRes] = await Promise.all([
    request('GET', '/js/site-utils.js'),
    request('GET', '/js/site-utils-extra.js')
  ]);
  const siteUtilsCombined = `${siteUtilsRes.raw}\n${siteUtilsExtraRes.raw}`;
  assert(
    siteUtilsRes.status === 200 && siteUtilsExtraRes.status === 200 &&
    !siteUtilsCombined.includes('&st=${encodeURIComponent') &&
    siteUtilsExtraRes.raw.includes('openRecordsModal'),
    '/js/site-utils.js 与 /js/site-utils-extra.js 已移除 URL 传递登录 token 并包含公共战绩弹窗'
  );

  const soundFxRes = await request('GET', '/js/sound-fx.js');
  assert(
    soundFxRes.status === 200 && soundFxRes.raw.includes('SoundFX') && soundFxRes.raw.includes('huolong_sound_enabled'),
    '全站零依赖音效模块 /js/sound-fx.js 加载正常'
  );
  assert(
    soundFxRes.status === 200 && soundFxRes.raw.includes('playKouDi') && soundFxRes.raw.includes('playBlowout'),
    '/js/sound-fx.js 包含阶段 39 新增音效 playKouDi 与 playBlowout'
  );

  const hlFxRes = await request('GET', '/huolong/js/effects.js');
  assert(
    hlFxRes.status === 200 && hlFxRes.raw.includes('HuolongFX'),
    '攉龙特效模块 /huolong/js/effects.js 加载正常且包含 HuolongFX'
  );

  const siteCfg = await request('GET', '/api/site-config');
  assert(siteCfg.status === 200 && siteCfg.json?.ok === true && typeof siteCfg.json?.cdnBaseUrl === 'string', 'GET /api/site-config 正常返回 CDN 与游戏配置');

  console.log('\n=== 2. 账户注册、登录与鉴权 ===');
  const u1 = await registerAndLogin(u1Name, `${u1Name}@example.com`, 'pass1234');
  const u2 = await registerAndLogin(u2Name, `${u2Name}@example.com`, 'pass1234');
  const u3 = await registerAndLogin(u3Name, `${u3Name}@example.com`, 'pass1234');
  const u4 = await registerAndLogin(u4Name, `${u4Name}@example.com`, 'pass1234');
  ok('注册并登录 4 个测试账号');

  const xssReg = await request('POST', '/api/register', {
    body: { username: '<img src=x onerror=1>', email: `xss_${suffix}@example.com`, password: 'pass1234' }
  });
  assert(xssReg.status === 400, '非法字符/XSS 用户名注册被拒绝 (400)');

  const dupReg = await request('POST', '/api/register', {
    body: { username: u1Name, email: `dup_${u1Name}@example.com`, password: 'pass1234' }
  });
  assert(dupReg.status === 409, '重复用户名注册返回 409');

  const sessRes = await request('GET', '/api/session', { headers: u1.headers });
  assert(sessRes.status === 200 && sessRes.json?.user?.username === u1Name, 'GET /api/session 返回当前用户');

  const profSelf = await request('GET', `/api/profile?username=${encodeURIComponent(u1Name)}`, { headers: u1.headers });
  assert(profSelf.status === 200 && profSelf.json?.ok === true, 'GET /api/profile 查询本人返回 200');

  const profOther = await request('GET', `/api/profile?username=${encodeURIComponent(u2Name)}`, { headers: u1.headers });
  assert(profOther.status === 403, 'GET /api/profile 查询他人返回 403');

  const forgot = await request('POST', '/api/forgotPasswordLookup', { body: { username: u1Name } });
  assert(forgot.status === 200 && forgot.json?.ok && forgot.json?.maskedEmail?.includes('@'), 'POST /api/forgotPasswordLookup 返回脱敏邮箱');

  const updByPwd = await request('POST', '/api/updateUserByPassword', {
    body: { username: u4Name, oldPassword: 'pass1234', email: `new_${u4Name}@example.com`, password: 'newpass1234' }
  });
  assert(updByPwd.status === 200 && updByPwd.json?.ok, 'POST /api/updateUserByPassword 修改资料成功');

  const reLogin4 = await request('POST', '/api/login', { body: { username: u4Name, password: 'newpass1234' } });
  assert(reLogin4.status === 200 && reLogin4.json?.ok, '修改密码后可用新密码登录');

  console.log('\n=== 3. 页面访问令牌与静态资源 ===');
  for (const game of ['huolong', 'gomoku', 'xiangqi', 'go']) {
    const noTok = await request('GET', `/${game}/index.html`);
    assert(noTok.status === 302 && noTok.headers.location === '/login.html', `未带令牌访问 /${game}/index.html 重定向`);

    const raHome = await request('POST', '/api/roomAccess', {
      headers: u1.headers,
      body: { game, target: 'home' }
    });
    assert(raHome.status === 200 && raHome.json?.token, `POST /api/roomAccess (${game} home)`);

    const idxRes = await request('GET', `/${game}/index.html?t=${encodeURIComponent(raHome.json.token)}`, { headers: u1.headers });
    assert(
      idxRes.status === 200 && idxRes.raw.includes('<html') && idxRes.raw.includes('openRecordsModal') && idxRes.raw.includes('openAdminModal'),
      `带令牌访问 /${game}/index.html 返回 200 且包含战绩/积分榜与管理后台入口`
    );
    if (game === 'huolong') {
      assert(idxRes.raw.includes('/js/lobby-bridge.js'), '/huolong/index.html 注入 lobby-bridge.js');
      assert(!idxRes.raw.includes('id="themeOverlay"') && idxRes.raw.includes('toggleHuolongRoomFilter'),
        '/huolong/index.html 已清理旧 themeOverlay 死代码且包含房态筛选');
      const rulesRes = await request('GET', '/huolong/rules.md');
      assert(rulesRes.status === 200 && (rulesRes.raw.includes('162') || rulesRes.raw.includes('分牌')), 'GET /huolong/rules.md 正常返回规则文档');
    } else {
      assert(idxRes.raw.includes('adminEnginePanel'), `/${game}/index.html 包含大厅管理员引擎配置面板`);
      assert(idxRes.raw.includes('quickMatchBoardRoom') && idxRes.raw.includes('setBoardRoomFilter'),
        `/${game}/index.html 包含快速开始与房态筛选工具栏`);
      assert(idxRes.raw.includes('openBoardRulesModal'), `/${game}/index.html 包含游戏规则弹窗按钮`);
      const boardRulesRes = await request('GET', `/${game}/rules.md`);
      assert(boardRulesRes.status === 200 && boardRulesRes.raw.includes('基本规则'),
        `GET /${game}/rules.md 正常返回 200 规则文档`);
    }

    const raRoom = await request('POST', '/api/roomAccess', {
      headers: u1.headers,
      body: { game, target: 'room', roomId: 1 }
    });
    const roomRes = await request('GET', `/${game}/room.html?roomId=1&t=${encodeURIComponent(raRoom.json.token)}`, { headers: u1.headers });
    assert(roomRes.status === 200, `带令牌访问 /${game}/room.html 返回 200`);

    const lobbyUnauth = await request('GET', `/api/lobby/${game}/rooms`);
    assert(lobbyUnauth.status === 401, `未登录访问 /api/lobby/${game}/rooms 返回 401`);

    const lobbyAuth = await request('GET', `/api/lobby/${game}/rooms`, { headers: u1.headers });
    assert(lobbyAuth.status === 200 && Array.isArray(lobbyAuth.json?.rooms) && lobbyAuth.json.rooms.length === 10, `已登录访问 /api/lobby/${game}/rooms 返回 10 间`);
  }

  const isWebpBuf = (buf) => (
    buf.length > 100 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  );
  const thumbSizes = {};
  for (const imgPath of [
    '/huolong/dora/184x272/Spade_A.webp',
    '/huolong/dogs/Spade_A.webp',
    '/huolong/dogs/Card_Back.webp',
    '/huolong/dora2/Spade_A.webp',
    '/huolong/dora2/Back.webp'
  ]) {
    const img = await request('GET', imgPath, { binary: true });
    const isWebp = isWebpBuf(img.buffer);
    const ct = String(img.headers['content-type'] || '').toLowerCase();
    const cc = String(img.headers['cache-control'] || '');
    const hasCache = cc.includes('max-age=') && cc.includes('immutable');
    thumbSizes[imgPath] = img.buffer.length;
    assert(img.status === 200 && isWebp && ct.includes('image/webp') && hasCache && img.buffer.length <= 15 * 1024,
      `牌面缩略图有效且 ≤15KB 带 image/webp 与 immutable 缓存: ${imgPath} (${(img.buffer.length / 1024).toFixed(1)}KB, ct=${ct})`);
  }

  const origCardPath = '/huolong/dora/184x272/Spade_A.webp';
  const origImg = await request('GET', `${origCardPath}?orig=1`, { binary: true });
  const origIsWebp = isWebpBuf(origImg.buffer);
  const origCt = String(origImg.headers['content-type'] || '').toLowerCase();
  assert(
    origImg.status === 200 && origIsWebp && origCt.includes('image/webp') && origImg.buffer.length > thumbSizes[origCardPath],
    `牌面 ?orig=1 仍可返回 WebP 原图且体积大于缩略图 (${(origImg.buffer.length / 1024).toFixed(1)}KB > ${(thumbSizes[origCardPath] / 1024).toFixed(1)}KB, ct=${origCt})`
  );

  const gzipRes = await request('GET', '/js/site-utils-extra.js', { headers: { 'Accept-Encoding': 'gzip' }, binary: true });
  const isGzipHeader = String(gzipRes.headers['content-encoding'] || '').toLowerCase().includes('gzip');
  let gzipBodyOk = false;
  if (isGzipHeader && gzipRes.buffer.length > 0) {
    try {
      gzipBodyOk = zlib.gunzipSync(gzipRes.buffer).toString('utf8').includes('openRecordsModal');
    } catch (_) {
      gzipBodyOk = false;
    }
  }
  assert(
    gzipRes.status === 200 && isGzipHeader && gzipBodyOk,
    'GET /js/site-utils-extra.js 携带 Accept-Encoding: gzip 返回 Content-Encoding: gzip 且可正确解压'
  );

  const hlUtilsRes = await request('GET', '/huolong/js/utils.js');
  assert(
    hlUtilsRes.status === 200 && hlUtilsRes.raw.includes('preloadCardStyleAssets') && hlUtilsRes.raw.includes('card-img-corner'),
    '/huolong/js/utils.js 包含 preloadCardStyleAssets 与 card-img-corner'
  );

  const [siteUtilsTxtRes, siteUtilsExtraTxtRes, hlGameJsRes, hlGameRenderJsRes] = await Promise.all([
    request('GET', '/js/site-utils.js'),
    request('GET', '/js/site-utils-extra.js'),
    request('GET', '/huolong/js/game.js'),
    request('GET', '/huolong/js/game-render.js')
  ]);
  const siteUtilsAllTxt = `${siteUtilsTxtRes.raw}\n${siteUtilsExtraTxtRes.raw}`;
  const hlGameAllTxt = `${hlGameJsRes.raw}\n${hlGameRenderJsRes.raw}`;
  assert(
    siteUtilsTxtRes.status === 200 &&
    siteUtilsExtraTxtRes.status === 200 &&
    siteUtilsAllTxt.includes('quickMatchBoardRoom') &&
    siteUtilsAllTxt.includes('setBoardRoomFilter') &&
    siteUtilsAllTxt.includes('openBoardRulesModal') &&
    siteUtilsAllTxt.includes('adminTabSecurity') &&
    siteUtilsAllTxt.includes('renderAdminSecurity') &&
    siteUtilsAllTxt.includes('data-rec-game'),
    '/js/site-utils.js 与 /js/site-utils-extra.js 包含战绩筛选、棋类规则弹窗、安全审计面板与大厅快速开始/筛选逻辑'
  );
  assert(
    hlGameJsRes.status === 200 && hlGameJsRes.raw.includes("addEventListener('keydown'"),
    '/huolong/js/game.js 包含桌面键盘快捷键支持'
  );
  assert(
    hlGameJsRes.status === 200 &&
    hlGameRenderJsRes.status === 200 &&
    hlGameAllTxt.includes('hl_hand_sort_mode') &&
    hlGameAllTxt.includes('initSortModeControls') &&
    hlGameAllTxt.includes('card-fly-in-') &&
    hlGameAllTxt.includes('triggerTrickGatherAnimation') &&
    hlGameAllTxt.includes('playTrickScoreFloat') &&
    hlGameAllTxt.includes('openGameSettingsPanel') &&
    hlGameAllTxt.includes('hl_anim_speed'),
    '/huolong/js/game.js 与 game-render.js 包含 UX-1 理牌、UX-2 动画与 UX-5 局内设置面板'
  );

  console.log('\n=== 4. 偏好设置与引擎接口 ===');
  const setTheme = await request('POST', '/api/huolong/theme', { headers: u1.headers, body: { mode: 'eye' } });
  const setStyle = await request('POST', '/api/huolong/cardStyle', { headers: u1.headers, body: { mode: 'dora2' } });
  assert(setTheme.status === 200 && setTheme.json?.ok, 'POST /api/huolong/theme 成功');
  assert(setStyle.status === 200 && setStyle.json?.ok, 'POST /api/huolong/cardStyle 成功');

  const profCheck = await request('GET', '/api/profile', { headers: u1.headers });
  assert(profCheck.json?.user?.theme === 'eye' && profCheck.json?.user?.cardStyle === 'dora2', '用户主题和牌面偏好持久化生效');

  const rcAuth = await request('POST', '/api/reconnectState', { headers: u1.headers, body: { username: u1Name } });
  assert(rcAuth.status === 200 && rcAuth.json?.ok === true && rcAuth.json?.canReconnect === false, 'POST /api/reconnectState 返回正常');

  const rcUnauth = await request('POST', '/api/reconnectState', { body: { username: u1Name } });
  assert(rcUnauth.status === 401, '未登录访问 /api/reconnectState 返回 401');

  const rcOther = await request('POST', '/api/reconnectState', { headers: u1.headers, body: { username: u2Name } });
  assert(rcOther.status === 403, '查询他人 /api/reconnectState 返回 403');

  const updNoOld = await request('POST', '/api/updateUser', { headers: u1.headers, body: { password: 'hacked123' } });
  assert(updNoOld.status === 400, '/api/updateUser 不传原密码修改密码被拒绝 (400)');

  const kgUnauth = await request('POST', '/api/go/katago/config', { body: { maxVisits: 100, timeoutSec: 5, threads: 2 } });
  const rpUnauth = await request('POST', '/api/gomoku/rapfi/config', { body: { timeoutSec: 5 } });
  const pfUnauth = await request('POST', '/api/xiangqi/pikafish/config', { body: { depth: 10 } });
  assert(kgUnauth.status === 401 && rpUnauth.status === 401 && pfUnauth.status === 401, '未登录访问三大引擎配置接口均返回 401');

  // 普通用户（非管理员）不可查看或调整三大引擎配置
  const kgNonAdminGet = await request('GET', '/api/go/katago/config', { headers: u1.headers });
  const kgNonAdminPost = await request('POST', '/api/go/katago/config', { headers: u1.headers, body: { maxVisits: 100, timeoutSec: 5, threads: 2 } });
  const rpNonAdminPost = await request('POST', '/api/gomoku/rapfi/config', { headers: u1.headers, body: { timeoutSec: 5 } });
  const pfNonAdminPost = await request('POST', '/api/xiangqi/pikafish/config', { headers: u1.headers, body: { depth: 10 } });
  assert(
    kgNonAdminGet.status === 403 && kgNonAdminPost.status === 403 &&
    rpNonAdminPost.status === 403 && pfNonAdminPost.status === 403,
    '普通用户查看/修改三大引擎配置均返回 403 拦截'
  );

  // 通过 admin-user.js 在线将 u4 设为管理员，验证管理员仅保留 VIP 管理权限，其余管理接口与操作均返回 403
  execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-role', u4Name, 'admin'], {
    cwd: ROOT,
    env: { ...process.env, DB_FILE: tempDb },
    stdio: 'ignore'
  });
  const profAdmin = await request('GET', '/api/profile', { headers: u4.headers });
  assert(profAdmin.json?.user?.role === 'admin' && profAdmin.json?.user?.isAdmin === true && profAdmin.json?.user?.isSuperAdmin === false, 'CLI 设置管理员角色后在线服务即时生效');

  const [adminKgModels, adminKgCfg, adminKgStatus, adminRpCfg, adminPfCfg, adminFbDeny, adminStatsDeny, adminSecDeny, adminAnnDeny] = await Promise.all([
    request('GET', '/api/go/katago/models', { headers: u4.headers }),
    request('GET', '/api/go/katago/config', { headers: u4.headers }),
    request('GET', '/api/go/katago/status', { headers: u4.headers }),
    request('GET', '/api/gomoku/rapfi/config', { headers: u4.headers }),
    request('GET', '/api/xiangqi/pikafish/config', { headers: u4.headers }),
    request('GET', '/api/admin/feedbacks?limit=10', { headers: u4.headers }),
    request('GET', '/api/admin/stats', { headers: u4.headers }),
    request('GET', '/api/admin/security', { headers: u4.headers }),
    request('POST', '/api/admin/announcement', { headers: u4.headers, body: { enabled: true, text: '越权公告' } })
  ]);
  assert(
    adminKgModels.status === 403 && adminKgCfg.status === 403 && adminKgStatus.status === 403 &&
    adminRpCfg.status === 403 && adminPfCfg.status === 403 &&
    adminFbDeny.status === 403 && adminStatsDeny.status === 403 &&
    adminSecDeny.status === 403 && adminAnnDeny.status === 403,
    '普通管理员访问引擎配置、玩家反馈、运营概览、安全审计与全站公告均返回 403'
  );

  // 反馈入库与普通用户访问后台 API 权限验证
  const nonAdminUsers = await request('GET', '/api/admin/users', { headers: u1.headers });
  const nonAdminEdit = await request('POST', '/api/admin/user', { headers: u1.headers, body: { username: u2Name, vip: true } });
  const nonAdminFb = await request('GET', '/api/admin/feedbacks', { headers: u1.headers });
  assert(
    nonAdminUsers.status === 403 && nonAdminEdit.status === 403 && nonAdminFb.status === 403,
    '非管理员访问后台管理接口均返回 403'
  );

  const fbOk = await request('POST', '/api/huolong/feedback', { headers: u4.headers, body: { message: '自动化测试反馈入库' } });
  assert(fbOk.status === 200 && fbOk.json?.ok === true, '玩家反馈成功写入 SQLite feedbacks 表');

  const adminUsers = await request('GET', `/api/admin/users?q=${encodeURIComponent(u2Name)}`, { headers: u4.headers });
  const adminU2Row = adminUsers.json?.users?.find(u => u.username === u2Name);
  assert(
    adminUsers.status === 200 && adminU2Row &&
    String(adminU2Row.email || '').includes('***'),
    '普通管理员搜索用户列表返回 200 且他人邮箱已脱敏保护隐私'
  );

  // 验证三级角色（superadmin > admin > user）规则：
  // 1) 普通管理员 u4：仅可开关 VIP，禁止改积分、禁止设置/降级管理员、禁止设 superadmin、禁止封禁普通用户
  const selfDemote = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u4Name, role: 'user' } });
  const adminEditScoreDenied = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u2Name, score: 88 } });
  const adminSetVipOnly = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u2Name, vip: true } });
  const adminPromoteUserDenied = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u2Name, role: 'admin' } });
  const adminPromoteSuper = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u3Name, role: 'superadmin' } });
  const adminBanUserDenied = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u2Name, banned: true } });
  assert(
    selfDemote.status === 403 &&
    adminEditScoreDenied.status === 403 &&
    adminSetVipOnly.status === 200 && adminSetVipOnly.json?.user?.vip === true && adminSetVipOnly.json?.user?.role === 'user' &&
    adminPromoteUserDenied.status === 403 &&
    adminPromoteSuper.status === 403 &&
    adminBanUserDenied.status === 403,
    '普通管理员仅可开关 VIP，禁止修改积分、调整角色或封禁账号'
  );

  // 2) 通过 CLI 将 u4 升为 superadmin，验证超管拥有所有权限（含三大引擎配置、反馈查看、改分与任免所有角色），且普通管理员无权操作超管
  execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-role', u4Name, 'superadmin'], {
    cwd: ROOT,
    env: { ...process.env, DB_FILE: tempDb },
    stdio: 'ignore'
  });
  const kgTraversal = await request('POST', '/api/go/katago/model', { headers: u4.headers, body: { modelName: '../../users.json' } });
  assert(kgTraversal.status === 200 && kgTraversal.json?.ok === false, '超级管理员切换 KataGo 模型仍拒绝非法路径名');

  const [kgModels, kgCfg, kgStatus, rpCfg, pfCfg, superFb, adminUsersMeta] = await Promise.all([
    request('GET', '/api/go/katago/models', { headers: u4.headers }),
    request('GET', '/api/go/katago/config', { headers: u4.headers }),
    request('GET', '/api/go/katago/status', { headers: u4.headers }),
    request('GET', '/api/gomoku/rapfi/config', { headers: u4.headers }),
    request('GET', '/api/xiangqi/pikafish/config', { headers: u4.headers }),
    request('GET', '/api/admin/feedbacks?limit=10', { headers: u4.headers }),
    request('GET', '/api/admin/users', { headers: u4.headers })
  ]);
  assert(kgModels.status === 200 && kgModels.json?.ok === true, '超级管理员 GET /api/go/katago/models 正常');
  assert(kgCfg.status === 200 && kgCfg.json?.config?.maxVisits > 0, '超级管理员 GET /api/go/katago/config 正常');
  assert(kgStatus.status === 200 && kgStatus.json?.ok === true, '超级管理员 GET /api/go/katago/status 正常');
  assert(rpCfg.status === 200 && rpCfg.json?.config?.timeoutSec > 0, '超级管理员 GET /api/gomoku/rapfi/config 正常');
  assert(pfCfg.status === 200 && pfCfg.json?.config?.depth > 0, '超级管理员 GET /api/xiangqi/pikafish/config 正常');
  assert(superFb.status === 200 && superFb.json?.feedbacks?.some(f => f.message === '自动化测试反馈入库'), '超级管理员 GET /api/admin/feedbacks 可读取玩家反馈');
  const superU2Row = adminUsersMeta.json?.users?.find(u => u.username === u2Name);
  assert(superU2Row && !String(superU2Row.email || '').includes('***'), '超级管理员 GET /api/admin/users 可查看完整邮箱');

  const superPromoteAdmin = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u2Name, role: 'admin' } });
  const adminTouchSuper = await request('POST', '/api/admin/user', { headers: u2.headers, body: { username: u4Name, vip: true } });
  const adminDemoteSuper = await request('POST', '/api/admin/user', { headers: u2.headers, body: { username: u4Name, role: 'user' } });
  const superEditScore = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u2Name, score: 88 } });
  const superPromoteSuper = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u3Name, role: 'superadmin' } });
  const superDemoteSuper = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u3Name, role: 'user' } });
  const superDemoteAdmin = await request('POST', '/api/admin/user', { headers: u4.headers, body: { username: u2Name, role: 'user', vip: false, score: 0 } });
  assert(
    adminUsersMeta.json?.actorRole === 'superadmin' &&
    superPromoteAdmin.status === 200 && superPromoteAdmin.json?.user?.role === 'admin' &&
    adminTouchSuper.status === 403 &&
    adminDemoteSuper.status === 403 &&
    superEditScore.status === 200 && superEditScore.json?.user?.score === 88 &&
    superPromoteSuper.status === 200 && superPromoteSuper.json?.user?.role === 'superadmin' &&
    superDemoteSuper.status === 200 && superDemoteSuper.json?.user?.role === 'user' &&
    superDemoteAdmin.status === 200 && superDemoteAdmin.json?.user?.role === 'user' && superDemoteAdmin.json?.user?.vip === false && superDemoteAdmin.json?.user?.score === 0,
    '超级管理员拥有全部权限（含改分与任免所有角色），且普通管理员无权操作超级管理员'
  );

  // 反馈接口按用户限流验证（前 1 次已消耗，再发 5 次，第 6 次触发 429）
  let fbSixthStatus = 0;
  for (let i = 0; i < 5; i++) {
    const r = await request('POST', '/api/huolong/feedback', { headers: u4.headers, body: { message: '' } });
    if (i === 4) fbSixthStatus = r.status;
  }
  assert(fbSixthStatus === 429, '反馈接口高频请求触发单用户限流 (429)');

  console.log('\n=== 5. WebSocket 未鉴权拦截 ===');
  const unauthWs = await connectWs('/ws/huolong', null);
  unauthWs.sendJson({ type: 'identify', playerId: 'bad_id', name: u1Name });
  const errMsg = await unauthWs.waitFor((m) => m.type === 'error', 3000, 'unauth error');
  assert(errMsg.type === 'error', 'WS 未携带令牌 identify 被拒绝');
  unauthWs.close();

  console.log('\n=== 6. 五子棋 WS 完整对局回归 ===');
  {
    const w1 = await connectWs('/ws/gomoku', u1.token);
    const w2 = await connectWs('/ws/gomoku', u2.token);
    w1.sendJson({ type: 'identify', playerId: 'gk_1', name: u1Name });
    w2.sendJson({ type: 'identify', playerId: 'gk_2', name: u2Name });
    await w1.waitFor((m) => m.type === 'identified', 3000, 'gk w1 identified');
    await w2.waitFor((m) => m.type === 'identified', 3000, 'gk w2 identified');

    w1.sendJson({ type: 'joinRoom', roomId: 1 });
    await w1.waitFor((m) => m.type === 'joinedRoom', 3000, 'gk w1 joinedRoom');
    w2.sendJson({ type: 'joinRoom', roomId: 1 });
    await w2.waitFor((m) => m.type === 'joinedRoom', 3000, 'gk w2 joinedRoom');

    w1.sendJson({ type: 'ready' });
    w2.sendJson({ type: 'ready' });
    const started = await w1.waitFor((m) => m.type === 'gameStarted', 3000, 'gk gameStarted');
    assert(started.type === 'gameStarted', '五子棋双方准备后触发 gameStarted');

    w1.sendJson({ type: 'setPage', page: 'game' });
    w2.sendJson({ type: 'setPage', page: 'game' });
    // 黑方（先手）落子天元 (7,7)
    const turnIdx = started.gameState?.currentTurnIndex ?? 0;
    const firstWs = turnIdx === 0 ? w1 : w2;
    const secondWs = turnIdx === 0 ? w2 : w1;
    firstWs.sendJson({ type: 'placeStone', row: 7, col: 7 });
    const moved = await secondWs.waitFor((m) => m.type === 'stonePlaced' && m.row === 7 && m.col === 7, 3000, 'gk move synced');
    assert(moved.gameState?.board?.[7]?.[7] === 1, '五子棋落子状态同步正确');

    // 非 VIP 普通用户请求五子棋 AI 提示应被拦截
    secondWs.sendJson({ type: 'requestAiHint' });
    const hint = await secondWs.waitFor((m) => m.type === 'aiHint' || m.type === 'error', 4000, 'gk aiHint/error');
    assert(hint.type === 'error' && String(hint.message || '').includes('VIP'), '非 VIP 用户请求五子棋 AI 提示被拦截');

    // 五子棋认输验证
    const gkEndP = firstWs.waitFor((m) => m.type === 'gameEnd', 3000, 'gk resign gameEnd');
    secondWs.sendJson({ type: 'resign' });
    const gkEnd = await gkEndP;
    assert(
      gkEnd.reason === 'resign' && (gkEnd.winner === u1Name || gkEnd.winner === u2Name),
      '五子棋认输正确返回胜者用户名并结束对局'
    );

    w1.sendJson({ type: 'leaveRoom' });
    w2.sendJson({ type: 'leaveRoom' });
    w1.close();
    w2.close();
  }

  console.log('\n=== 7. 中国象棋 WS 完整对局回归 ===');
  {
    const w1 = await connectWs('/ws/xiangqi', u1.token);
    const w2 = await connectWs('/ws/xiangqi', u2.token);
    w1.sendJson({ type: 'identify', playerId: 'xq_1', name: u1Name });
    w2.sendJson({ type: 'identify', playerId: 'xq_2', name: u2Name });
    await w1.waitFor((m) => m.type === 'identified', 3000, 'xq w1 identified');
    await w2.waitFor((m) => m.type === 'identified', 3000, 'xq w2 identified');

    w1.sendJson({ type: 'joinRoom', roomId: 2 });
    await w1.waitFor((m) => m.type === 'joinedRoom', 3000, 'xq w1 joinedRoom');
    w2.sendJson({ type: 'joinRoom', roomId: 2 });
    await w2.waitFor((m) => m.type === 'joinedRoom', 3000, 'xq w2 joinedRoom');

    w1.sendJson({ type: 'ready' });
    w2.sendJson({ type: 'ready' });
    const started = await w1.waitFor((m) => m.type === 'gameStarted', 3000, 'xq gameStarted');
    assert(started.type === 'gameStarted', '中国象棋双方准备后触发 gameStarted');

    const b = started.gameState?.board;
    const turnIdx = started.gameState?.currentTurnIndex ?? 0;
    const redWs = turnIdx === 0 ? w1 : w2;
    const blackWs = turnIdx === 0 ? w2 : w1;
    let movedOk = false;
    if (b) {
      const fromRow = b[7]?.[1] === 6 ? 7 : 2;
      redWs.sendJson({ type: 'makeMove', fromRow, fromCol: 1, toRow: fromRow, toCol: 4 });
      const upd = await blackWs.waitFor((m) => m.type === 'moveMade', 3000, 'xq move synced');
      movedOk = upd.fromRow === fromRow && upd.toCol === 4;
    }
    assert(movedOk, '中国象棋红方走棋与同步成功');

    // 非 VIP 普通用户请求中国象棋 AI 提示应被拦截
    blackWs.sendJson({ type: 'requestHint' });
    const xqHintErr = await blackWs.waitFor((m) => m.type === 'hint' || m.type === 'error', 4000, 'xq non-vip hint error');
    assert(xqHintErr.type === 'error' && String(xqHintErr.message || '').includes('VIP'), '非 VIP 用户请求中国象棋 AI 提示被拦截');

    // 黑方认输：验证返回真实胜者用户名且写入象棋战绩
    const xqEndP = redWs.waitFor((m) => m.type === 'gameEnd', 3000, 'xq resign gameEnd');
    blackWs.sendJson({ type: 'resign' });
    const xqEnd = await xqEndP;
    assert(
      xqEnd.reason === 'resign' && (xqEnd.winner === u1Name || xqEnd.winner === u2Name),
      '中国象棋认输正确返回胜者用户名并结束对局'
    );

    // 中国象棋再来一局验证
    const xqRematchP = w1.waitFor((m) => m.type === 'gameStarted', 3000, 'xq rematch gameStarted');
    w1.sendJson({ type: 'rematch' });
    w2.sendJson({ type: 'rematch' });
    const xqRematch = await xqRematchP;
    assert(xqRematch.type === 'gameStarted', '中国象棋双方点击再来一局成功开新局');

    w1.sendJson({ type: 'leaveRoom' });
    w2.sendJson({ type: 'leaveRoom' });
    w1.close();
    w2.close();
  }

  console.log('\n=== 8. 围棋 WS 完整对局回归 ===');
  {
    const w1 = await connectWs('/ws/go', u1.token);
    const w2 = await connectWs('/ws/go', u2.token);
    w1.sendJson({ type: 'identify', playerId: 'go_1', name: u1Name });
    w2.sendJson({ type: 'identify', playerId: 'go_2', name: u2Name });
    await w1.waitFor((m) => m.type === 'identified', 3000, 'go w1 identified');
    await w2.waitFor((m) => m.type === 'identified', 3000, 'go w2 identified');

    w1.sendJson({ type: 'joinRoom', roomId: 3 });
    await w1.waitFor((m) => m.type === 'joinedRoom', 3000, 'go w1 joinedRoom');
    w2.sendJson({ type: 'joinRoom', roomId: 3 });
    await w2.waitFor((m) => m.type === 'joinedRoom', 3000, 'go w2 joinedRoom');

    w1.sendJson({ type: 'ready' });
    w2.sendJson({ type: 'ready' });
    const started = await w1.waitFor((m) => m.type === 'gameStarted', 3000, 'go gameStarted');
    assert(started.type === 'gameStarted', '围棋双方准备后触发 gameStarted');

    const turnIdx = started.gameState?.currentTurnIndex ?? 0;
    const blackWs = turnIdx === 0 ? w1 : w2;
    const whiteWs = turnIdx === 0 ? w2 : w1;
    blackWs.sendJson({ type: 'placeStone', row: 3, col: 3 });
    const moved = await whiteWs.waitFor((m) => m.type === 'stonePlaced' && m.row === 3 && m.col === 3, 3000, 'go move synced');
    assert(moved.gameState?.board?.[3]?.[3] === 1, '围棋落子与状态同步成功');

    // 非 VIP 普通用户请求围棋 AI 提示应被拦截
    whiteWs.sendJson({ type: 'requestAiHint' });
    const goHintErr = await whiteWs.waitFor((m) => m.type === 'aiHint' || m.type === 'error', 4000, 'go non-vip hint error');
    assert(goHintErr.type === 'error' && String(goHintErr.message || '').includes('VIP'), '非 VIP 用户请求围棋 AI 提示被拦截');

    // 白方认输：验证返回真实胜者用户名、重置准备状态并写入围棋战绩
    const goEndP = blackWs.waitFor((m) => m.type === 'gameEnd', 3000, 'go resign gameEnd');
    const goReadyP = blackWs.waitFor((m) => m.type === 'readyUpdate', 3000, 'go resign readyUpdate');
    whiteWs.sendJson({ type: 'resign' });
    const [goEnd, goReady] = await Promise.all([goEndP, goReadyP]);
    assert(
      goEnd.reason === 'resign' && (goEnd.winner === u1Name || goEnd.winner === u2Name) && goReady.type === 'readyUpdate',
      '围棋认输正确返回胜者用户名并广播准备状态重置'
    );

    const recAfterBoard = await request('GET', '/api/records', { headers: u1.headers });
    const gamesRecorded = new Set((recAfterBoard.json?.records || []).map(r => r.game));
    assert(gamesRecorded.has('gomoku') && gamesRecorded.has('xiangqi') && gamesRecorded.has('go'), '五子棋、象棋、围棋三款棋类战绩通过 match_players 索引精准可查');

    // 围棋再来一局验证
    const goRematchP = w1.waitFor((m) => m.type === 'gameStarted', 3000, 'go rematch gameStarted');
    w1.sendJson({ type: 'rematch' });
    w2.sendJson({ type: 'rematch' });
    const goRematch = await goRematchP;
    assert(goRematch.type === 'gameStarted', '围棋双方点击再来一局成功开新局');

    w1.sendJson({ type: 'leaveRoom' });
    w2.sendJson({ type: 'leaveRoom' });
    w1.close();
    w2.close();
  }

  console.log('\n=== 9. 攉龙 WS 四人开局发牌回归 ===');
  {
    const sockets = await Promise.all([
      connectWs('/ws/huolong', u1.token),
      connectWs('/ws/huolong', u2.token),
      connectWs('/ws/huolong', u3.token),
      connectWs('/ws/huolong', reLogin4.json.token)
    ]);
    const names = [u1Name, u2Name, u3Name, u4Name];
    for (let i = 0; i < 4; i++) {
      sockets[i].sendJson({ type: 'identify', playerId: `hl_${i + 1}`, name: names[i] });
      await sockets[i].waitFor((m) => m.type === 'identified', 3000, `hl p${i + 1} identified`);
      sockets[i].sendJson({ type: 'joinRoom', roomId: 4 });
      await sockets[i].waitFor((m) => m.type === 'joinedRoom', 3000, `hl p${i + 1} joinedRoom`);
    }
    for (let i = 0; i < 4; i++) {
      sockets[i].sendJson({ type: 'ready' });
    }
    const hlStart = await sockets[0].waitFor((m) => m.type === 'gameStarted', 4000, 'hl gameStarted');
    assert(hlStart.type === 'gameStarted', '攉龙四人准备后成功开局');

    // 验证断线重连探测在局中有效
    const rcPlaying = await request('POST', '/api/reconnectState', { headers: u1.headers, body: { username: u1Name } });
    assert(rcPlaying.json?.canReconnect === true && rcPlaying.json?.game === 'huolong' && rcPlaying.json?.roomId === 4, '局中 /api/reconnectState 正确识别可重连房间');

    // 9.1 4 人对局单人掉线 -> 其余 3 人实时收到通知 -> 重连完整恢复手牌与座位
    const discAll3 = Promise.all([
      sockets[0].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u2Name, 3000, 'hl p1 sees p2 disc'),
      sockets[2].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u2Name, 3000, 'hl p3 sees p2 disc'),
      sockets[3].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u2Name, 3000, 'hl p4 sees p2 disc')
    ]);
    sockets[1].terminate();
    const discMsgs = await discAll3;
    assert(discMsgs.length === 3, '攉龙 4 人局单人掉线后其余 3 人全部收到 playerDisconnected');

    const reconNoticeP = sockets[0].waitFor((m) => m.type === 'playerReconnected' && m.playerName === u2Name, 3000, 'hl p1 sees p2 recon');
    sockets[1] = await connectWs('/ws/huolong', u2.token);
    sockets[1].sendJson({ type: 'identify', playerId: 'hl_2', name: u2Name, roomId: 4 });
    const hlRecon1 = await sockets[1].waitFor((m) => m.type === 'reconnected', 3000, 'hl p2 reconnected');
    await reconNoticeP;
    assert(
      hlRecon1.roomInfo?.players?.length === 4 && !!hlRecon1.gameState,
      '攉龙单人掉线重连后完整恢复牌局状态与 4 人座位且通知同桌'
    );

    // 9.2 4 人对局双人并发掉线 -> 并发查重连态 -> 分批重连均恢复且不误关房
    const u4AuthHdr = { Authorization: `Bearer ${reLogin4.json.token}` };
    const p3DiscP = sockets[0].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u3Name, 3000, 'hl p3 disc');
    const p4DiscP = sockets[0].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u4Name, 3000, 'hl p4 disc');
    sockets[2].terminate();
    sockets[3].terminate();
    await Promise.all([p3DiscP, p4DiscP]);

    const [rc3, rc4] = await Promise.all([
      request('POST', '/api/reconnectState', { headers: u3.headers, body: { username: u3Name } }),
      request('POST', '/api/reconnectState', { headers: u4AuthHdr, body: { username: u4Name } })
    ]);
    assert(
      rc3.json?.canReconnect === true && rc3.json?.roomId === 4 &&
      rc4.json?.canReconnect === true && rc4.json?.roomId === 4,
      '双人同时掉线后并发查询 /api/reconnectState 均准确返回原房间'
    );

    sockets[2] = await connectWs('/ws/huolong', u3.token);
    sockets[2].sendJson({ type: 'identify', playerId: 'hl_3', name: u3Name, roomId: 4 });
    const hlRecon3 = await sockets[2].waitFor((m) => m.type === 'reconnected', 3000, 'hl p3 reconnected');

    sockets[3] = await connectWs('/ws/huolong', reLogin4.json.token);
    sockets[3].sendJson({ type: 'identify', playerId: 'hl_4', name: u4Name, roomId: 4 });
    const hlRecon4 = await sockets[3].waitFor((m) => m.type === 'reconnected', 3000, 'hl p4 reconnected');
    assert(
      hlRecon3.roomInfo?.players?.length === 4 && hlRecon4.roomInfo?.players?.length === 4,
      '双人分批重连均恢复牌局且房间保持 4 人不重复占座'
    );

    // 9.3 网络抖动：同一玩家连续 2 次强断重连均稳定恢复
    let flapOk = true;
    for (let flap = 0; flap < 2; flap++) {
      sockets[0].terminate();
      await new Promise(r => setTimeout(r, 120));
      sockets[0] = await connectWs('/ws/huolong', u1.token);
      sockets[0].sendJson({ type: 'identify', playerId: 'hl_1', name: u1Name, roomId: 4 });
      const recFlap = await sockets[0].waitFor((m) => m.type === 'reconnected', 3000, `hl p1 flap ${flap + 1}`);
      if (!recFlap.gameState || recFlap.roomInfo?.players?.length !== 4) flapOk = false;
    }
    assert(flapOk, '同一玩家连续 2 次网络抖动掉线重连均稳定恢复牌局');

    // 9.4 攉龙 2v2 快捷短语广播、3 秒冷却拦截与非法 phraseId 忽略
    {
      const qcAll4 = Promise.all(
        sockets.map((s, idx) =>
          s.waitFor((m) => m.type === 'quickChat' && m.phraseId === '2', 3000, `hl p${idx + 1} quickChat`)
        )
      );
      sockets[0].sendJson({ type: 'quickChat', phraseId: '2' });
      const qcMsgs = await qcAll4;
      assert(
        qcMsgs.length === 4 &&
        qcMsgs.every(m => m.playerName === u1Name && m.phraseId === '2' && m.text === '队友给力！👍' && !!m.position),
        '攉龙 quickChat 合法短语成功广播至全桌 4 人且字段完整'
      );

      // 3 秒冷却期内再次发送应被静默拦截
      sockets[0].sendJson({ type: 'quickChat', phraseId: '3' });
      let coolDownBlocked = false;
      try {
        await sockets[1].waitFor((m) => m.type === 'quickChat' && m.playerName === u1Name && m.phraseId === '3', 400, 'hl quickChat cooldown');
      } catch (_) {
        coolDownBlocked = true;
      }
      assert(coolDownBlocked, '攉龙 quickChat 3 秒冷却期内重复发送被拦截');

      // 无冷却的另一名玩家发送非法 phraseId 应被静默忽略
      sockets[1].sendJson({ type: 'quickChat', phraseId: 'invalid_999' });
      let invalidIgnored = false;
      try {
        await sockets[0].waitFor((m) => m.type === 'quickChat' && m.playerName === u2Name, 400, 'hl quickChat invalid');
      } catch (_) {
        invalidIgnored = true;
      }
      assert(invalidIgnored, '攉龙 quickChat 非法 phraseId 被服务端忽略');
    }

    // 9.5 攉龙推进至出牌阶段（playing），验证智能出牌提示 requestHint / playHint
    {
      let declaredOnce = false;
      const donePromises = sockets.map((s, idx) =>
        s.waitFor((m) => m.type === 'jokerClaimDone', 30000, `hl p${idx + 1} jokerClaimDone`)
      );

      sockets.forEach((s, idx) => {
        s.on('message', (raw) => {
          let m;
          try { m = JSON.parse(raw.toString()); } catch (_) { return; }
          if (m.type === 'canDeclare' && !declaredOnce) {
            declaredOnce = true;
            s.sendJson({ type: 'declareJoker' });
          } else if (m.type === 'startBurying' && Array.isArray(m.hand) && m.hand.length >= 6) {
            s.sendJson({ type: 'buryCards', cardIds: m.hand.slice(0, 6).map(c => c.id) });
          } else if (m.type === 'jokerClaimStart' && idx !== m.bankerIndex) {
            s.sendJson({ type: 'jokerClaimChoice', count: 0 });
          }
        });
      });

      const doneMsgs = await Promise.all(donePromises);
      const noCardsLeak = doneMsgs.every(dm =>
        !Array.isArray(dm.results) || dm.results.every(r => !Object.prototype.hasOwnProperty.call(r, 'cards'))
      );
      assert(noCardsLeak, '攉龙 jokerClaimDone 不泄露其他玩家补牌明牌 (防透视外挂)');
      const turnIdx = doneMsgs[0].currentTurn;
      const otherIdx = (turnIdx + 1) % 4;
      const turnSocket = sockets[turnIdx];
      const otherSocket = sockets[otherIdx];
      const turnName = names[turnIdx];
      const turnHandIds = new Set((doneMsgs[turnIdx].hand || []).map(c => c.id));

      // 非法重复 cardIds 出牌拦截验证（防同牌多出作弊且不取消倒计时）
      const firstCardId = (doneMsgs[turnIdx].hand || [])[0]?.id;
      if (firstCardId) {
        turnSocket.sendJson({ type: 'playCards', cardIds: [firstCardId, firstCardId] });
        const dupPlayErr = await turnSocket.waitFor((m) => m.type === 'error' && String(m.message || '').includes('重复'), 2000, 'hl dup cardIds error');
        assert(dupPlayErr && dupPlayErr.type === 'error', '攉龙出牌包含重复 cardIds 被服务端准确拦截');
      }

      // 非当前回合玩家请求提示应被拒绝/忽略
      otherSocket.sendJson({ type: 'requestHint' });
      let nonTurnIgnored = false;
      try {
        await otherSocket.waitFor((m) => m.type === 'playHint', 400, 'hl non-turn playHint');
      } catch (_) {
        nonTurnIgnored = true;
      }
      assert(nonTurnIgnored, '攉龙非当前回合玩家请求 requestHint 被拒绝/忽略');

      // 当前回合普通用户（非 VIP）请求提示返回 basic 策略与合法手牌（无 VIP analysis）
      turnSocket.sendJson({ type: 'requestHint' });
      const basicHint = await turnSocket.waitFor((m) => m.type === 'playHint', 3000, 'hl basic playHint');
      const basicValid = basicHint.strategy === 'basic' &&
        basicHint.analysis === null &&
        Array.isArray(basicHint.cardIds) &&
        basicHint.cardIds.length > 0 &&
        basicHint.cardIds.every(id => turnHandIds.has(id));
      assert(basicValid, '攉龙当前回合普通用户 requestHint 返回合法 basic 策略 playHint 且不含 VIP analysis');

      // 临时开通 VIP，等待 1 秒冷却后再次请求，验证返回 vip 策略、合法手牌及完整军师分析字段，随后恢复非 VIP
      try {
        execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-vip', turnName, 'on'], {
          cwd: ROOT,
          env: { ...process.env, DB_FILE: tempDb },
          stdio: 'ignore'
        });
        await new Promise(r => setTimeout(r, 1100));
        turnSocket.sendJson({ type: 'requestHint' });
        const vipHint = await turnSocket.waitFor((m) => m.type === 'playHint', 3000, 'hl vip playHint');
        const a = vipHint.analysis;
        const vipValid = vipHint.strategy === 'vip' &&
          Array.isArray(vipHint.cardIds) &&
          vipHint.cardIds.length > 0 &&
          vipHint.cardIds.every(id => turnHandIds.has(id)) &&
          a && typeof a.actionLabel === 'string' &&
          typeof a.situationText === 'string' &&
          typeof a.oppBeatProb === 'number' && a.oppBeatProb >= 0 && a.oppBeatProb <= 100 &&
          typeof a.teamWinProb === 'number' && a.teamWinProb >= 0 && a.teamWinProb <= 100;
        assert(vipValid, '攉龙当前回合 VIP 用户 requestHint 返回合法 vip 策略 playHint 及完整军师分析');
      } finally {
        execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-vip', turnName, 'off'], {
          cwd: ROOT,
          env: { ...process.env, DB_FILE: tempDb },
          stdio: 'ignore'
        });
      }

      // 9.6 攉龙协商散局（被拒+冷却拦截）与本队投降（+10/-10 结算）
      const initiatorS = sockets[turnIdx];
      const rejecterS = sockets[(turnIdx + 1) % 4];
      const voteStartP = rejecterS.waitFor((m) => m.type === 'exitVoteStarted' && m.mode === 'abort', 3000, 'hl abort vote start');
      initiatorS.sendJson({ type: 'requestExitVote', mode: 'abort' });
      const voteStarted = await voteStartP;
      assert(voteStarted.totalRequired === 3, '攉龙协商散局需其余 3 名真人全部同意');

      const voteEndP = initiatorS.waitFor((m) => m.type === 'exitVoteEnded' && m.passed === false, 3000, 'hl abort vote rejected');
      rejecterS.sendJson({ type: 'respondExitVote', agree: false });
      await voteEndP;

      initiatorS.sendJson({ type: 'requestExitVote', mode: 'abort' });
      const voteCdErr = await initiatorS.waitFor((m) => m.type === 'error' && String(m.message || '').includes('冷却'), 2000, 'hl vote cooldown');
      assert(voteCdErr && voteCdErr.type === 'error', '攉龙散局投票被拒后触发 60 秒防骚扰冷却拦截');

      const surrInitiatorIdx = (turnIdx + 1) % 4;
      const surrPartnerIdx = (turnIdx + 3) % 4;
      const surrStartP = sockets[surrPartnerIdx].waitFor((m) => m.type === 'exitVoteStarted' && m.mode === 'surrender', 3000, 'hl surrender start');
      sockets[surrInitiatorIdx].sendJson({ type: 'requestExitVote', mode: 'surrender' });
      const surrStarted = await surrStartP;
      assert(surrStarted.totalRequired === 1, '攉龙本队投降仅需对家 1 人同意');

      const abortedAll4 = Promise.all(
        sockets.map((s, idx) => s.waitFor((m) => m.type === 'gameAborted' && m.reason === 'surrender', 3000, `hl p${idx + 1} surrender aborted`))
      );
      sockets[surrPartnerIdx].sendJson({ type: 'respondExitVote', agree: true });
      const abortedMsgs = await abortedAll4;
      assert(
        abortedMsgs.length === 4 &&
        abortedMsgs[0].scoreChanges &&
        abortedMsgs[0].scoreChanges[names[surrInitiatorIdx]] === -10 &&
        abortedMsgs[0].scoreChanges[names[turnIdx]] === 10,
        '攉龙本队投降对家同意后全桌中止并按胜方 +10 / 负方 -10 结算'
      );
    }

    for (let i = 0; i < 4; i++) {
      sockets[i].sendJson({ type: 'leaveRoom' });
      sockets[i].close();
    }
  }

  console.log('\n=== 10. 多人并发在线与网络竞争场景 ===');
  // 10.1 并发读写 users.json（4 账号同时高频修改偏好）
  {
    const u4Auth = { Authorization: `Bearer ${reLogin4.json.token}` };
    const reqs = [];
    const modes = ['dark', 'light', 'eye', 'yellow'];
    for (let round = 0; round < 5; round++) {
      reqs.push(request('POST', '/api/huolong/theme', { headers: u1.headers, body: { mode: modes[round % 4] } }));
      reqs.push(request('POST', '/api/huolong/theme', { headers: u2.headers, body: { mode: modes[(round + 1) % 4] } }));
      reqs.push(request('POST', '/api/huolong/cardStyle', { headers: u3.headers, body: { mode: round % 2 ? 'dogs' : 'dora2' } }));
      reqs.push(request('POST', '/api/huolong/theme', { headers: u4Auth, body: { mode: 'dark' } }));
    }
    const results = await Promise.all(reqs);
    assert(results.every(r => r.status === 200 && r.json?.ok === true), '20 并发偏好写入全部成功无损坏');
    const lb = await request('GET', '/api/leaderboard', { headers: u1.headers });
    assert(lb.status === 200 && Array.isArray(lb.json?.leaderboard) && lb.json.leaderboard.some(u => u.username === u1Name) && lb.json.leaderboard.some(u => u.username === u4Name), '并发写入后持久化存储完整且排行榜返回正常');
    const recs = await request('GET', '/api/records', { headers: u1.headers });
    assert(recs.status === 200 && Array.isArray(recs.json?.records), 'GET /api/records 战绩查询接口正常');
  }

  // 10.2 3 人同时抢同一五子棋房间（上限 2 人）
  {
    const [a, b, c] = await Promise.all([
      connectWs('/ws/gomoku', u1.token),
      connectWs('/ws/gomoku', u2.token),
      connectWs('/ws/gomoku', u3.token)
    ]);
    a.sendJson({ type: 'identify', playerId: 'race_1', name: u1Name });
    b.sendJson({ type: 'identify', playerId: 'race_2', name: u2Name });
    c.sendJson({ type: 'identify', playerId: 'race_3', name: u3Name });
    await Promise.all([
      a.waitFor(m => m.type === 'identified', 3000),
      b.waitFor(m => m.type === 'identified', 3000),
      c.waitFor(m => m.type === 'identified', 3000)
    ]);
    // 同时发 joinRoom(5)
    a.sendJson({ type: 'joinRoom', roomId: 5 });
    b.sendJson({ type: 'joinRoom', roomId: 5 });
    c.sendJson({ type: 'joinRoom', roomId: 5 });
    const raceRes = await Promise.all([
      a.waitFor(m => m.type === 'joinedRoom' || m.type === 'error', 3000),
      b.waitFor(m => m.type === 'joinedRoom' || m.type === 'error', 3000),
      c.waitFor(m => m.type === 'joinedRoom' || m.type === 'error', 3000)
    ]);
    const joinedCnt = raceRes.filter(r => r.type === 'joinedRoom').length;
    const errCnt = raceRes.filter(r => r.type === 'error').length;
    assert(joinedCnt === 2 && errCnt === 1, `3人并发抢2人房：恰好 2 人成功、1 人被拒 (joined=${joinedCnt}, err=${errCnt})`);

    // 清理
    for (const s of [a, b, c]) { s.sendJson({ type: 'leaveRoom' }); s.close(); }
    await new Promise(r => setTimeout(r, 100));
  }

  // 10.3 多房间跨游戏同时在线并发对局 + 对局中断线重连恢复
  {
    const [gk1, gk2, xq1, xq2] = await Promise.all([
      connectWs('/ws/gomoku', u1.token),
      connectWs('/ws/gomoku', u2.token),
      connectWs('/ws/xiangqi', u3.token),
      connectWs('/ws/xiangqi', reLogin4.json.token)
    ]);
    gk1.sendJson({ type: 'identify', playerId: 'multi_gk1', name: u1Name });
    gk2.sendJson({ type: 'identify', playerId: 'multi_gk2', name: u2Name });
    xq1.sendJson({ type: 'identify', playerId: 'multi_xq1', name: u3Name });
    xq2.sendJson({ type: 'identify', playerId: 'multi_xq2', name: u4Name });
    await Promise.all([
      gk1.waitFor(m => m.type === 'identified', 3000),
      gk2.waitFor(m => m.type === 'identified', 3000),
      xq1.waitFor(m => m.type === 'identified', 3000),
      xq2.waitFor(m => m.type === 'identified', 3000)
    ]);
    gk1.sendJson({ type: 'joinRoom', roomId: 6 });
    gk2.sendJson({ type: 'joinRoom', roomId: 6 });
    xq1.sendJson({ type: 'joinRoom', roomId: 7 });
    xq2.sendJson({ type: 'joinRoom', roomId: 7 });
    await Promise.all([
      gk1.waitFor(m => m.type === 'joinedRoom', 3000),
      gk2.waitFor(m => m.type === 'joinedRoom', 3000),
      xq1.waitFor(m => m.type === 'joinedRoom', 3000),
      xq2.waitFor(m => m.type === 'joinedRoom', 3000)
    ]);
    gk1.sendJson({ type: 'ready' });
    gk2.sendJson({ type: 'ready' });
    xq1.sendJson({ type: 'ready' });
    xq2.sendJson({ type: 'ready' });
    const [gkStart, xqStart] = await Promise.all([
      gk1.waitFor(m => m.type === 'gameStarted', 3000),
      xq1.waitFor(m => m.type === 'gameStarted', 3000)
    ]);
    assert(gkStart.type === 'gameStarted' && xqStart.type === 'gameStarted', '五子棋与象棋多桌同时开局互不干扰');

    // 五子棋落一子后，玩家1模拟网络断线并重连
    const firstGk = (gkStart.gameState?.currentTurnIndex ?? 0) === 0 ? gk1 : gk2;
    const secondGk = firstGk === gk1 ? gk2 : gk1;
    const firstIsGk1 = firstGk === gk1;
    firstGk.sendJson({ type: 'placeStone', row: 6, col: 6 });
    await secondGk.waitFor(m => m.type === 'stonePlaced' && m.row === 6 && m.col === 6, 3000);

    // 断开 gk1 连接
    gk1.terminate();
    const discNotice = await gk2.waitFor(m => m.type === 'playerDisconnected', 3000, 'playerDisconnected');
    assert(discNotice.playerName === u1Name, '玩家断线后同桌对手即时收到 playerDisconnected 通知');

    // gk1 重连并恢复牌局
    const gk1Re = await connectWs('/ws/gomoku', u1.token);
    gk1Re.sendJson({ type: 'identify', playerId: 'multi_gk1_new', name: u1Name });
    const reMsg = await gk1Re.waitFor(m => m.type === 'reconnected', 3000, 'reconnected');
    assert(reMsg.roomInfo?.id === 6 && reMsg.gameState?.board?.[6]?.[6] === 1, '断线玩家重连后完整恢复房间与棋盘状态');

    // 重连后仍可正常继续落子（确保另一个玩家下完后重连玩家能收到）
    const nextMover = firstIsGk1 ? gk2 : gk1Re;
    const nextWaiter = firstIsGk1 ? gk1Re : gk2;
    nextMover.sendJson({ type: 'placeStone', row: 6, col: 7 });
    const afterReMove = await nextWaiter.waitFor(m => m.type === 'stonePlaced' && m.row === 6 && m.col === 7, 3000);
    assert(afterReMove.gameState?.board?.[6]?.[7] === 2, '断线重连后双方可继续正常对局同步');

    // 清理
    for (const s of [gk1Re, gk2, xq1, xq2]) { s.sendJson({ type: 'leaveRoom' }); s.close(); }
    await new Promise(r => setTimeout(r, 100));
  }

  // 10.3.5 攉龙熟人密码房创建/校验/加入/自动销毁 + 快速匹配 + WS 频率限流
  {
    const createRes = await request('POST', '/api/huolong/rooms/create', { headers: u1.headers, body: { password: '888' } });
    assert(createRes.status === 200 && createRes.json?.ok && createRes.json?.roomId >= 100000 && createRes.json?.token, '创建 6 位攉龙熟人密码房成功');
    const privId = createRes.json.roomId;

    // 私人房不暴露在公开大厅 10 间列表中
    const pubLobby = await request('GET', '/api/lobby/huolong/rooms', { headers: u1.headers });
    assert(pubLobby.json?.rooms?.length === 10 && !pubLobby.json.rooms.some(r => r.id === privId), '私人房不泄露到公开大厅列表');

    // 密码错误被拒绝 403，密码正确放行 200
    const badJoin = await request('POST', '/api/huolong/rooms/join', { headers: u2.headers, body: { roomId: privId, password: 'wrong' } });
    assert(badJoin.status === 403, '加入密码房密码错误返回 403');
    const okJoin = await request('POST', '/api/huolong/rooms/join', { headers: u2.headers, body: { roomId: privId, password: '888' } });
    assert(okJoin.status === 200 && okJoin.json?.token, '加入密码房密码正确返回 200 与令牌');

    // WS 进入私人房后离开，确认空私人房自动销毁
    const pWs = await connectWs('/ws/huolong', u1.token);
    pWs.sendJson({ type: 'identify', playerId: 'priv_u1', name: u1Name });
    await pWs.waitFor(m => m.type === 'identified', 3000);
    pWs.sendJson({ type: 'joinRoom', roomId: privId });
    const pJoined = await pWs.waitFor(m => m.type === 'joinedRoom', 3000);
    assert(pJoined.roomId === privId, 'WS 成功进入 6 位私人房');
    pWs.sendJson({ type: 'leaveRoom' });
    await new Promise(r => setTimeout(r, 150));
    const afterCleanup = await request('POST', '/api/huolong/rooms/join', { headers: u2.headers, body: { roomId: privId, password: '888' } });
    assert(afterCleanup.status === 404, '私人房无人后自动回收销毁 (404)');

    // 一键快速匹配
    const qm = await request('POST', '/api/huolong/rooms/quickMatch', { headers: u1.headers });
    assert(qm.status === 200 && qm.json?.roomId >= 1 && qm.json?.roomId <= 10 && qm.json?.token, '攉龙一键快速匹配返回有效公开房与令牌');

    // WS 高频发包触发限流保护
    for (let i = 0; i < 45; i++) pWs.sendJson({ type: 'clientPing' });
    const rlErr = await pWs.waitFor(m => m.type === 'error' && String(m.message || '').includes('频繁'), 3000, 'rate limit error');
    assert(rlErr.type === 'error', 'WS 高频刷包触发单连接限流保护');
    pWs.close();

    // WS 超大帧（> 64KB）防 OOM 断连保护
    const bigWs = await connectWs('/ws/huolong', u1.token);
    const bigClosed = new Promise((resolve) => {
      bigWs.once('close', (code) => resolve(code));
      setTimeout(() => resolve(-1), 3000);
    });
    bigWs.send('x'.repeat(80 * 1024));
    const closeCode = await bigClosed;
    assert(closeCode === 1009, `WS 超大帧 (>64KB) 触发 1009 断连防 OOM (code=${closeCode})`);
  }

  // 10.4 重置会话踢掉在线 WS 连接
  {
    const wsKick = await connectWs('/ws/go', u2.token);
    wsKick.sendJson({ type: 'identify', playerId: 'kick_u2', name: u2Name });
    await wsKick.waitFor(m => m.type === 'identified', 3000);
    const kickP = wsKick.waitFor(m => m.type === 'forcedLogout', 3000, 'forcedLogout');
    const resetRes = await request('POST', '/api/resetSession', { body: { username: u2Name, password: 'pass1234' } });
    const kickMsg = await kickP;
    assert(resetRes.status === 200 && kickMsg.type === 'forcedLogout', '重置会话可准确踢掉在线用户的 WebSocket 会话');
    wsKick.close();
  }

  // 10.5 棋类机器人与 AI 提示 VIP 专属拦截及多棋类人机验证
  {
    const profNonVip = await request('GET', '/api/profile', { headers: u3.headers });
    assert(
      profNonVip.json?.user?.vip === false &&
      profNonVip.json?.user?.aiHelp === undefined &&
      profNonVip.json?.user?.allowedGames === undefined &&
      profNonVip.json?.user?.vipOnlyGames === undefined &&
      profNonVip.json?.user?.botAccess === undefined &&
      profNonVip.json?.user?.cardCounter === undefined,
      '用户资料已移除冗余 aiHelp/allowedGames/vipOnlyGames/botAccess/cardCounter 字段'
    );

    // 普通用户尝试在攉龙中添加机器人被拦截
    {
      const wsHlNonVip = await connectWs('/ws/huolong', u3.token);
      wsHlNonVip.sendJson({ type: 'identify', playerId: 'nv_huolong', name: u3Name });
      await wsHlNonVip.waitFor(m => m.type === 'identified', 3000);
      wsHlNonVip.sendJson({ type: 'joinRoom', roomId: 8, playerName: u3Name });
      await wsHlNonVip.waitFor(m => m.type === 'joinedRoom', 3000);
      wsHlNonVip.sendJson({ type: 'addBot' });
      const hlErr = await wsHlNonVip.waitFor(m => m.type === 'error', 3000, 'huolong non-vip bot error');
      assert(String(hlErr.message || '').includes('VIP'), '非 VIP 用户在 huolong 添加机器人被拦截');
      wsHlNonVip.sendJson({ type: 'leaveRoom' });
      wsHlNonVip.close();
    }

    // 普通用户尝试在五子棋/象棋/围棋三款棋类中添加机器人均被拦截
    const boardSpecs = [
      { game: 'gomoku', roomId: 8, myPos: 'black', botPos: 'white', hintReq: 'requestAiHint', hintRes: 'aiHint' },
      { game: 'xiangqi', roomId: 8, myPos: 'red', botPos: 'black', hintReq: 'requestHint', hintRes: 'hint' },
      { game: 'go', roomId: 8, myPos: 'black', botPos: 'white', hintReq: 'requestAiHint', hintRes: 'aiHint' }
    ];
    for (const sp of boardSpecs) {
      const ws = await connectWs(`/ws/${sp.game}`, u3.token);
      ws.sendJson({ type: 'identify', playerId: `nv_${sp.game}`, name: u3Name });
      await ws.waitFor(m => m.type === 'identified', 3000);
      ws.sendJson({ type: 'joinRoom', roomId: sp.roomId, position: sp.myPos });
      await ws.waitFor(m => m.type === 'joinedRoom', 3000);
      ws.sendJson({ type: 'addBotToSeat', position: sp.botPos });
      const err = await ws.waitFor(m => m.type === 'error', 3000, `${sp.game} non-vip bot error`);
      assert(String(err.message || '').includes('VIP'), `非 VIP 用户在 ${sp.game} 添加机器人被拦截`);
      ws.sendJson({ type: 'leaveRoom' });
      ws.close();
    }

    // 通过 admin-user.js 在线为 u1 开通 VIP，验证即时生效、机器人增删、人机开局与 AI 提示
    execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-vip', u1Name, 'on'], {
      cwd: ROOT,
      env: { ...process.env, DB_FILE: tempDb },
      stdio: 'ignore'
    });
    const profVip = await request('GET', '/api/profile', { headers: u1.headers });
    assert(profVip.json?.user?.vip === true, 'CLI 开通 VIP 后在线服务即时读取生效');

    // VIP 用户在攉龙中可成功添加机器人
    {
      const wsHlVip = await connectWs('/ws/huolong', u1.token);
      wsHlVip.sendJson({ type: 'identify', playerId: 'vip_huolong', name: u1Name });
      await wsHlVip.waitFor(m => m.type === 'identified', 3000);
      wsHlVip.sendJson({ type: 'joinRoom', roomId: 9, playerName: u1Name });
      await wsHlVip.waitFor(m => m.type === 'joinedRoom', 3000);
      wsHlVip.sendJson({ type: 'addBot', count: 1 });
      const hlBotJoined = await wsHlVip.waitFor(m => m.type === 'playerJoined' && String(m.playerName || '').includes('机器人'), 3000, 'huolong vip bot joined');
      assert(String(hlBotJoined.playerName || '').includes('机器人'), 'VIP 用户可在 huolong 成功添加机器人');
      wsHlVip.sendJson({ type: 'leaveRoom' });
      wsHlVip.close();
    }

    for (const sp of boardSpecs) {
      const ws = await connectWs(`/ws/${sp.game}`, u1.token);
      ws.sendJson({ type: 'identify', playerId: `vip_${sp.game}`, name: u1Name });
      await ws.waitFor(m => m.type === 'identified', 3000);
      ws.sendJson({ type: 'joinRoom', roomId: 9, position: sp.myPos });
      await ws.waitFor(m => m.type === 'joinedRoom', 3000);
      ws.sendJson({ type: 'addBotToSeat', position: sp.botPos });
      const botJoined = await ws.waitFor(m => m.type === 'playerJoined' && String(m.playerName || '').includes('机器人'), 3000, `${sp.game} vip bot joined`);
      assert(botJoined.position === sp.botPos, `VIP 用户可在 ${sp.game} 成功添加机器人`);
      ws.sendJson({ type: 'removeBot', position: sp.botPos });
      const botLeft = await ws.waitFor(m => m.type === 'playerLeft' && m.position === sp.botPos, 3000, `${sp.game} vip bot removed`);
      assert(botLeft.position === sp.botPos, `VIP 用户可在 ${sp.game} 成功移除机器人`);

      // 重新添加机器人并准备开局，验证 VIP 在先手回合可正常获取 AI 提示
      ws.sendJson({ type: 'addBotToSeat', position: sp.botPos });
      await ws.waitFor(m => m.type === 'playerJoined' && String(m.playerName || '').includes('机器人'), 3000);
      ws.sendJson({ type: 'ready' });
      await ws.waitFor(m => m.type === 'gameStarted', 3000, `${sp.game} vip bot gameStarted`);
      ws.sendJson({ type: sp.hintReq });
      const hintRes = await ws.waitFor(m => m.type === sp.hintRes, 6000, `${sp.game} vip hint`);
      const validHint = sp.game === 'xiangqi'
        ? !!(hintRes.move && Number.isFinite(hintRes.move.from?.row) && Number.isFinite(hintRes.move.to?.row))
        : (Number.isFinite(hintRes.row) && Number.isFinite(hintRes.col));
      assert(validHint, `VIP 用户可在 ${sp.game} 正常获取对局 AI 提示`);

      ws.sendJson({ type: 'leaveRoom' });
      ws.close();
    }

    const raDynBoard = await request('POST', '/api/roomAccess', {
      headers: u1.headers,
      body: { game: 'gomoku', target: 'room', roomId: 15 }
    });
    assert(raDynBoard.status === 200 && raDynBoard.json?.token, '棋类动态扩容房号 (11~100) 令牌签发正常');

    // 验证 SQLite WAL 热备份脚本在服务运行期间生成一致快照
    const tmpBackupDir = path.join(ROOT, 'data', `verify-bak-${Date.now()}`);
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'backup-db.js'), tmpBackupDir, '1'], {
        cwd: ROOT,
        env: { ...process.env, DB_FILE: tempDb },
        stdio: 'ignore'
      });
      const bakFiles = fs.readdirSync(tmpBackupDir).filter(f => f.endsWith('.db'));
      assert(bakFiles.length === 1 && fs.statSync(path.join(tmpBackupDir, bakFiles[0])).size > 4096, 'SQLite VACUUM INTO 运行期热备份成功');
    } finally {
      try { fs.rmSync(tmpBackupDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  // 10.6 阶段 38：每日签到并发防双领、段位双榜、全站公告、运营概览与账号封禁矩阵
  {
    const u4Auth = { Authorization: `Bearer ${reLogin4.json.token}` };

    // 1) 每日签到状态与 6 并发防双领
    const ckBefore = await request('GET', '/api/checkin/status', { headers: u3.headers });
    const scoreBefore = Number(ckBefore.json?.score) || 0;
    assert(
      ckBefore.status === 200 &&
      ckBefore.json?.ok === true &&
      ckBefore.json?.checkedInToday === false &&
      Array.isArray(ckBefore.json?.rewards) && ckBefore.json.rewards.length === 7 &&
      typeof ckBefore.json?.rank?.name === 'string' && typeof ckBefore.json?.rank?.tier === 'number',
      'GET /api/checkin/status 返回未签状态、7 天奖励表与段位对象'
    );

    const ckReqs = Array.from({ length: 6 }, () => request('POST', '/api/checkin', { headers: u3.headers }));
    const ckResults = await Promise.all(ckReqs);
    const ckOkList = ckResults.filter(r => r.status === 200 && r.json?.ok === true);
    const ckDupList = ckResults.filter(r => r.status === 409 && r.json?.alreadyCheckedIn === true);
    assert(
      ckOkList.length === 1 &&
      ckDupList.length === 5 &&
      ckOkList[0].json?.bonus === 5 &&
      Number(ckOkList[0].json?.score) === scoreBefore + 5,
      `并发 6 次每日签到恰好 1 次成功 (+5) 且 5 次 409 拦截 (ok=${ckOkList.length}, dup=${ckDupList.length})`
    );

    const ckAfter = await request('GET', '/api/checkin/status', { headers: u3.headers });
    assert(
      ckAfter.status === 200 &&
      ckAfter.json?.checkedInToday === true &&
      Number(ckAfter.json?.streak) >= 1 &&
      Number(ckAfter.json?.score) === scoreBefore + 5,
      '签到后 /api/checkin/status 正确更新为已签、streak>=1 且积分严格 +5'
    );

    // 2) 段位与总榜/周榜双榜排行榜
    const lbAll = await request('GET', '/api/leaderboard?range=all', { headers: u3.headers });
    const lbWeek = await request('GET', '/api/leaderboard?range=week', { headers: u3.headers });
    const allValid = lbAll.status === 200 && lbAll.json?.range === 'all' &&
      Array.isArray(lbAll.json?.leaderboard) && lbAll.json.leaderboard.length > 0 &&
      lbAll.json.leaderboard.every(item => typeof item.rank?.name === 'string' && typeof item.rank?.tier === 'number');
    const weekValid = lbWeek.status === 200 && lbWeek.json?.range === 'week' &&
      Array.isArray(lbWeek.json?.leaderboard) &&
      lbWeek.json.leaderboard.every(item => typeof item.rank?.name === 'string' && typeof item.rank?.tier === 'number');
    assert(allValid && weekValid, 'GET /api/leaderboard?range=all|week 双榜返回 200 且条目含 rank.name/tier');

    // 3) 全站实时公告与运营概览（含权限拦截与状态还原）
    const pubAnn = await request('GET', '/api/announcement');
    const userAnnDeny = await request('POST', '/api/admin/announcement', { headers: u3.headers, body: { enabled: true, text: '越权测试' } });
    const userStatsDeny = await request('GET', '/api/admin/stats', { headers: u3.headers });
    assert(
      pubAnn.status === 200 && pubAnn.json?.ok === true &&
      userAnnDeny.status === 403 && userStatsDeny.status === 403,
      '公开 GET /api/announcement 返回 200，普通用户访问公告修改与运营概览返回 403'
    );

    let annUpdatedOk = false;
    let annRestoredOk = false;
    try {
      const setAnn = await request('POST', '/api/admin/announcement', {
        headers: u4Auth,
        body: { enabled: true, text: '阶段38自动化测试公告' }
      });
      const readAnn = await request('GET', '/api/announcement');
      annUpdatedOk = setAnn.status === 200 &&
        readAnn.status === 200 &&
        readAnn.json?.announcement?.enabled === true &&
        readAnn.json?.announcement?.text === '阶段38自动化测试公告';
    } finally {
      const offAnn = await request('POST', '/api/admin/announcement', {
        headers: u4Auth,
        body: { enabled: false, text: '' }
      });
      const afterOff = await request('GET', '/api/announcement');
      annRestoredOk = offAnn.status === 200 && afterOff.json?.announcement?.enabled === false;
    }
    assert(annUpdatedOk && annRestoredOk, '管理员发布全站公告立即生效并可正常还原关闭');

    const adminStats = await request('GET', '/api/admin/stats', { headers: u4Auth });
    const st = adminStats.json?.stats;
    assert(
      adminStats.status === 200 && adminStats.json?.ok === true &&
      typeof st?.onlineWs === 'number' &&
      typeof st?.totalUsers === 'number' && st.totalUsers >= 4 &&
      typeof st?.todayNewUsers === 'number' &&
      typeof st?.todayMatches === 'number' &&
      st?.games && typeof st.games === 'object',
      '管理员 GET /api/admin/stats 返回 200 且包含完整运营概览指标'
    );

    // 4) 账号封禁权限矩阵与强踢拦截
    const banUserName = `_vt_ban_${suffix}`;
    const banTarget = await registerAndLogin(banUserName, `${banUserName}@example.com`, 'pass1234');
    let banWs = null;
    try {
      // 临时将 u3 与 u1 提升为普通管理员，验证普通管理员禁止封禁任何账号（含普通用户/管理员/超管）
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u3Name, role: 'admin' } });
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u1Name, role: 'admin' } });

      const banPeerAdmin = await request('POST', '/api/admin/user', { headers: u3.headers, body: { username: u1Name, banned: true } });
      const banSuper = await request('POST', '/api/admin/user', { headers: u3.headers, body: { username: u4Name, banned: true } });
      const banUserDenied = await request('POST', '/api/admin/user', { headers: u3.headers, body: { username: banUserName, banned: true } });
      assert(banPeerAdmin.status === 403 && banSuper.status === 403 && banUserDenied.status === 403, '普通管理员尝试封禁普通用户/其他管理员/超级管理员均返回 403');

      // 被封禁普通账号先连上 WS，由超级管理员执行封禁
      banWs = await connectWs('/ws/gomoku', banTarget.token);
      banWs.sendJson({ type: 'identify', playerId: 'ban_ws_1', name: banUserName });
      await banWs.waitFor(m => m.type === 'identified', 3000, 'banTarget identified');

      const kickP = banWs.waitFor(m => m.type === 'forcedLogout', 3000, 'banTarget forcedLogout');
      const banOk = await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: banUserName, banned: true } });
      const kickMsg = await kickP;

      const recAfterBan = await request('GET', '/api/records', { headers: banTarget.headers });
      const loginAfterBan = await request('POST', '/api/login', { body: { username: banUserName, password: 'pass1234' } });
      const lbAfterBan = await request('GET', '/api/leaderboard?range=all', { headers: u4Auth });
      const hiddenInLb = !(lbAfterBan.json?.leaderboard || []).some(u => u.username === banUserName);

      assert(
        banOk.status === 200 && banOk.json?.user?.banned === true &&
        kickMsg.type === 'forcedLogout' &&
        recAfterBan.status === 401 &&
        loginAfterBan.status === 403 &&
        hiddenInLb,
        '封禁普通账号触发在线 WS 强踢、旧 token 401、重登 403 且排行榜隐藏'
      );
    } finally {
      if (banWs) {
        try { banWs.close(); } catch (_) {}
      }
      const unbanRes = await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: banUserName, banned: false } });
      const loginAfterUnban = await request('POST', '/api/login', { body: { username: banUserName, password: 'pass1234' } });
      assert(
        unbanRes.status === 200 && unbanRes.json?.user?.banned === false &&
        loginAfterUnban.status === 200 && loginAfterUnban.json?.ok === true,
        '解封测试账号后恢复正常登录 (200)'
      );
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u3Name, role: 'user' } });
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u1Name, role: 'user' } });
    }
  }

  // 10.7 阶段 39：棋类步时倒计时与双人真人求和全流程（以五子棋验证）
  {
    const prof1Before = await request('GET', '/api/profile', { headers: u1.headers });
    const prof3Before = await request('GET', '/api/profile', { headers: u3.headers });
    const score1Before = Number(prof1Before.json?.user?.score) || 0;
    const score3Before = Number(prof3Before.json?.user?.score) || 0;

    const wA = await connectWs('/ws/gomoku', u1.token);
    const wB = await connectWs('/ws/gomoku', u3.token);
    try {
      wA.sendJson({ type: 'identify', playerId: 'gk_draw_A', name: u1Name });
      wB.sendJson({ type: 'identify', playerId: 'gk_draw_B', name: u3Name });
      await Promise.all([
        wA.waitFor(m => m.type === 'identified', 3000, 'draw A identified'),
        wB.waitFor(m => m.type === 'identified', 3000, 'draw B identified')
      ]);

      wA.sendJson({ type: 'joinRoom', roomId: 10 });
      await wA.waitFor(m => m.type === 'joinedRoom', 3000, 'draw A joinedRoom');
      wB.sendJson({ type: 'joinRoom', roomId: 10 });
      await wB.waitFor(m => m.type === 'joinedRoom', 3000, 'draw B joinedRoom');

      const startedP = wA.waitFor(m => m.type === 'gameStarted', 3000, 'draw gameStarted');
      const timerP = wA.waitFor(m => m.type === 'turnTimer', 3000, 'draw turnTimer');
      wA.sendJson({ type: 'ready' });
      wB.sendJson({ type: 'ready' });
      const [started, timerMsg] = await Promise.all([startedP, timerP]);

      const nowMs = Date.now();
      assert(
        started.type === 'gameStarted' &&
        Number(timerMsg.turnTimeoutSec) > 0 &&
        Number(timerMsg.turnDeadlineAt) > nowMs,
        '五子棋双人真人开局正确下发步时倒计时 turnTimeoutSec 与 turnDeadlineAt'
      );

      // 第 10 手前发起求和应被拦截
      wA.sendJson({ type: 'offerDraw' });
      const earlyErr = await wA.waitFor(m => m.type === 'error', 3000, 'early offerDraw error');
      assert(
        earlyErr.type === 'error' && String(earlyErr.message || '').includes('10 手'),
        '第 10 手前发起 offerDraw 被拦截并提示至少对弈满 10 手'
      );

      // 双方交替下满 10 手不连五的合法棋子（间隔一格永不连五）
      const turnIdx = started.gameState?.currentTurnIndex ?? 0;
      const firstWs = turnIdx === 0 ? wA : wB;
      const secondWs = turnIdx === 0 ? wB : wA;
      const firstMoves = [[0, 0], [0, 2], [0, 4], [0, 6], [0, 8]];
      const secondMoves = [[1, 0], [1, 2], [1, 4], [1, 6], [1, 8]];
      for (let i = 0; i < 5; i++) {
        const [r1, c1] = firstMoves[i];
        firstWs.sendJson({ type: 'placeStone', row: r1, col: c1 });
        await secondWs.waitFor(m => m.type === 'stonePlaced' && m.row === r1 && m.col === c1, 3000, `draw move 1-${i}`);
        const [r2, c2] = secondMoves[i];
        secondWs.sendJson({ type: 'placeStone', row: r2, col: c2 });
        await firstWs.waitFor(m => m.type === 'stonePlaced' && m.row === r2 && m.col === c2, 3000, `draw move 2-${i}`);
      }

      // 满 10 手后 A 发起求和：A 收到 drawOfferSent(remainChances=2)，B 收到 drawOffered
      const sentAP = wA.waitFor(m => m.type === 'drawOfferSent', 3000, 'drawOfferSent A');
      const offeredBP = wB.waitFor(m => m.type === 'drawOffered', 3000, 'drawOffered B');
      wA.sendJson({ type: 'offerDraw' });
      const [sentA, offeredB] = await Promise.all([sentAP, offeredBP]);
      assert(
        sentA.remainChances === 2 && offeredB.fromName === u1Name,
        '满 10 手后 A 发起 offerDraw，A 收到 drawOfferSent(remainChances=2) 且 B 收到 drawOffered'
      );

      // B 拒绝求和：广播 drawDeclined(reason='rejected')，A 立刻再求被 30 秒冷却拦截
      const decAP = wA.waitFor(m => m.type === 'drawDeclined', 3000, 'drawDeclined A');
      const decBP = wB.waitFor(m => m.type === 'drawDeclined', 3000, 'drawDeclined B');
      wB.sendJson({ type: 'respondDraw', accept: false });
      const [decA, decB] = await Promise.all([decAP, decBP]);
      wA.sendJson({ type: 'offerDraw' });
      const coolErr = await wA.waitFor(m => m.type === 'error', 3000, 'offerDraw cooldown error');
      assert(
        decA.reason === 'rejected' && decB.reason === 'rejected' &&
        coolErr.type === 'error' && String(coolErr.message || '').includes('秒'),
        'B 拒绝求和广播 drawDeclined(rejected)，且 A 立刻再次求和触发 30 秒冷却拦截'
      );

      // 改由 B 发起求和，A 同意：双方收到 gameEnd(draw_agreed, winner=null, winnerColor=0) 且双方积分无变动
      const offeredAP = wA.waitFor(m => m.type === 'drawOffered', 3000, 'drawOffered A');
      wB.sendJson({ type: 'offerDraw' });
      await offeredAP;

      const endAP = wA.waitFor(m => m.type === 'gameEnd', 3000, 'draw gameEnd A');
      const endBP = wB.waitFor(m => m.type === 'gameEnd', 3000, 'draw gameEnd B');
      wA.sendJson({ type: 'respondDraw', accept: true });
      const [endA, endB] = await Promise.all([endAP, endBP]);

      const prof1After = await request('GET', '/api/profile', { headers: u1.headers });
      const prof3After = await request('GET', '/api/profile', { headers: u3.headers });
      const score1After = Number(prof1After.json?.user?.score) || 0;
      const score3After = Number(prof3After.json?.user?.score) || 0;

      assert(
        endA.reason === 'draw_agreed' && endA.winner === null && endA.winnerColor === 0 &&
        endB.reason === 'draw_agreed' && endB.winner === null && endB.winnerColor === 0 &&
        score1After === score1Before && score3After === score3Before,
        `B 发起求和且 A 同意后双方收到 gameEnd(draw_agreed, winner=null, winnerColor=0) 且积分无变动 (reason=${endA.reason}/${endB.reason}, s1=${score1Before}->${score1After}, s3=${score3Before}->${score3After})`
      );

      // 10.8 阶段 40：棋类棋谱落库与回放接口权限校验（复用 10.7 刚写入的五子棋对局）
      const matchId = endA.matchId;
      assert(
        Number.isInteger(matchId) && matchId > 0 && endB.matchId === matchId,
        '五子棋和棋 gameEnd 消息携带正整数 matchId'
      );

      const recAfterDraw = await request('GET', '/api/records', { headers: u1.headers });
      const drawRec = (recAfterDraw.json?.records || []).find(r => r.id === matchId);
      assert(
        recAfterDraw.status === 200 && !!drawRec &&
        drawRec.hasReplay === true &&
        Number(drawRec.moveCount) >= 10 &&
        drawRec.moves_json === undefined && drawRec.replay === undefined,
        'GET /api/records 该局记录包含 hasReplay=true 与 moveCount>=10 且不膨胀返回原始棋谱'
      );

      const replaySelf = await request('GET', `/api/records/${matchId}/replay`, { headers: u1.headers });
      assert(
        replaySelf.status === 200 && replaySelf.json?.ok === true &&
        Array.isArray(replaySelf.json?.match?.replay?.moves) &&
        replaySelf.json.match.replay.moves.length >= 10 &&
        replaySelf.json?.match?.replay?.boardSize === 15,
        '参战玩家 GET /api/records/:id/replay 返回 200 且含完整 15 路棋谱 (>=10 手)'
      );

      const u2Relogin = await request('POST', '/api/login', { body: { username: u2Name, password: 'pass1234' } });
      const u2NewAuth = { Authorization: `Bearer ${u2Relogin.json?.token || ''}` };
      const replayOther = await request('GET', `/api/records/${matchId}/replay`, { headers: u2NewAuth });
      assert(replayOther.status === 403, '非参战普通用户访问他人棋谱返回 403 权限拦截');

      const u4ReplayAuth = { Authorization: `Bearer ${reLogin4.json.token}` };
      try {
        await request('POST', '/api/admin/user', { headers: u4ReplayAuth, body: { username: u2Name, role: 'admin' } });
        const replayAdminDenied = await request('GET', `/api/records/${matchId}/replay`, { headers: u2NewAuth });
        assert(replayAdminDenied.status === 403, '非参战普通管理员访问他人棋谱返回 403 权限拦截');
      } finally {
        await request('POST', '/api/admin/user', { headers: u4ReplayAuth, body: { username: u2Name, role: 'user' } });
      }

      const replayAdmin = await request('GET', `/api/records/${matchId}/replay`, { headers: u4ReplayAuth });
      assert(
        replayAdmin.status === 200 && replayAdmin.json?.ok === true &&
        Array.isArray(replayAdmin.json?.match?.replay?.moves),
        '超级管理员访问任意对局 GET /api/records/:id/replay 返回 200'
      );

      if (
        fs.existsSync(path.join(ROOT, 'app', 'public', 'replay.html')) &&
        fs.existsSync(path.join(ROOT, 'app', 'public', 'js', 'replay.js'))
      ) {
        const [repHtml, repJs] = await Promise.all([
          request('GET', '/replay.html'),
          request('GET', '/js/replay.js')
        ]);
        assert(repHtml.status === 200 && repJs.status === 200, '前端棋谱复盘页面 /replay.html 与 /js/replay.js 均返回 200');
      }
    } finally {
      try { wA.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { wB.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { wA.close(); } catch (_) {}
      try { wB.close(); } catch (_) {}
    }
  }

  // 10.6 战绩按游戏筛选与参数边界回归
  {
    const recUnauth = await request('GET', '/api/records');
    assert(recUnauth.status === 401, '未登录访问 GET /api/records 返回 401');

    const [recGomoku, recInvalid, recBigLim] = await Promise.all([
      request('GET', '/api/records?game=gomoku&limit=30', { headers: u1.headers }),
      request('GET', '/api/records?game=invalid_xxx', { headers: u1.headers }),
      request('GET', '/api/records?limit=9999', { headers: u1.headers })
    ]);
    assert(
      recGomoku.status === 200 && recGomoku.json?.ok === true && recGomoku.json?.game === 'gomoku' &&
      Array.isArray(recGomoku.json?.records) && recGomoku.json.records.length >= 1 &&
      recGomoku.json.records.every(r => r.game === 'gomoku'),
      'GET /api/records?game=gomoku 仅返回五子棋战绩'
    );
    assert(
      recInvalid.status === 200 && recInvalid.json?.ok === true && recInvalid.json?.game === 'all' &&
      Array.isArray(recInvalid.json?.records),
      'GET /api/records?game=invalid_xxx 非法筛选参数安全降级返回全量战绩'
    );
    assert(
      recBigLim.status === 200 && Array.isArray(recBigLim.json?.records) && recBigLim.json.records.length <= 100,
      'GET /api/records?limit=9999 安全截断上限不超过 100'
    );
  }

  // 10.7 棋类双人并发抢同一席位防重占验证
  {
    const c1 = await connectWs('/ws/gomoku', u1.token);
    const c2 = await connectWs('/ws/gomoku', u3.token);
    try {
      c1.sendJson({ type: 'identify', playerId: `race_g1_${Date.now()}`, name: u1Name });
      c2.sendJson({ type: 'identify', playerId: `race_g2_${Date.now()}`, name: u3Name });
      await Promise.all([
        c1.waitFor(m => m.type === 'identified'),
        c2.waitFor(m => m.type === 'identified')
      ]);

      await Promise.all([
        (async () => {
          c1.sendJson({ type: 'joinRoom', roomId: 8, position: 'black' });
        })(),
        (async () => {
          c2.sendJson({ type: 'joinRoom', roomId: 8, position: 'black' });
        })()
      ]);

      const [r1, r2] = await Promise.all([
        c1.waitFor(m => m.type === 'joinedRoom' || m.type === 'error'),
        c2.waitFor(m => m.type === 'joinedRoom' || m.type === 'error')
      ]);
      const joinedCount = [r1, r2].filter(m => m.type === 'joinedRoom').length;
      const errCount = [r1, r2].filter(m => m.type === 'error').length;
      assert(joinedCount === 1 && errCount === 1, `五子棋并发抢黑棋同一席位仅 1 人成功占座 (成功=${joinedCount}, 拦截=${errCount})`);
    } finally {
      try { c1.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { c2.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { c1.close(); } catch (_) {}
      try { c2.close(); } catch (_) {}
    }
  }

  // 10.8 移动端 375px 画面与视口响应式规范校验
  {
    const [loginHtmlRes, replayHtmlRes, boardCssTxtRes] = await Promise.all([
      request('GET', '/login.html'),
      request('GET', '/replay.html'),
      request('GET', '/css/board-common.css')
    ]);
    assert(
      loginHtmlRes.status === 200 &&
      loginHtmlRes.raw.includes('<meta name="viewport"') &&
      loginHtmlRes.raw.includes('max-height: 92dvh') &&
      loginHtmlRes.raw.includes('@media (max-width: 480px)'),
      '/login.html 包含 viewport、92dvh 弹窗防截断与 480px 移动端适配规则'
    );
    assert(
      replayHtmlRes.status === 200 &&
      replayHtmlRes.raw.includes('<meta name="viewport"') &&
      replayHtmlRes.raw.includes('max-width: 920px') &&
      replayHtmlRes.raw.includes('overflow-x: hidden'),
      '/replay.html 包含 viewport 与防 375px 水平溢出规则'
    );
    assert(
      boardCssTxtRes.status === 200 &&
      boardCssTxtRes.raw.includes('.room-wrap { padding: 14px 10px; }'),
      '/css/board-common.css 包含 520px 移动端房间紧凑适配规则'
    );
    assert(
      siteUtilsAllTxt.includes('.site-stats-box { max-height:90dvh; }'),
      '/js/site-utils.js 与 /js/site-utils-extra.js 包含移动端弹窗 90dvh 防截断适配'
    );

    for (const g of ['huolong', 'gomoku', 'xiangqi', 'go']) {
      const raGame = await request('POST', '/api/roomAccess', {
        headers: u1.headers,
        body: { game: g, roomId: 1, target: 'game' }
      });
      const gamePage = await request('GET', `/${g}/game.html?roomId=1&t=${encodeURIComponent(raGame.json?.token || '')}`, { headers: u1.headers });
      assert(
        gamePage.status === 200 &&
        gamePage.raw.includes('<meta name="viewport"') &&
        gamePage.raw.includes('user-scalable=yes') &&
        gamePage.raw.includes('@media') &&
        gamePage.raw.includes('100dvh') &&
        (g !== 'huolong' || gamePage.raw.includes('pinch-zoom')),
        `/${g}/game.html 包含 viewport、允许双指缩放与 100dvh 移动端适配规则`
      );
    }
  }

  // 10.9 上线级网络安全与反外挂端到端回归
  {
    // 1) 畸形 JSON 统一返回 400 纯 JSON 且不泄露堆栈
    const badJsonRes = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: PORT,
        path: '/api/login',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': 9 }
      }, (res) => {
        let raw = '';
        res.on('data', c => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch (_) {}
          resolve({ status: res.statusCode, raw, json });
        });
      });
      req.on('error', reject);
      req.write('{bad_json');
      req.end();
    });
    assert(
      badJsonRes.status === 400 && badJsonRes.json?.ok === false && !badJsonRes.raw.includes('SyntaxError:'),
      `畸形 JSON 请求返回 400 纯 JSON 错误且不泄露堆栈 (status=${badJsonRes.status}, body=${badJsonRes.raw.slice(0, 80)})`
    );

    // 2) 短密码注册拦截
    const shortPwdReg = await request('POST', '/api/register', {
      body: { username: `sp_${Date.now().toString().slice(-6)}`, email: 'sp@test.com', password: '123' }
    });
    assert(shortPwdReg.status === 400, '短密码 (<6 位) 注册被服务端拒绝 (400)');

    // 3) 伪造图片魔数上传拦截
    const fakeImgRes = await request('POST', '/api/huolong/feedback', {
      headers: u1.headers,
      body: {
        message: '安全测试：伪造图片魔数拦截',
        images: [{ dataUrl: 'data:image/png;base64,PGh0bWw+PC9odG1sPg==' }]
      }
    });
    assert(
      fakeImgRes.status === 200 && fakeImgRes.json?.ok === true && fakeImgRes.json?.rejectedImages === 1,
      '反馈接口成功拦截伪造 PNG 魔数头的恶意内容 (rejectedImages=1)'
    );

    // 4) 跨站 Origin WebSocket 劫持 (CSWSH) 403 拦截
    const cswshBlocked = await new Promise((resolve) => {
      const wsBad = new WebSocket(`ws://127.0.0.1:${PORT}/ws/huolong?token=${encodeURIComponent(u1.token)}`, {
        perMessageDeflate: false,
        headers: { Origin: 'https://evil.attacker.example' }
      });
      wsBad.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode === 403);
        try { wsBad.terminate(); } catch (_) {}
      });
      wsBad.once('open', () => {
        resolve(false);
        try { wsBad.close(); } catch (_) {}
      });
      wsBad.once('error', () => resolve(true));
      setTimeout(() => resolve(false), 3000);
    });
    assert(cswshBlocked, '跨站恶意 Origin 发起 WS 升级被 403 拦截 (防 CSWSH)');

    // 5) 管理后台安全审计接口权限隔离与事件入库验证
    const secUnauth = await request('GET', '/api/admin/security', { headers: u1.headers });
    assert(secUnauth.status === 403, '普通用户访问 /api/admin/security 返回 403');
    const secAdminAuth = { Authorization: `Bearer ${reLogin4.json.token}` };
    const secAdmin = await request('GET', '/api/admin/security', { headers: secAdminAuth });
    assert(
      secAdmin.status === 200 && secAdmin.json?.ok === true &&
      secAdmin.json?.security?.totalEvents >= 2 &&
      Array.isArray(secAdmin.json?.security?.recentEvents) &&
      secAdmin.json.security.recentEvents.some(e => e.type === 'invalid_upload_magic'),
      '管理员 GET /api/admin/security 返回 200 且已实时记录安全/反外挂事件'
    );

    // 6) 五子棋 VIP AI 提示 3 秒冷却防刷验证
    const gm1 = await connectWs('/ws/gomoku', u1.token);
    const gm2 = await connectWs('/ws/gomoku', u3.token);
    try {
      gm1.sendJson({ type: 'identify', playerId: `sec_gm1_${Date.now()}`, name: u1Name });
      gm2.sendJson({ type: 'identify', playerId: `sec_gm2_${Date.now()}`, name: u3Name });
      await Promise.all([gm1.waitFor(m => m.type === 'identified'), gm2.waitFor(m => m.type === 'identified')]);
      gm1.sendJson({ type: 'joinRoom', roomId: 9, position: 'black' });
      gm2.sendJson({ type: 'joinRoom', roomId: 9, position: 'white' });
      await Promise.all([gm1.waitFor(m => m.type === 'joinedRoom'), gm2.waitFor(m => m.type === 'joinedRoom')]);
      gm1.sendJson({ type: 'ready' });
      gm2.sendJson({ type: 'ready' });
      await Promise.all([gm1.waitFor(m => m.type === 'gameStarted'), gm2.waitFor(m => m.type === 'gameStarted')]);

      gm1.sendJson({ type: 'requestAiHint' });
      await gm1.waitFor(m => m.type === 'aiHint', 5000);
      gm1.sendJson({ type: 'requestAiHint' });
      const hintSpamErr = await gm1.waitFor(m => m.type === 'error' && String(m.message || '').includes('冷却'), 2000);
      assert(hintSpamErr && hintSpamErr.type === 'error', '棋类连续刷 AI 提示触发 3 秒防刷算力冷却拦截');

      // NF-2：精彩对局列表与五子棋实时观战只读拦截
      const featRes = await request('GET', '/api/spectate/featured', { headers: u4.headers });
      assert(
        featRes.status === 200 && featRes.json?.ok && Array.isArray(featRes.json.matches) &&
        featRes.json.matches.some(m => m.game === 'gomoku' && m.roomId === 9),
        'GET /api/spectate/featured 正确返回正在进行的五子棋房间 9'
      );
      const specWs = await connectWs('/ws/gomoku', u4.token);
      try {
        specWs.sendJson({ type: 'identify', playerId: `spec_gm_${Date.now()}`, name: u4Name });
        await specWs.waitFor(m => m.type === 'identified');
        specWs.sendJson({ type: 'spectateRoom', roomId: 9 });
        const specOk = await specWs.waitFor(m => m.type === 'spectating', 3000);
        assert(
          specOk && specOk.roomId === 9 && specOk.gameState && specOk.gameState.isSpectator === true &&
          Array.isArray(specOk.gameState.board),
          '棋类观战 WS 成功接收公开棋盘快照（isSpectator=true）'
        );
        specWs.sendJson({ type: 'placeStone', row: 7, col: 7 });
        const specErr = await specWs.waitFor(m => m.type === 'error' && String(m.message || '').includes('观战'), 2000);
        assert(specErr && specErr.type === 'error', '棋类观战者尝试落子被服务端拦截');
      } finally {
        try { specWs.sendJson({ type: 'leaveSpectate' }); } catch (_) {}
        try { specWs.close(); } catch (_) {}
      }
    } finally {
      try { gm1.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { gm2.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { gm1.close(); } catch (_) {}
      try { gm2.close(); } catch (_) {}
    }
  }

  // NF-1：好友系统与约战接口端到端校验（含越权拦截）
  {
    const noAuthFr = await request('GET', '/api/friends');
    assert(noAuthFr.status === 401, '未登录访问 GET /api/friends 返回 401');

    const nonFriSum = await request('GET', `/api/friends/${encodeURIComponent(u4Name)}/summary`, { headers: u1.headers });
    assert(nonFriSum.status === 403, '非好友查看他人公开战绩摘要返回 403 越权拦截');

    const req1 = await request('POST', '/api/friends/request', { headers: u1.headers, body: { target: u4Name } });
    assert(req1.status === 200 && req1.json?.ok, 'POST /api/friends/request 发送好友请求成功');

    const listU4 = await request('GET', '/api/friends', { headers: u4.headers });
    assert(listU4.status === 200 && listU4.json?.pendingCount >= 1 && listU4.json.incoming.some(r => r.username === u1Name), '对方好友列表正确收到待处理请求红点');

    const accRes = await request('POST', '/api/friends/respond', { headers: u4.headers, body: { from: u1Name, action: 'accept' } });
    assert(accRes.status === 200 && accRes.json?.accepted === true, '对方同意好友请求成功');

    const friSum = await request('GET', `/api/friends/${encodeURIComponent(u4Name)}/summary`, { headers: u1.headers });
    assert(friSum.status === 200 && friSum.json?.summary && !('email' in friSum.json.summary), '好友可查看对方公开战绩摘要且无邮箱泄露');

    const rmRes = await request('POST', '/api/friends/remove', { headers: u1.headers, body: { target: u4Name } });
    assert(rmRes.status === 200 && rmRes.json?.removed === true, 'POST /api/friends/remove 删除好友成功');

    // 前端公共模块断言
    const [suRes, suExtraRes, suSocialRes] = await Promise.all([
      request('GET', '/js/site-utils.js'),
      request('GET', '/js/site-utils-extra.js'),
      request('GET', '/js/site-utils-social.js')
    ]);
    const suAll = `${suRes.raw}\n${suExtraRes.raw}\n${suSocialRes.raw}`;
    assert(
      suRes.status === 200 &&
      suExtraRes.status === 200 &&
      suSocialRes.status === 200 &&
      suAll.includes('openFriendsModal') &&
      suAll.includes('openSpectateFeaturedModal') &&
      suAll.includes('enterSpectateRoom') &&
      suAll.includes('openAvatarPickerModal') &&
      suAll.includes('openAchievementsModal'),
      '/js/site-utils.js 与 /js/site-utils-extra.js、/js/site-utils-social.js 包含好友系统、观战、头像选择与成就徽章公共入口'
    );

    // UX-3 头像接口校验（未登录 401、非法预设 400、合法保存生效）
    const avNoAuth = await request('POST', '/api/user/avatar', { body: { avatar: 'dragon' } });
    assert(avNoAuth.status === 401, '未登录修改头像返回 401');
    const avBad = await request('POST', '/api/user/avatar', { headers: u1.headers, body: { avatar: 'evil_xss' } });
    assert(avBad.status === 400, '非法头像预设被服务端白名单拦截 (400)');
    const avOk = await request('POST', '/api/user/avatar', { headers: u1.headers, body: { avatar: 'dragon' } });
    assert(avOk.status === 200 && avOk.json?.avatar === 'dragon', 'POST /api/user/avatar 合法保存成功');
    const profAv = await request('GET', '/api/profile', { headers: u1.headers });
    assert(profAv.status === 200 && profAv.json?.user?.avatar === 'dragon', 'GET /api/profile 返回已持久化头像');

    // NF-3 成就接口校验（同意好友后自动解锁「以牌会友」成就）
    const achNoAuth = await request('GET', '/api/achievements');
    assert(achNoAuth.status === 401, '未登录访问 GET /api/achievements 返回 401');
    const achOk = await request('GET', '/api/achievements', { headers: u1.headers });
    assert(
      achOk.status === 200 && achOk.json?.ok && achOk.json.total === 18 &&
      achOk.json.items.some(a => a.key === 'social_friend_1' && a.unlocked === true),
      'GET /api/achievements 返回 18 枚成就且已自动解锁 social_friend_1'
    );

    // 约战全流程回归（双账号好友互发约战 + 接受/拒绝）
    // 先重新加为好友
    const reFriendReq = await request('POST', '/api/friends/request', { headers: u1.headers, body: { target: u4Name } });
    assert(reFriendReq.status === 200 && reFriendReq.json?.ok, '约战回归：重新发送好友请求');
    const reFriendAcc = await request('POST', '/api/friends/respond', { headers: u4.headers, body: { from: u1Name, action: 'accept' } });
    assert(reFriendAcc.status === 200 && reFriendAcc.json?.accepted === true, '约战回归：重新同意好友请求');

    // 失效 Bearer + 有效 Cookie 回退测试（需目标好友 u4 在线）
    const wsU4Online = await connectWs('/ws/gomoku', u4.token);
    try {
      wsU4Online.sendJson({ type: 'identify', playerId: 'inv_u4_online', name: u4Name });
      await wsU4Online.waitFor(m => m.type === 'identified', 3000, 'u4 online identified');

      const cookieHeader = { Cookie: `site_token=${u4.token}`, Authorization: 'Bearer invalid_expired_token' };
      const battleInvite = await request('POST', '/api/friends/invite', {
        headers: u1.headers,
        body: { target: u4Name, game: 'gomoku' }
      });
      assert(
        battleInvite.status === 200 && battleInvite.json?.ok === true && !!battleInvite.json?.inviteId,
        'POST /api/friends/invite 发送好友约战成功'
      );
      // 携带失效 Bearer + 有效 Cookie，应回退到 Cookie 认证成功
      const fallbackRes = await request('POST', '/api/friends/invite/respond', {
        headers: cookieHeader,
        body: { inviteId: battleInvite.json.inviteId, accept: true }
      });
      assert(
        fallbackRes.status === 200 && fallbackRes.json?.ok === true && fallbackRes.json?.accepted === true,
        '携带失效 Bearer + 有效 Cookie 回退成功接受约战'
      );

      // 正常约战拒绝流程
      const battleInvite2 = await request('POST', '/api/friends/invite', {
        headers: u1.headers,
        body: { target: u4Name, game: 'gomoku' }
      });
      assert(
        battleInvite2.status === 200 && battleInvite2.json?.ok === true && !!battleInvite2.json?.inviteId,
        'POST /api/friends/invite 发送第二次好友约战成功'
      );
      const rejectRes = await request('POST', '/api/friends/invite/respond', {
        headers: u4.headers,
        body: { inviteId: battleInvite2.json.inviteId, accept: false }
      });
      assert(
        rejectRes.status === 200 && rejectRes.json?.ok === true && rejectRes.json?.accepted === false,
        '正常约战拒绝流程通过'
      );
    } finally {
      wsU4Online.close();
    }
  }

  console.log('\n=== 11. 登出与会话清理 ===');
  const outRes = await request('POST', '/api/logout', { headers: u1.headers });
  assert(outRes.status === 200 && outRes.json?.ok === true, 'POST /api/logout 成功');
  const afterOut = await request('GET', '/api/session', { headers: u1.headers });
  assert(afterOut.status === 401, '登出后旧 token 失效返回 401');
}

async function main() {
  const tempDb = path.join(ROOT, 'data', `verify-tmp-${Date.now()}.db`);
  const serverProc = spawn(process.execPath, [path.join(ROOT, 'app', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DB_FILE: tempDb,
      KATAGO_ENABLED: '0',
      PIKAFISH_ENABLED: '0',
      RAPFI_ENABLED: '0'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let serverErr = '';
  serverProc.stderr.on('data', (d) => { serverErr += d.toString(); });

  try {
    await waitForHealth(10000);
    await runTests(tempDb);
  } catch (e) {
    fail('测试执行异常', e.stack || e.message);
    if (serverErr) console.error('--- Server stderr ---\n' + serverErr);
  } finally {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      serverProc.once('exit', finish);
      try { serverProc.kill('SIGTERM'); } catch (_) { finish(); }
      setTimeout(() => {
        try { serverProc.kill('SIGKILL'); } catch (_) {}
        finish();
      }, 3000);
    });
    for (const f of [tempDb, `${tempDb}-wal`, `${tempDb}-shm`]) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
    }
  }

  console.log(`\n========================================`);
  console.log(`回归测试结果: 通过 ${passed} 项, 失败 ${failures} 项`);
  console.log(`========================================\n`);
  process.exit(failures > 0 ? 1 : 0);
}

main();
