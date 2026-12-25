/**
 * 五子棋规则单元测试（拆分自 test-board-rules.js）
 */
'use strict';
const assert = require('assert');
const gomoku = require('../../../games/gomoku/ai');

function run(ctx) {
  const { test } = ctx;
console.log('\n=== 五子棋规则单元测试 ===');

function createGomokuBoard() {
  return Array.from({ length: gomoku.BOARD_SIZE }, () => Array(gomoku.BOARD_SIZE).fill(0));
}

test('五子棋：横向/纵向/主对角/副对角 5 连判胜', () => {
  // 横向
  const b1 = createGomokuBoard();
  for (let c = 3; c <= 7; c++) b1[7][c] = 1;
  assert.strictEqual(gomoku.checkWin(b1, 7, 5, 1), true);

  // 纵向
  const b2 = createGomokuBoard();
  for (let r = 0; r <= 4; r++) b2[r][14] = 2;
  assert.strictEqual(gomoku.checkWin(b2, 0, 14, 2), true);

  // 主对角线
  const b3 = createGomokuBoard();
  for (let i = 0; i < 5; i++) b3[2 + i][2 + i] = 1;
  assert.strictEqual(gomoku.checkWin(b3, 6, 6, 1), true);

  // 副对角线
  const b4 = createGomokuBoard();
  for (let i = 0; i < 5; i++) b4[4 + i][10 - i] = 2;
  assert.strictEqual(gomoku.checkWin(b4, 6, 8, 2), true);
});

test('五子棋：4连、异色混连与棋盘边界不误判', () => {
  const b = createGomokuBoard();
  for (let c = 0; c < 4; c++) b[0][c] = 1;
  b[0][4] = 2; // 异色阻断
  assert.strictEqual(gomoku.checkWin(b, 0, 3, 1), false);
  assert.strictEqual(gomoku.checkWin(b, 0, 0, 1), false);
});

test('五子棋：兜底 findBestMove 优先直接成五或堵截四连', () => {
  // 己方四连直接致胜
  const bWin = createGomokuBoard();
  for (let c = 4; c <= 7; c++) bWin[7][c] = 1;
  bWin[7][3] = 2; // 堵死左端，右端 (7,8) 必须直接成五
  const winMove = gomoku.findBestMove(bWin, 1);
  assert.ok(winMove && winMove.row === 7 && winMove.col === 8, `应落子 (7,8) 直接成五，实际 ${JSON.stringify(winMove)}`);

  // 对手四连必须堵截
  const bDef = createGomokuBoard();
  for (let c = 5; c <= 8; c++) bDef[7][c] = 2;
  bDef[7][4] = 1;
  bDef[6][6] = 1;
  const defMove = gomoku.findBestMove(bDef, 1);
  assert.ok(defMove && defMove.row === 7 && defMove.col === 9, `应堵截 (7,9)，实际 ${JSON.stringify(defMove)}`);
});

// ===================== 2. 中国象棋单元测试 =====================
}

module.exports = { run };
