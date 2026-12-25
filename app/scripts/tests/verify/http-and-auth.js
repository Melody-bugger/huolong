/**
 * verify-all 套件 1：健康检查、账户鉴权、静态资源与引擎配置
 */
'use strict';
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

async function run(ctx) {
  const {
    ROOT, ok, fail, assert, request, registerAndLogin, tempDb, shared
  } = ctx;
  void fail;
  const { suffix, u1Name, u2Name, u3Name, u4Name } = shared;
  let { u1, u2, u3, u4, reLogin4, siteUtilsTxtRes, siteUtilsAllTxt } = shared;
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
  u1 = await registerAndLogin(u1Name, `${u1Name}@example.com`, 'pass1234');
  u2 = await registerAndLogin(u2Name, `${u2Name}@example.com`, 'pass1234');
  u3 = await registerAndLogin(u3Name, `${u3Name}@example.com`, 'pass1234');
  u4 = await registerAndLogin(u4Name, `${u4Name}@example.com`, 'pass1234');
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
  reLogin4 = await request('POST', '/api/login', { body: { username: u4Name, password: 'newpass1234' } });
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

  const [_suTxt, siteUtilsExtraTxtRes, siteUtilsShopTxtRes, hlGameJsRes, hlGameRenderJsRes] = await Promise.all([
    request('GET', '/js/site-utils.js'),
    request('GET', '/js/site-utils-extra.js'),
    request('GET', '/js/site-utils-shop.js'),
    request('GET', '/huolong/js/game.js'),
    request('GET', '/huolong/js/game-render.js')
  ]);
  siteUtilsTxtRes = _suTxt;
  siteUtilsAllTxt = `${_suTxt.raw}\n${siteUtilsExtraTxtRes.raw}\n${siteUtilsShopTxtRes.raw}`;
  const hlGameAllTxt = `${hlGameJsRes.raw}\n${hlGameRenderJsRes.raw}`;
  assert(
    _suTxt.status === 200 &&
    siteUtilsExtraTxtRes.status === 200 &&
    siteUtilsShopTxtRes.status === 200 &&
    siteUtilsAllTxt.includes('quickMatchBoardRoom') &&
    siteUtilsAllTxt.includes('setBoardRoomFilter') &&
    siteUtilsAllTxt.includes('openBoardRulesModal') &&
    siteUtilsAllTxt.includes('adminTabSecurity') &&
    siteUtilsAllTxt.includes('renderAdminSecurity') &&
    siteUtilsAllTxt.includes('data-rec-game'),
    '/js/site-utils.js 与 /js/site-utils-extra.js、/js/site-utils-shop.js 包含战绩筛选、棋类规则弹窗、安全审计面板与大厅快速开始/筛选逻辑'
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

  Object.assign(shared, { u1, u2, u3, u4, reLogin4, siteUtilsTxtRes, siteUtilsAllTxt });

}

module.exports = { run };
