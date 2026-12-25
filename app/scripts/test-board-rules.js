/**
 * 棋类规则与引擎异步回归测试统一入口（薄入口）
 * 用法：
 *   node app/scripts/test-board-rules.js          # 默认多进程并发运行全部套件
 *   node app/scripts/test-board-rules.js --serial # 串行运行全部套件
 *   node app/scripts/test-board-rules.js gomoku   # 按关键字运行单个套件
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const isSerial = args.includes('--serial');
const isWorker = args.includes('--worker');
const filterArg = (args.find(a => !a.startsWith('--')) || '').trim().toLowerCase();

const dir = path.join(__dirname, 'tests', 'board');
const order = ['gomoku.test.js', 'xiangqi.test.js', 'go.test.js', 'engine-analysis.test.js', 'engine-analysis-advanced.test.js', 'replay-core.test.js', 'hints-and-html.test.js'];
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.test.js')) : [];
const ordered = [
  ...order.filter(f => files.includes(f)),
  ...files.filter(f => !order.includes(f)).sort()
].filter(f => !filterArg || f.toLowerCase().includes(filterArg));

async function runSerial(suiteFiles) {
  let passed = 0;
  function test(name, fn) {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  }
  function recordPass() { passed++; }
  const ctx = { test, recordPass };
  for (const file of suiteFiles) {
    const mod = require(path.join(dir, file));
    if (typeof mod.run === 'function') {
      await mod.run(ctx);
    }
  }
  if (isWorker) {
    console.log(`__SUITE_PASSED__:${passed}`);
  } else {
    console.log(`\n棋类规则单元测试完成: 通过 ${passed} 项\n`);
  }
}

async function runParallel(suiteFiles) {
  console.log(`\n=== 棋类规则单元测试（并发 ${suiteFiles.length} 个套件）===`);
  const results = await Promise.all(suiteFiles.map(file => new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, '--worker', file], {
      cwd: process.cwd(),
      env: { ...process.env, PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d.toString(); });
    child.stderr.on('data', d => { err += d.toString(); });
    child.once('close', (code) => {
      const m = out.match(/__SUITE_PASSED__:(\d+)/);
      const count = m ? Number(m[1]) : 0;
      const cleanOut = out.replace(/__SUITE_PASSED__:\d+\r?\n?/g, '').trimEnd();
      resolve({ file, code, count, cleanOut, err: err.trimEnd() });
    });
  })));

  let totalPassed = 0;
  let failed = 0;
  for (const r of results) {
    if (r.cleanOut) console.log(r.cleanOut);
    if (r.code !== 0) {
      failed++;
      if (r.err) console.error(r.err);
    } else {
      totalPassed += r.count;
    }
  }
  console.log(`\n棋类规则单元测试完成: 通过 ${totalPassed} 项\n`);
  if (failed > 0) process.exit(1);
}

if (isWorker || isSerial || ordered.length <= 1) {
  runSerial(ordered);
} else {
  runParallel(ordered);
}
