/**
 * 围棋规则单元测试（拆分自 test-board-rules.js）
 */
'use strict';
const assert = require('assert');
const go = require('../../../games/go/ai');

function run(ctx) {
  const { test } = ctx;
console.log('\n=== 围棋规则单元测试 ===');

test('围棋：棋块连通与气数计算', () => {
  const b = go.createEmptyBoard(19);
  b[0][0] = go.BLACK; // 角上1子2气
  assert.strictEqual(go.getLiberties(b, go.getGroup(b, 0, 0)), 2);

  b[0][1] = go.BLACK; // 扩展为2子3气
  const grp = go.getGroup(b, 0, 0);
  assert.strictEqual(grp.length, 2);
  assert.strictEqual(go.getLiberties(b, grp), 3);
});

test('围棋：提子与禁着点（自杀禁止但反提合法）', () => {
  const b = go.createEmptyBoard(19);
  // 白棋在 (1,1) 被黑棋三面包围，仅剩 (0,1) 一口气
  b[1][1] = go.WHITE;
  b[1][0] = go.BLACK;
  b[1][2] = go.BLACK;
  b[2][1] = go.BLACK;
  const res = go.playMove(b, 0, 1, go.BLACK);
  assert.strictEqual(res.captured.length, 1);
  assert.strictEqual(b[1][1], go.EMPTY);

  // 此时 (1,1) 四周全是黑棋，白棋若落 (1,1) 无气且不能提黑，属于禁着点
  assert.strictEqual(go.isLegalMove(b, 1, 1, go.WHITE), false);

  // 若黑棋在角落 (0,0) 被白棋 (0,1) 仅剩 (1,0) 一口气，黑棋自杀禁着但白棋可提；若反过来构造反提：
  const bCap = go.createEmptyBoard(19);
  bCap[0][0] = go.BLACK;
  bCap[0][1] = go.WHITE;
  bCap[1][0] = go.EMPTY;
  bCap[2][0] = go.WHITE;
  bCap[1][1] = go.WHITE;
  // 白棋下 (1,0) 可直接提黑 (0,0)，即使 (1,0) 外围再被黑围也算反提合法
  bCap[1][0] = go.EMPTY;
  assert.strictEqual(go.isLegalMove(bCap, 1, 0, go.WHITE), true);
});

test('围棋：打劫（Ko）检测与禁手拦截', () => {
  const b = go.createEmptyBoard(19);
  // 构造经典劫形：黑提白在 (1,1)
  b[0][1] = go.BLACK;
  b[1][0] = go.BLACK;
  b[2][1] = go.BLACK;
  b[1][2] = go.WHITE;
  b[0][2] = go.WHITE;
  b[2][2] = go.WHITE;
  b[1][3] = go.WHITE;
  b[1][1] = go.WHITE; // 待提白子

  // 若黑先落 (1,1)？白子占着(1,1)，让黑下(1,2)先，换位置：黑在(1,2)刚被提，留空(1,2)
  const koBoard = go.createEmptyBoard(19);
  koBoard[0][1] = go.BLACK;
  koBoard[1][0] = go.BLACK;
  koBoard[2][1] = go.BLACK;
  koBoard[0][2] = go.WHITE;
  koBoard[2][2] = go.WHITE;
  koBoard[1][3] = go.WHITE;
  koBoard[1][1] = go.WHITE; // 白子在(1,1)只有一口气(1,2)

  const res = go.playMove(koBoard, 1, 2, go.BLACK);
  assert.strictEqual(res.captured.length, 1);
  assert.deepStrictEqual(res.koPoint, { row: 1, col: 1 });
  assert.strictEqual(go.isLegalMove(koBoard, 1, 1, go.WHITE, null, res.koPoint), false, '打劫点立即提回必须被拒绝');
  assert.strictEqual(go.isLegalMove(koBoard, 1, 1, go.WHITE, null, null), true, '劫材解除后可提回');
});

test('围棋：贴子数子分值判定与兜底 AI', () => {
  const empty = go.createEmptyBoard(19);
  const emptyScore = go.calculateScore(empty);
  assert.strictEqual(emptyScore.komi, 3.75);
  assert.ok(emptyScore.white > emptyScore.black, '空盘黑贴 3.75 子应白方领先');

  const bBlack = go.createEmptyBoard(19);
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      bBlack[r][c] = go.BLACK;
    }
  }
  const blackScore = go.calculateScore(bBlack);
  assert.ok(blackScore.black > blackScore.white, '黑棋占25子应明显领先白棋');

  const move = go.findBestMove(empty, go.BLACK);
  assert.ok(move && move.row >= 0 && move.row < 19 && move.col >= 0 && move.col < 19);
});

// ===================== 4. 棋类公共房间聊天（board-common handleBoardChat） =====================
}

module.exports = { run };
