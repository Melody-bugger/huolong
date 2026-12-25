/**
 * 攉龙核心规则与机器人策略单元测试统一入口（薄入口）
 * 用法：
 *   node app/scripts/test-huolong-rules.js          # 运行全部模块
 *   node app/scripts/test-huolong-rules.js rules    # 仅运行文件名包含 rules 的模块
 */
'use strict';
const fs = require('fs');
const path = require('path');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  [PASS] ' + name);
}

const filterArg = (process.argv[2] || '').trim().toLowerCase();
const testsDir = path.join(__dirname, 'tests', 'huolong');
const preferredOrder = [
  'core-rules.test.js',
  'settlement.test.js',
  'ai-strategy.test.js',
  'ai-value-net.test.js',
  'anti-cheat.test.js',
  'ai-stages.test.js'
];
const allFiles = fs.existsSync(testsDir)
  ? fs.readdirSync(testsDir).filter(f => f.endsWith('.test.js') && f !== 'rules.test.js').sort()
  : [];
const ordered = [
  ...preferredOrder.filter(f => allFiles.includes(f)),
  ...allFiles.filter(f => !preferredOrder.includes(f))
].filter(f => !filterArg || f.toLowerCase().includes(filterArg));

console.log('\n=== 攉龙规则单元测试 ===');
for (const file of ordered) {
  const testModule = require(path.join(testsDir, file));
  if (typeof testModule.run === 'function') {
    console.log('\n--- 运行 ' + file + ' ---');
    testModule.run(test);
  }
}
console.log('\n攉龙规则单元测试完成: 通过 ' + passed + ' 项\n');
