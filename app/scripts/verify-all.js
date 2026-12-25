/**
 * 全项目自动化回归测试套件
 * 覆盖：认证/账户、页面鉴权、静态资源、大厅接口、引擎配置接口、四款游戏 WebSocket 联机对局流程
 * 用法：node app/scripts/verify-all.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');

const ROOT = path.join(__dirname, '..', '..');
const requestedPort = process.env.VERIFY_PORT ?? process.env.PORT;
let PORT = requestedPort === undefined ? 3199 : Number(requestedPort);
let BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
let passed = 0;
const assertionNames = [];
const assertionSites = [];
const SUITES = ['http-and-auth.js', 'ws-board', 'ws-huolong', 'concurrency-and-security.js'];

function ok(name) {
  passed++;
  assertionNames.push(name);
  const stack = new Error().stack.split('\n');
  assertionSites.push((stack[2].includes(' at assert ') ? stack[3] : stack[2]).trim());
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
  return new Promise((resolve, reject) => {
    let output = '';
    const finish = (err, port) => {
      clearTimeout(timer);
      serverProc.stdout.off('data', onData);
      serverProc.off('exit', onExit);
      serverProc.off('error', onError);
      if (err) reject(err);
      else resolve(port);
    };
    const onData = (chunk) => {
      output = (output + chunk.toString()).slice(-8192);
      const match = output.match(/http:\/\/localhost:(\d+)\/login\.html/);
      if (!match) return;
      PORT = Number(match[1]);
      BASE = `http://127.0.0.1:${PORT}`;
      finish(null, PORT);
    };
    const onExit = (code) => finish(new Error(`Server exited before reporting port: ${code}`));
    const onError = (err) => finish(err);
    const timer = setTimeout(() => finish(new Error('Server port discovery timed out')), timeoutMs);
    serverProc.stdout.on('data', onData);
    serverProc.once('exit', onExit);
    serverProc.once('error', onError);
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

async function runTests(tempDb, suite) {
  const suffix = Date.now().toString(36);
  const shared = {
    suffix,
    u1Name: `_vt_u1_${suffix}`,
    u2Name: `_vt_u2_${suffix}`,
    u3Name: `_vt_u3_${suffix}`,
    u4Name: `_vt_u4_${suffix}`,
    u1: null, u2: null, u3: null, u4: null, reLogin4: null, siteUtilsTxtRes: null, siteUtilsAllTxt: ''
  };
  const ctx = { ROOT, PORT, ok, fail, assert, request, connectWs, registerAndLogin, tempDb, shared,
    verifyPartition: suite === 'ws-board' ? 'board' : suite === 'ws-huolong' ? 'huolong' : null };
  if (suite !== SUITES[0]) {
    for (const name of ['u1', 'u2', 'u3', 'u4']) {
      const username = shared[`${name}Name`];
      shared[name] = await registerAndLogin(username, `${username}@example.com`, 'pass1234');
    }
    shared.reLogin4 = { json: { token: shared.u4.token } };
    execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-role', shared.u4Name, 'superadmin'], {
      cwd: ROOT, env: { ...process.env, DB_FILE: tempDb }, stdio: 'ignore'
    });
    const responses = await Promise.all(['/js/site-utils.js', '/js/site-utils-extra.js', '/js/site-utils-shop.js'].map(p => request('GET', p)));
    if (responses.some(r => r.status !== 200)) throw new Error('测试夹具静态资源加载失败');
    shared.siteUtilsTxtRes = responses[0];
    shared.siteUtilsAllTxt = responses.map(r => r.raw).join('\n');
  }
  const mod = require(path.join(__dirname, 'tests', 'verify', ctx.verifyPartition ? 'ws-games.js' : suite));
  await mod.run(ctx);
}

async function main(suite) {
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
    if (process.env.VERIFY_TEST_FAILURE === suite) throw new Error('测试注入失败');
    await runTests(tempDb, suite);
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
  console.log(`__VERIFY_RESULT__:${JSON.stringify({ suite, passed, failures, durationMs, port: PORT, cleaned, tempDb, assertionNames, assertionSites })}`);
  return failures > 0 || !cleaned ? 1 : 0;
}

function runWorkerProcess(suite) {
  return main(suite).then((code) => process.exit(code)).catch((err) => {
    console.error(err.stack || err.message);
    process.exit(1);
  });
}

async function runParent() {
  const start = Date.now();
  const args = process.argv.slice(2);
  const shardOption = args.indexOf('--inject-fail-shard');
  const injectShard = shardOption >= 0 ? args[shardOption + 1] : (args.includes('--inject-fail') ? SUITES[0] : null);
  if (injectShard && !SUITES.includes(injectShard)) throw new Error('未知注入分片');
  if (shardOption >= 0 && !injectShard) throw new Error('缺少注入分片');
  for (let i = 0; i < args.length; i++) {
    if (i === shardOption + 1 && shardOption >= 0) continue;
    if (!['--serial', '--parallel', '--inject-fail', '--inject-fail-shard'].includes(args[i])) throw new Error(`未知参数: ${args[i]}`);
  }
  const runSuite = (suite) => new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, '--worker', suite], {
      cwd: ROOT, env: { ...process.env, PORT: '0', VERIFY_PORT: '0', VERIFY_TEST_FAILURE: suite === injectShard ? suite : '' }, stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.on('data', data => { out += data; });
    child.stderr.on('data', data => { err += data; });
    child.on('error', error => { err += error.message; });
    child.on('close', code => {
      const match = out.match(/^__VERIFY_RESULT__:(.+)$/m);
      let result = null;
      try { if (match) result = JSON.parse(match[1]); } catch (_) {}
      resolve({ suite, code, result, out: out.replace(/^__VERIFY_RESULT__:.*\r?\n?/m, ''), err });
    });
  });
  let results;
  if (process.argv.includes('--serial')) {
    results = [];
    for (const suite of SUITES) results.push(await runSuite(suite));
  } else {
    results = await Promise.all(SUITES.map(runSuite));
  }
  for (const result of results) {
    process.stdout.write(result.out);
    if (result.err) process.stderr.write(result.err);
  }
  const passedTotal = results.reduce((sum, r) => sum + (r.result?.passed || 0), 0);
  const ports = results.map(r => r.result?.port);
  const databases = results.map(r => r.result?.tempDb);
  const failed = passedTotal !== 233 || results.some(r => r.code !== 0 || !r.result || r.result.failures || !r.result.cleaned || !(r.result.port > 0)) ||
    (!process.argv.includes('--serial') && new Set(ports).size !== SUITES.length) || new Set(databases).size !== SUITES.length;
  console.log(`__VERIFY_SUMMARY__:${JSON.stringify({ passed: passedTotal, failed, durationMs: Date.now() - start, results: results.map(({ suite, code, result }) => ({ suite, code, result })) })}`);
  process.exitCode = failed ? 1 : 0;
}

const workerIndex = process.argv.indexOf('--worker');
if (workerIndex >= 0) {
  const suite = process.argv[workerIndex + 1];
  if (!SUITES.includes(suite)) { console.error('未知验证分片'); process.exitCode = 1; }
  else runWorkerProcess(suite);
} else runParent().catch(err => { console.error(err.stack || err.message); process.exitCode = 1; });
