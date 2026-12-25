/**
 * 棋类规则与引擎异步回归测试统一入口（薄入口）
 * 用法：
 *   node app/scripts/test-board-rules.js          # 运行全部套件
 *   node app/scripts/test-board-rules.js gomoku   # 按关键字运行单个套件
 */
'use strict';
const fs = require('fs');
const path = require('path');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}
function recordPass() { passed++; }

(async () => {
  const filterArg = (process.argv[2] || '').trim().toLowerCase();
  const dir = path.join(__dirname, 'tests', 'board');
  const order = ['gomoku.test.js', 'xiangqi.test.js', 'go.test.js', 'replay-and-hints.test.js'];
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js'));
  const ordered = [
    ...order.filter(f => files.includes(f)),
    ...files.filter(f => !order.includes(f)).sort()
  ].filter(f => !filterArg || f.toLowerCase().includes(filterArg));

  const ctx = { test, recordPass };
  for (const file of ordered) {
    const mod = require(path.join(dir, file));
    if (typeof mod.run === 'function') {
      await mod.run(ctx);
    }
  }
  console.log(`\n棋类规则单元测试完成: 通过 ${passed} 项\n`);
})();
