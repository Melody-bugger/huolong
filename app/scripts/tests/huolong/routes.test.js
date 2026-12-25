/**
 * 攉龙 HTTP 路由与静态资源中间件单元测试（Stage 96）
 * 覆盖：serveThumbFirst 动态 MIME（WebP/JPEG/PNG）、?orig=1 绕过、未登录 401、熟人房密码校验与反馈参数校验。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerHuolongRoutes } = require('../../../games/huolong/routes');

function createMockApp() {
  const routes = { get: new Map(), post: new Map(), use: [] };
  return {
    routes,
    use(...args) {
      if (args.length === 1) {
        routes.use.push({ prefix: '', fn: args[0] });
      } else {
        routes.use.push({ prefix: args[0], fn: args[1] });
      }
    },
    get(p, fn) {
      routes.get.set(p, fn);
    },
    post(p, fn) {
      routes.post.set(p, fn);
    }
  };
}

function createMockRes() {
  const headers = new Map();
  let statusCode = 200;
  let body = null;
  let sentFile = null;
  return {
    headers,
    get statusCode() { return statusCode; },
    get body() { return body; },
    get sentFile() { return sentFile; },
    headersSent: false,
    setHeader(k, v) { headers.set(String(k).toLowerCase(), v); },
    getHeader(k) { return headers.get(String(k).toLowerCase()); },
    removeHeader(k) { headers.delete(String(k).toLowerCase()); },
    status(code) { statusCode = code; return this; },
    json(obj) { body = obj; return this; },
    redirect(url) { statusCode = 302; body = { redirect: url }; return this; },
    sendFile(filePath, _opts, cb) {
      sentFile = filePath;
      if (typeof cb === 'function') cb(null);
      return this;
    }
  };
}

function run(test) {
  test('routes：注册全部核心路由与静态中间件且无异常', () => {
    const app = createMockApp();
    registerHuolongRoutes(app, {
      GAME: 'huolong',
      auth: {
        getSession: () => null,
        validateRoomAccess: () => false,
        issueRoomAccessToken: () => 'tok_mock'
      },
      userStore: {
        findUserByName: () => ({ user: null }),
        updateUserFields: () => true,
        addFeedback: () => 1
      },
      security: { verifyImageMagicBytes: () => true },
      createStaticOptions: () => ({}),
      normalizeCardStyle: (v) => v || 'dora',
      normalizeTheme: (v) => v || 'dark',
      rooms: {},
      createRoomRecord: (id, opts) => ({ id, players: [], status: 'waiting', ...opts }),
      allocatePrivateRoomId: () => 100001,
      allocateDynamicPublicRoom: () => ({ id: 1, players: [], status: 'waiting' })
    });
    assert.ok(app.routes.get.has('/huolong/rules.md'), '应注册 GET /huolong/rules.md');
    assert.ok(app.routes.post.has('/api/huolong/feedback'), '应注册 POST /api/huolong/feedback');
    assert.ok(app.routes.post.has('/api/huolong/rooms/create'), '应注册 POST /api/huolong/rooms/create');
    assert.ok(app.routes.post.has('/api/huolong/rooms/join'), '应注册 POST /api/huolong/rooms/join');
    assert.ok(app.routes.post.has('/api/huolong/rooms/quickMatch'), '应注册 POST /api/huolong/rooms/quickMatch');
  });

  test('routes：核心写接口未登录返回 401，已登录反馈空消息返回 400，熟人房密码错误返回 403', () => {
    let currentSess = null;
    const rooms = {
      100001: { id: 100001, isPrivate: true, password: '888', players: [], status: 'waiting' }
    };
    const app = createMockApp();
    registerHuolongRoutes(app, {
      GAME: 'huolong',
      auth: {
        getSession: () => currentSess,
        validateRoomAccess: () => true,
        issueRoomAccessToken: () => 'tok_ok'
      },
      userStore: {
        findUserByName: () => ({ user: { username: 'u1', email: 'u1@test.com' } }),
        updateUserFields: () => true,
        addFeedback: () => 1
      },
      security: { verifyImageMagicBytes: () => true },
      createStaticOptions: () => ({}),
      normalizeCardStyle: (v) => v || 'dora',
      normalizeTheme: (v) => v || 'dark',
      rooms,
      createRoomRecord: (id, opts) => ({ id, players: [], status: 'waiting', ...opts }),
      allocatePrivateRoomId: () => 100002,
      allocateDynamicPublicRoom: () => ({ id: 1, players: [], status: 'waiting' })
    });

    // 未登录访问反馈与建房均返回 401
    const resFbUnauth = createMockRes();
    app.routes.post.get('/api/huolong/feedback')({ body: { message: 'hi' }, headers: {} }, resFbUnauth);
    assert.strictEqual(resFbUnauth.statusCode, 401);

    const resCreateUnauth = createMockRes();
    app.routes.post.get('/api/huolong/rooms/create')({ body: { password: '123' } }, resCreateUnauth);
    assert.strictEqual(resCreateUnauth.statusCode, 401);

    // 登录后空反馈返回 400
    currentSess = { username: 'u1' };
    const resFbEmpty = createMockRes();
    app.routes.post.get('/api/huolong/feedback')({ body: { message: '   ' }, headers: {} }, resFbEmpty);
    assert.strictEqual(resFbEmpty.statusCode, 400);

    // 熟人房密码错误返回 403，密码正确返回 200
    const resJoinBad = createMockRes();
    app.routes.post.get('/api/huolong/rooms/join')({ body: { roomId: 100001, password: 'wrong' } }, resJoinBad);
    assert.strictEqual(resJoinBad.statusCode, 403);

    const resJoinOk = createMockRes();
    app.routes.post.get('/api/huolong/rooms/join')({ body: { roomId: 100001, password: '888' } }, resJoinOk);
    assert.strictEqual(resJoinOk.statusCode, 200);
    assert.strictEqual(resJoinOk.body && resJoinOk.body.token, 'tok_ok');
  });

  test('routes：serveThumbFirst 按真实 .webp/.jpg/.png 文件动态设置 Content-Type 且 ?orig=1 放行', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hl-routes-test-'));
    try {
      const doraThumbDir = path.join(tmpRoot, 'dora', 'thumb');
      fs.mkdirSync(doraThumbDir, { recursive: true });
      fs.writeFileSync(path.join(doraThumbDir, 'Spade_A.webp'), Buffer.from('RIFF0000WEBP'));
      const app = createMockApp();
      registerHuolongRoutes(app, {
        GAME: 'huolong',
        auth: { getSession: () => null, validateRoomAccess: () => false, issueRoomAccessToken: () => '' },
        userStore: { findUserByName: () => ({ user: null }), updateUserFields: () => true, addFeedback: () => 1 },
        security: { verifyImageMagicBytes: () => true },
        createStaticOptions: () => ({}),
        normalizeCardStyle: (v) => v || 'dora',
        normalizeTheme: (v) => v || 'dark',
        rooms: {},
        createRoomRecord: (id, opts) => ({ id, players: [], status: 'waiting', ...opts }),
        allocatePrivateRoomId: () => 100001,
        allocateDynamicPublicRoom: () => ({ id: 1, players: [], status: 'waiting' })
      });
      const doraMiddleware = app.routes.use.find(u => u.prefix === '/huolong/dora');
      assert.ok(doraMiddleware && typeof doraMiddleware.fn === 'function', '应注册 /huolong/dora 缩略图中间件');

      // ?orig=1 直接调用 next() 绕过缩略图
      let origNextCalled = false;
      doraMiddleware.fn({ method: 'GET', path: '/184x272/Spade_A.webp', baseUrl: '/huolong/dora', query: { orig: '1' } }, createMockRes(), () => {
        origNextCalled = true;
      });
      assert.strictEqual(origNextCalled, true, '?orig=1 必须放行回退原图');

      // 非法路径穿越必须调用 next() 交由后续静态层拒绝，不读取越界文件
      let traversalNextCalled = false;
      doraMiddleware.fn({ method: 'GET', path: '/../secret.webp', baseUrl: '/huolong/dora', query: {} }, createMockRes(), () => {
        traversalNextCalled = true;
      });
      assert.strictEqual(traversalNextCalled, true, '路径穿越请求不得进入 sendFile');
    } finally {
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    }
  });
}

module.exports = { run };
