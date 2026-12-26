/**
 * 真实无头 Chrome / Edge 375×812 手机竖屏画面自动化测试
 * 零新增依赖：直接使用 Node 内置 http/net/child_process 与已有 ws 库对接 Chrome DevTools Protocol (CDP)
 * 用法：node app/scripts/test-mobile-ui.js  或  npm run test:mobile
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..', '..');

function findBrowserExecutable() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe') : '',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function httpRequest(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload != null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch (_) {}
        resolve({ status: res.statusCode, raw, json });
      });
    });
    req.on('error', reject);
    if (payload != null) req.write(payload);
    req.end();
  });
}

async function waitForServer(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await httpRequest(port, 'GET', '/health');
      if (r.status === 200 && r.json?.ok) return;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('临时测试服务启动超时');
}

async function waitForCdpTarget(cdpPort, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await httpRequest(cdpPort, 'GET', '/json/list');
      if (r.status === 200 && Array.isArray(r.json)) {
        const page = r.json.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch (_) {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Chrome DevTools 调试端口连接超时');
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
    let nextId = 1;
    const pending = new Map();
    const listeners = new Map();

    ws.on('open', () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej, method });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        on(event, fn) {
          if (!listeners.has(event)) listeners.set(event, []);
          listeners.get(event).push(fn);
        },
        close() {
          try { ws.close(); } catch (_) {}
        }
      });
    });

    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(`${p.method}: ${msg.error.message}`));
        else p.res(msg.result);
      } else if (msg.method && listeners.has(msg.method)) {
        for (const fn of listeners.get(msg.method)) {
          try { fn(msg.params); } catch (_) {}
        }
      }
    });

    ws.on('error', reject);
  });
}

function cleanupFiles(paths) {
  for (const p of paths) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {}
  }
}

let passed = 0;
function check(label, cond, detail = '') {
  if (!cond) throw new Error(`${label}${detail ? ` (${detail})` : ''}`);
  passed++;
  console.log(`  [PASS] ${label}${detail ? ` (${detail})` : ''}`);
}

async function main() {
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    console.log('\n[SKIP] 未检测到本地 Chrome 或 Edge 浏览器，跳过真实手机视口画面测试。\n');
    return;
  }

  const serverPort = await getFreePort();
  const cdpPort = await getFreePort();
  const tmpDb = path.join(ROOT, 'data', `mobile-ui-tmp-${Date.now()}.db`);
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'huolong-mobile-cdp-'));

  let serverProc = null;
  let chromeProc = null;
  let cdp = null;

  try {
    console.log(`\n=== 真实 Chrome 375×812 手机竖屏画面测试 ===`);
    console.log(`浏览器: ${path.basename(browserBin)} | 测试端口: ${serverPort}`);

    serverProc = spawn(process.execPath, [path.join(ROOT, 'app', 'server.js')], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(serverPort), DB_FILE: tmpDb, LOG_LEVEL: 'error' },
      stdio: 'ignore'
    });
    await waitForServer(serverPort);

    chromeProc = spawn(browserBin, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${tmpProfile}`,
      'about:blank'
    ], { stdio: 'ignore' });

    const wsUrl = await waitForCdpTarget(cdpPort);
    cdp = await createCdpClient(wsUrl);

    const pageErrors = [];
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 375,
      height: 812,
      deviceScaleFactor: 2,
      mobile: true
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc = params?.exceptionDetails?.exception?.description || params?.exceptionDetails?.text || '未知脚本异常';
      pageErrors.push(desc);
    });

    async function evalJs(expression) {
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true
      });
      if (res.exceptionDetails) {
        throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      }
      return res.result ? res.result.value : undefined;
    }

    async function gotoPage(relUrl) {
      const target = `http://127.0.0.1:${serverPort}${relUrl}`;
      const loaded = new Promise((resolve) => {
        const timer = setTimeout(resolve, 4000);
        const handler = () => {
          clearTimeout(timer);
          resolve();
        };
        cdp.on('Page.loadEventFired', handler);
      });
      await cdp.send('Page.navigate', { url: target });
      await loaded;
      await new Promise(r => setTimeout(r, 350));
    }

    async function measureLayout(selector = null) {
      return evalJs(`(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const sw = document.documentElement.scrollWidth;
        const bw = document.body ? document.body.scrollWidth : sw;
        const el = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : 'null'};
        const rect = el ? el.getBoundingClientRect() : null;
        return {
          path: location.pathname,
          innerWidth: vw,
          innerHeight: vh,
          scrollWidth: Math.max(sw, bw),
          overflowX: Math.max(sw, bw) > vw + 1,
          rect: rect ? {
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          } : null
        };
      })()`);
    }

    // 1. 登录页
    await gotoPage('/login.html');
    const loginLayout = await measureLayout('.auth-box');
    check('登录页 /login.html 无水平溢出且登录框在视口内',
      !loginLayout.overflowX && loginLayout.rect && loginLayout.rect.left >= 0 && loginLayout.rect.right <= 376,
      `scrollWidth=${loginLayout.scrollWidth}/${loginLayout.innerWidth}, box=${loginLayout.rect?.width}x${loginLayout.rect?.height}`);

    // 注册并登录账号，注入登录态测试游戏选择弹窗及四大弹窗
    const uname = `mob_${Date.now().toString().slice(-6)}`;
    const reg = await httpRequest(serverPort, 'POST', '/api/register', {
      body: { username: uname, email: `${uname}@test.com`, password: 'pass1234' }
    });
    assert(reg.status === 200 && reg.json?.ok, `注册移动端测试账号成功 (${reg.status} ${reg.raw})`);
    const login = await httpRequest(serverPort, 'POST', '/api/login', {
      body: { username: uname, password: 'pass1234' }
    });
    assert(login.status === 200 && login.json?.ok && login.json?.token, `登录移动端测试账号成功 (${login.status})`);
    const authHeaders = { Authorization: `Bearer ${login.json.token}` };

    await evalJs(`(() => {
      const token = ${JSON.stringify(login.json.token)};
      const user = ${JSON.stringify(login.json.user)};
      sessionStorage.setItem('site_token', token);
      localStorage.setItem('site_token_persist', token);
      sessionStorage.setItem('site_user', JSON.stringify(user));
      localStorage.setItem('site_user_persist', JSON.stringify(user));
      if (typeof showGamePicker === 'function') showGamePicker(user);
    })()`);
    await new Promise(r => setTimeout(r, 300));

    const pickerLayout = await measureLayout('.picker-box');
    check('游戏选择弹窗 #gamePicker 在 375×812 完整展示且不超出视口',
      !pickerLayout.overflowX && pickerLayout.rect && pickerLayout.rect.left >= 0 && pickerLayout.rect.right <= 376 && pickerLayout.rect.bottom <= 813,
      `scrollWidth=${pickerLayout.scrollWidth}/${pickerLayout.innerWidth}, boxBottom=${pickerLayout.rect?.bottom}`);

    // 测试全站弹窗（签到 / 战绩 / 排行榜 / 主题切换）
    await evalJs('openCheckinModal()');
    await new Promise(r => setTimeout(r, 350));
    const checkinLayout = await measureLayout('.checkin-box');
    check('每日签到弹窗在 375×812 无溢出且完整可见',
      !checkinLayout.overflowX && checkinLayout.rect && checkinLayout.rect.right <= 376 && checkinLayout.rect.bottom <= 813,
      `box=${checkinLayout.rect?.width}x${checkinLayout.rect?.height}`);
    await evalJs("document.getElementById('siteCheckinOverlay')?.classList.remove('show')");

    await evalJs('openRecordsModal()');
    await new Promise(r => setTimeout(r, 350));
    const recordsLayout = await measureLayout('#siteStatsOverlay .site-stats-box');
    check('我的战绩弹窗在 375×812 无溢出且完整可见',
      !recordsLayout.overflowX && recordsLayout.rect && recordsLayout.rect.right <= 376 && recordsLayout.rect.bottom <= 813,
      `box=${recordsLayout.rect?.width}x${recordsLayout.rect?.height}`);

    await evalJs('openLeaderboardModal()');
    await new Promise(r => setTimeout(r, 350));
    const lbLayout = await measureLayout('#siteStatsOverlay .site-stats-box');
    check('积分排行榜弹窗在 375×812 无溢出且完整可见',
      !lbLayout.overflowX && lbLayout.rect && lbLayout.rect.right <= 376 && lbLayout.rect.bottom <= 813,
      `box=${lbLayout.rect?.width}x${lbLayout.rect?.height}`);
    await evalJs("document.getElementById('siteStatsOverlay')?.classList.remove('show')");

    await evalJs('openThemeModal()');
    await new Promise(r => setTimeout(r, 250));
    const themeLayout = await measureLayout('#siteThemeOverlay .site-stats-box');
    check('背景设置弹窗在 375×812 无溢出且完整可见',
      !themeLayout.overflowX && themeLayout.rect && themeLayout.rect.right <= 376 && themeLayout.rect.bottom <= 813,
      `box=${themeLayout.rect?.width}x${themeLayout.rect?.height}`);
    for (const themeMode of ['light', 'eye', 'yellow', 'dark']) {
      await evalJs(`document.querySelector('[data-theme-mode="${themeMode}"]')?.click()`);
      await new Promise(r => setTimeout(r, 150));
      const appliedTheme = await evalJs("document.documentElement.getAttribute('data-theme')");
      const themeScroll = await measureLayout('#siteThemeOverlay .site-stats-box');
      check(`移动端切换主题 ${themeMode} 生效且无溢出`,
        appliedTheme === themeMode && !themeScroll.overflowX,
        `data-theme=${appliedTheme}, scrollWidth=${themeScroll.scrollWidth}`);
    }
    await evalJs("document.getElementById('siteThemeOverlay')?.classList.remove('show')");

    // 临时提权为 superadmin 并验证管理后台 5 个 Tab 在 375×812 下的显示
    execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-role', uname, 'superadmin'], {
      cwd: ROOT,
      env: { ...process.env, DB_FILE: tmpDb },
      stdio: 'ignore'
    });
    const profRes = await httpRequest(serverPort, 'GET', '/api/profile', { headers: authHeaders });
    assert(profRes.status === 200 && profRes.json?.user?.role === 'superadmin', '移动端临时提权 superadmin 成功');
    await evalJs(`(() => {
      const u = ${JSON.stringify(profRes.json.user)};
      if (typeof setSiteUser === 'function') setSiteUser(u);
      else sessionStorage.setItem('site_user', JSON.stringify(u));
    })()`);

    for (const tab of ['users', 'stats', 'announcement', 'feedbacks', 'security']) {
      await evalJs(`openAdminModal(${JSON.stringify(tab)})`);
      await new Promise(r => setTimeout(r, 250));
      const admLayout = await measureLayout('#siteAdminOverlay .site-stats-box');
      check(`管理后台 [${tab}] 标签页在 375×812 无溢出且完整可见`,
        !admLayout.overflowX && admLayout.rect && admLayout.rect.right <= 376 && admLayout.rect.bottom <= 813,
        `box=${admLayout.rect?.width}x${admLayout.rect?.height}`);
    }
    await evalJs("document.getElementById('siteAdminOverlay')?.classList.remove('show')");

    // 2. 逐一检查四大游戏大厅、棋类规则弹窗、房间与对局页
    const gamesToCheck = [
      { game: 'huolong', label: '攉龙', hasRulesModal: false },
      { game: 'gomoku', label: '五子棋', hasRulesModal: true },
      { game: 'xiangqi', label: '中国象棋', hasRulesModal: true },
      { game: 'go', label: '围棋', hasRulesModal: true }
    ];

    for (const item of gamesToCheck) {
      const raHome = await httpRequest(serverPort, 'POST', '/api/roomAccess', {
        headers: authHeaders,
        body: { game: item.game, target: 'home' }
      });
      assert(raHome.status === 200 && raHome.json?.token, `签发 ${item.game} home 令牌`);
      await gotoPage(`/${item.game}/index.html?t=${encodeURIComponent(raHome.json.token)}`);

      // P0 硬断言 1: #roomsGrid 存在且唯一
      const roomsGridCount = await evalJs('document.querySelectorAll("#roomsGrid").length');
      check(`${item.label}大厅 #roomsGrid 存在且唯一`, roomsGridCount === 1, `count=${roomsGridCount}`);

      const homeLayout = await measureLayout('.rooms-grid');
      check(`${item.label}大厅 /${item.game}/index.html 在 375×812 无水平溢出`,
        !homeLayout.overflowX,
        `scrollWidth=${homeLayout.scrollWidth}/${homeLayout.innerWidth}`);

      // P0 硬断言 2: 等待接口返回后确认房间卡片数量 > 0
      await new Promise(r => setTimeout(r, 600));
      const cardCount = await evalJs('document.querySelectorAll("#roomsGrid .room-card, #roomsGrid .card").length');
      check(`${item.label}大厅 #roomsGrid 渲染出房间卡片`, cardCount > 0, `cards=${cardCount}`);

      // P0 硬断言 3: 4 套主题下 #lobbyMoreTrigger / .lobby-more-panel 折叠展开正常
      for (const themeMode of ['dark', 'light', 'eye', 'yellow']) {
        await evalJs(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(themeMode)})`);
        await new Promise(r => setTimeout(r, 150));
        const triggerExists = await evalJs('!!document.getElementById("lobbyMoreTrigger")');
        check(`${item.label}大厅 ${themeMode} 主题下 #lobbyMoreTrigger 存在`, triggerExists);
        // 展开更多面板
        await evalJs('toggleLobbyMorePanel()');
        await new Promise(r => setTimeout(r, 200));
        const panelVisible = await evalJs('!!document.querySelector("#lobbyMoreOverlay.show .lobby-more-panel")');
        const moreScroll = await measureLayout();
        check(`${item.label}大厅 ${themeMode} 主题下 .lobby-more-panel 展开且无溢出`,
          panelVisible && !moreScroll.overflowX && moreScroll.scrollWidth <= 376,
          `visible=${panelVisible}, scrollWidth=${moreScroll.scrollWidth}`);
        // 收起面板
        await evalJs('toggleLobbyMorePanel()');
        await new Promise(r => setTimeout(r, 150));
      }

      if (item.hasRulesModal) {
        await evalJs(`openBoardRulesModal(${JSON.stringify(item.game)})`);
        await new Promise(r => setTimeout(r, 300));
        const rulesLayout = await measureLayout('#siteRulesOverlay .site-stats-box');
        check(`${item.label}规则弹窗在 375×812 无溢出且完整可见`,
          !rulesLayout.overflowX && rulesLayout.rect && rulesLayout.rect.right <= 376 && rulesLayout.rect.bottom <= 813,
          `box=${rulesLayout.rect?.width}x${rulesLayout.rect?.height}`);
        await evalJs("document.getElementById('siteRulesOverlay')?.classList.remove('show')");
      }

      const raRoom = await httpRequest(serverPort, 'POST', '/api/roomAccess', {
        headers: authHeaders,
        body: { game: item.game, roomId: 1, target: 'room' }
      });
      await gotoPage(`/${item.game}/room.html?roomId=1&t=${encodeURIComponent(raRoom.json.token)}`);
      const roomLayout = await measureLayout();
      check(`${item.label}房间页 /${item.game}/room.html 在 375×812 无水平溢出`,
        !roomLayout.overflowX,
        `scrollWidth=${roomLayout.scrollWidth}/${roomLayout.innerWidth}`);

      const raGame = await httpRequest(serverPort, 'POST', '/api/roomAccess', {
        headers: authHeaders,
        body: { game: item.game, roomId: 1, target: 'game' }
      });
      await gotoPage(`/${item.game}/game.html?roomId=1&t=${encodeURIComponent(raGame.json.token)}`);
      const gameLayout = await measureLayout();
      check(`${item.label}对局页 /${item.game}/game.html 在 375×812 无水平溢出`,
        !gameLayout.overflowX,
        `scrollWidth=${gameLayout.scrollWidth}/${gameLayout.innerWidth}`);

      if (item.game === 'huolong') {
        // 满手牌、对手牌背和真实控制按钮，覆盖地址栏收缩、旋转和平板断点。
        await evalJs(`(() => {
          gameState.myHand = Array.from({ length: 39 }, (_, i) => ({
            id: 'viewport-' + i, suit: ['spade', 'heart', 'club'][Math.floor(i / 13)],
            value: ['2','3','4','5','6','7','8','9','10','J','Q','K','A'][i % 13]
          }));
          renderHand();
          ['top','left','right'].forEach(slot => renderOpponentCards(slot, 39));
          document.getElementById('exitGameBtn').style.display = '';
          document.getElementById('cardCounterBtn').style.display = '';
          document.getElementById('lastRoundBtn').style.display = '';
        })()`);
        const sizes = [[375,667], [390,844], [844,390], [768,1024], [820,1180],
          [1024,768], [1199,820], [820,540], [540,390], [1200,820]];
        for (const [width, height] of sizes) {
          await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
          await new Promise(r => setTimeout(r, 120));
          const state = await evalJs(`(() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const table = rect('.game-table'), top = rect('.top-area');
            const center = rect('.center-row'), bottom = rect('.bottom-area');
            const buttons = [...document.querySelectorAll('.game-controls button, .sound-toggle-btn, .game-settings-btn, .card-counter-btn')]
              .filter(b => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden');
            const visible = b => {
              const r = b.getBoundingClientRect();
              return r.top >= 0 && r.bottom <= visualViewport.height + 1 && r.left >= 0 && r.right <= innerWidth + 1;
            };
            const hit = b => {
              const r = b.getBoundingClientRect();
              return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            };
            return {
              viewport: Math.floor(visualViewport.height), cssHeight: parseFloat(document.documentElement.style.getPropertyValue('--app-dvh')),
              top: top.top, bottom: bottom.bottom, tableHeight: table.height, centerHeight: center.height,
              adjacent: top.bottom <= center.top + 1 && center.bottom <= bottom.top + 1,
              overflow: document.documentElement.scrollWidth > innerWidth + 1,
              buttons: buttons.length, visible: buttons.every(visible), hit: buttons.every(hit),
              targets: buttons.every(b => { const r = b.getBoundingClientRect(); return r.width >= 36 && r.height >= 36; }),
              meta: document.querySelector('meta[name="viewport"]').content.includes('viewport-fit=cover'),
              decoration: getComputedStyle(document.querySelector('.play-zone'), '::before').pointerEvents
            };
          })()`);
          const label = `攉龙 ${width}×${height}`;
          check(`${label} 可视高度同步且牌桌无顶底裁切`, state.cssHeight === state.viewport &&
            Math.abs(state.tableHeight - state.viewport) <= 1 && state.top >= 0 && state.bottom <= state.viewport + 1,
          JSON.stringify(state));
          check(`${label} 满手牌中区可收缩且无水平溢出`, state.centerHeight > 0 && state.adjacent && !state.overflow);
          check(`${label} 顶底按钮可命中且热区至少36px`, state.buttons >= 8 && state.visible && state.hit && state.targets,
            JSON.stringify(state));
          check(`${label} 安全区声明与装饰层不拦截点击`, state.meta && state.decoration === 'none');
        }
        // 验证各事件确实重新读取视口，而不是仅首次写入。
        const events = await evalJs(`(() => {
          const results = [];
          for (const [target, name] of [[visualViewport,'resize'], [visualViewport,'scroll'], [window,'resize'], [window,'orientationchange']]) {
            document.documentElement.style.setProperty('--app-dvh', '1px');
            target.dispatchEvent(new Event(name));
            results.push(parseInt(document.documentElement.style.getPropertyValue('--app-dvh'), 10) === Math.floor(visualViewport.height));
          }
          return results;
        })()`);
        check('攉龙可视视口与窗口四种事件均刷新高度', events.length === 4 && events.every(Boolean));
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
      }
    }

    // 3. 棋谱复盘页
    await gotoPage('/replay.html');
    const replayLayout = await measureLayout('.replay-shell');
    check('棋谱复盘页 /replay.html 在 375×812 无水平溢出',
      !replayLayout.overflowX,
      `scrollWidth=${replayLayout.scrollWidth}/${replayLayout.innerWidth}`);

    // 真实页面和脚本，棋谱响应使用固定夹具，覆盖状态桥接与切步。
    const replayFixtures = {
      gomoku: [[7, 7, 1], [7, 8, 2]],
      go: [[3, 3, 1], [3, 4, 2]],
      xiangqi: [[6, 0, 5, 0, 1], [3, 0, 4, 0, 2]],
      huolong: { initialHands: [[], [], [], []], tricks: [{ plays: [{ seat: 0, cards: [] }] }] }
    };
    cdp.on('Fetch.requestPaused', async ({ requestId, responseHeaders }) => {
      try {
        const body = await cdp.send('Fetch.getResponseBody', { requestId });
        const headers = (responseHeaders || []).filter(h => h.name.toLowerCase() !== 'content-security-policy');
        headers.push({ name: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'" });
        await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers,
          body: body.base64Encoded ? body.body : Buffer.from(body.body).toString('base64') });
      } catch (err) { pageErrors.push(String(err)); }
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*replay.html*', resourceType: 'Document', requestStage: 'Response' }] });
    const injected = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__cspViolations = [];
        document.addEventListener('securitypolicyviolation', e => window.__cspViolations.push(e.violatedDirective));
        const originalFetch = window.fetch;
        window.fetch = function(input, init) {
          const url = typeof input === 'string' ? input : input.url;
          const match = /\\/api\\/records\\/(gomoku|go|xiangqi|huolong)\\/replay/.exec(url);
          if (!match) return originalFetch.call(this, input, init);
          const fixture = ${JSON.stringify(replayFixtures)}[match[1]];
          return Promise.resolve(new Response(JSON.stringify({ ok: true, match: {
            game: match[1], roomId: 1, replay: match[1] === 'huolong' ? fixture : { moves: fixture }, players: []
          }}), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        };
      })();`
    });
    for (const game of Object.keys(replayFixtures)) {
      await gotoPage(`/replay.html?id=${game}`);
      if (game === 'huolong') {
        const state = await evalJs(`(() => {
          const root = document.getElementById('replayHuolongRoot');
          if (!root || root.classList.contains('hidden')) return null;
          document.getElementById('hlNextPlayBtn').click();
          document.getElementById('hlViewSingleBtn').click();
          return { step: window.ReplayHuolong._state.stepIdx, view: window.ReplayHuolong._state.viewMode,
            violations: window.__cspViolations };
        })()`);
        check('严格 CSP 攉龙复盘切步与视角', state && state.step === 1 && state.view === 'single' && state.violations.length === 0, JSON.stringify(state));
        continue;
      }
      const replayState = await evalJs(`(() => {
        const counter = document.getElementById('stepCounter');
        const before = counter.textContent.trim();
        document.getElementById('btnFirst').click();
        const first = counter.textContent.trim();
        document.getElementById('btnNext').click();
        const next = counter.textContent.trim();
        return { before, first, next, visible: !document.getElementById('replayControls').classList.contains('hidden'),
          canvas: !document.getElementById('replayBoard').classList.contains('hidden'), violations: window.__cspViolations };
      })()`);
      check(`${game} 棋谱复盘加载与切步`, replayState.visible && replayState.canvas &&
        replayState.before === '2 / 2' && replayState.first === '0 / 2' && replayState.next === '1 / 2' && replayState.violations.length === 0,
      JSON.stringify(replayState));
      if (game === 'gomoku') {
        const modal = await evalJs(`(() => {
          const stats = window._ensureStatsModalDom();
          stats.classList.add('show');
          stats.querySelector('.site-stats-box').click();
          const statsInner = stats.classList.contains('show');
          stats.click();
          const statsOutside = !stats.classList.contains('show');
          window.openAdminModal('users');
          const admin = document.getElementById('siteAdminOverlay');
          admin.querySelector('.site-stats-box').click();
          const adminInner = admin.classList.contains('show');
          admin.click();
          return { statsInner, statsOutside, adminInner, adminOutside: !admin.classList.contains('show') };
        })()`);
        check('严格 CSP 弹窗内点击不关闭且外部点击关闭', Object.values(modal).every(Boolean), JSON.stringify(modal));
        await new Promise(r => setTimeout(r, 150));
        const violations = await evalJs('window.__cspViolations');
        check('严格 CSP 弹窗交互无违规', violations.length === 0, JSON.stringify(violations));
      }
    }
    await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: injected.identifier });
    await cdp.send('Fetch.disable');

    check('全站移动端遍历期间无未捕获 JS 运行时异常', pageErrors.length === 0,
      pageErrors.length ? pageErrors[0] : '0 异常');

    console.log(`\n真实 Chrome 375×812 手机画面测试完成: 通过 ${passed} 项\n`);
  } finally {
    if (cdp) cdp.close();
    if (chromeProc && !chromeProc.killed) {
      try { chromeProc.kill('SIGKILL'); } catch (_) {}
    }
    if (serverProc && !serverProc.killed) {
      try { serverProc.kill('SIGTERM'); } catch (_) {}
    }
    await new Promise(r => setTimeout(r, 300));
    cleanupFiles([tmpProfile, tmpDb, `${tmpDb}-wal`, `${tmpDb}-shm`]);
  }
}

main().catch((err) => {
  console.error('\n[FAIL] 手机端画面测试失败:', err && err.message ? err.message : err);
  process.exit(1);
});
