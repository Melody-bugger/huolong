/**
 * 全项目自动化回归测试套件
 * 覆盖：认证/账户、页面鉴权、静态资源、大厅接口、引擎配置接口、四款游戏 WebSocket 联机对局流程
 * 用法：node app/scripts/verify-all.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..', '..');
const requestedPort = process.env.VERIFY_PORT ?? process.env.PORT;
let PORT = requestedPort === undefined ? 3199 : Number(requestedPort);
let BASE = `http://127.0.0.1:${PORT}`;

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

function waitForServerPort(serverProc, timeoutMs = 10000) {
  if (PORT > 0) return Promise.resolve(PORT);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const onData = (chunk) => {
      const text = chunk.toString();
      const match = text.match(/http:\/\/localhost:(\d+)\/login\.html/);
      if (!match) return;
      PORT = Number(match[1]);
      BASE = `http://127.0.0.1:${PORT}`;
      clearInterval(timer);
      resolve(PORT);
    };
    serverProc.stdout.on('data', onData);
    const timer = setInterval(() => {
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Server port discovery timed out'));
      }
    }, 100);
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
  const shared = {
    suffix,
    u1Name: `_vt_u1_${suffix}`,
    u2Name: `_vt_u2_${suffix}`,
    u3Name: `_vt_u3_${suffix}`,
    u4Name: `_vt_u4_${suffix}`,
    u1: null, u2: null, u3: null, u4: null, reLogin4: null, siteUtilsTxtRes: null, siteUtilsAllTxt: ''
  };
  const ctx = { ROOT, PORT, ok, fail, assert, request, connectWs, registerAndLogin, tempDb, shared };
  for (const suite of ['http-and-auth.js', 'ws-games.js', 'concurrency-and-security.js']) {
    const mod = require(path.join(__dirname, 'tests', 'verify', suite));
    await mod.run(ctx);
  }
}

async function main() {
  failures = 0;
  passed = 0;
  const startedAt = Date.now();
  const tempDb = path.join(ROOT, 'data', `verify-tmp-${Date.now()}-${process.pid}.db`);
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
    await waitForServerPort(serverProc, 10000);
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

  const durationMs = Date.now() - startedAt;
  const cleaned = ![tempDb, `${tempDb}-wal`, `${tempDb}-shm`].some((f) => fs.existsSync(f));
  console.log(`\n========================================`);
  console.log(`回归测试结果: 通过 ${passed} 项 | 失败 ${failures} 项 | 端口 ${PORT} | 临时库清理 ${cleaned ? '是' : '否'} | 耗时 ${durationMs}ms`);
  console.log(`========================================\n`);
  console.log(`__VERIFY_RESULT__:${JSON.stringify({ passed, failures, durationMs, port: PORT, cleaned })}`);
  return failures > 0 ? 1 : 0;
}

function runWorkerProcess() {
  return main().then((code) => process.exit(code)).catch((err) => {
    console.error(err.stack || err.message);
    process.exit(1);
  });
}

if (process.argv.includes('--parallel')) {
  console.error('并行验证暂不可用：各套件依赖共享账号及状态，尚未完成隔离拆分。');
  process.exitCode = 1;
} else runWorkerProcess();
