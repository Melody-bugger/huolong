/**
 * 攉龙核心规则与机器人策略单元测试统一入口（薄入口）
 * 用法：
 *   node app/scripts/test-huolong-rules.js            # 默认串行运行全部模块
 *   node app/scripts/test-huolong-rules.js --parallel # 多进程并发运行全部模块
 *   node app/scripts/test-huolong-rules.js --serial   # 串行运行全部模块
 *   node app/scripts/test-huolong-rules.js settlement # 仅运行文件名包含 settlement 的模块
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const isSerial = args.includes('--serial');
const isParallel = args.includes('--parallel');
const isWorker = args.includes('--worker');
const filterArg = (args.find(a => !a.startsWith('--')) || '').trim().toLowerCase();

const testsDir = path.join(__dirname, 'tests', 'huolong');
const preferredOrder = [
  'core-rules.test.js',
  'settlement.test.js',
  'ai-strategy.test.js',
  'ai-value-net.test.js',
  'anti-cheat.test.js',
  'ai-stages-early.test.js',
  'ai-stages-recent.test.js'
];
const allFiles = fs.existsSync(testsDir)
  ? fs.readdirSync(testsDir).filter(f => f.endsWith('.test.js') && f !== 'rules.test.js').sort()
  : [];
const ordered = [
  ...preferredOrder.filter(f => allFiles.includes(f)),
  ...allFiles.filter(f => !preferredOrder.includes(f))
].filter(f => !filterArg || f.toLowerCase().includes(filterArg));

function runSerial(files) {
  let passed = 0;
  function test(name, fn) {
    fn();
    passed++;
    console.log('  [PASS] ' + name);
  }
  if (!isWorker) console.log('\n=== 攉龙规则单元测试 ===');
  for (const file of files) {
    const testModule = require(path.join(testsDir, file));
    if (typeof testModule.run === 'function') {
      if (!isWorker) console.log('\n--- 运行 ' + file + ' ---');
      testModule.run(test);
    }
  }
  if (isWorker) {
    console.log(`__SUITE_PASSED__:${passed}`);
  } else {
    console.log('\n攉龙规则单元测试完成: 通过 ' + passed + ' 项\n');
  }
}

async function runParallel(files) {
  console.log(`\n=== 攉龙规则单元测试（并发 ${files.length} 个模块）===`);
  const timedFile = 'ai-stages-early.test.js';
  const runFile = file => new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, '--worker', file], {
      cwd: process.cwd(),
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
  });
  const results = await Promise.all(files.filter(file => file !== timedFile).map(runFile));
  if (files.includes(timedFile)) results.push(await runFile(timedFile));

  let totalPassed = 0;
  let failed = 0;
  for (const r of results) {
    console.log(`\n--- 运行 ${r.file} ---`);
    if (r.cleanOut) console.log(r.cleanOut);
    if (r.code !== 0) {
      failed++;
      if (r.err) console.error(r.err);
    } else {
      totalPassed += r.count;
    }
  }
  console.log(`\n攉龙规则单元测试完成: 通过 ${totalPassed} 项\n`);
  if (failed > 0) process.exit(1);
}

if (isWorker || isSerial || !isParallel || ordered.length <= 1) {
  runSerial(ordered);
} else {
  runParallel(ordered);
}
