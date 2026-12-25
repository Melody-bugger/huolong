/**
 * 中国象棋规则单元测试（拆分自 test-board-rules.js）
 */
'use strict';
const assert = require('assert');
const xiangqi = require('../../../games/xiangqi/ai');

function run(ctx) {
  const { test } = ctx;
console.log('\n=== 中国象棋规则单元测试 ===');

function createEmptyXqBoard() {
  return Array.from({ length: 10 }, () => Array(9).fill(0));
}

test('象棋：初始棋盘 32 子完整且双方未被将军', () => {
  const b = xiangqi.createInitialBoard();
  let count = 0;
  for (let r = 0; r < 10; r++) {
    for (let c = 0; c < 9; c++) {
      if (b[r][c] !== 0) count++;
    }
  }
  assert.strictEqual(count, 32);
  assert.strictEqual(b[9][4], xiangqi.PIECES.RED_KING);
  assert.strictEqual(b[0][4], xiangqi.PIECES.BLACK_KING);
  assert.strictEqual(xiangqi.isKingInCheck(b, 1), false);
  assert.strictEqual(xiangqi.isKingInCheck(b, 2), false);
  assert.ok(xiangqi.getLegalMoves(b, 1).length > 30);
});

test('象棋：蹩马腿判定（被挡不可跳，移开可跳）', () => {
  const b = createEmptyXqBoard();
  b[9][4] = xiangqi.PIECES.RED_KING;
  b[0][3] = xiangqi.PIECES.BLACK_KING;
  b[7][4] = xiangqi.PIECES.RED_KNIGHT;
  b[6][4] = xiangqi.PIECES.RED_PAWN; // 蹩住向上马腿

  const blocked = xiangqi.getLegalMoves(b, 1).filter(m => m.fromRow === 7 && m.fromCol === 4);
  assert.ok(!blocked.some(m => m.toRow === 5 && (m.toCol === 3 || m.toCol === 5)), '马腿被蹩不应跳到第5行');

  b[6][4] = 0; // 移开马腿
  const unblocked = xiangqi.getLegalMoves(b, 1).filter(m => m.fromRow === 7 && m.fromCol === 4);
  assert.ok(unblocked.some(m => m.toRow === 5 && m.toCol === 3), '移开马腿后应可跳');
});

test('象棋：塞象眼与象不过河', () => {
  const b = createEmptyXqBoard();
  b[9][4] = xiangqi.PIECES.RED_KING;
  b[0][3] = xiangqi.PIECES.BLACK_KING;
  b[5][2] = xiangqi.PIECES.RED_BISHOP; // 河界处红相
  b[6][3] = xiangqi.PIECES.RED_PAWN; // 塞住向 (7,4) 的象眼

  const moves = xiangqi.getLegalMoves(b, 1).filter(m => m.fromRow === 5 && m.fromCol === 2);
  assert.ok(!moves.some(m => m.toRow < 5), '红相不可过河到第4行及以下');
  assert.ok(!moves.some(m => m.toRow === 7 && m.toCol === 4), '象眼被塞不可跳');
  assert.ok(moves.some(m => m.toRow === 7 && m.toCol === 0), '未塞象眼的方向应可飞');
});

test('象棋：炮隔山打子与直走不吃子', () => {
  const b = createEmptyXqBoard();
  b[9][4] = xiangqi.PIECES.RED_KING;
  b[0][3] = xiangqi.PIECES.BLACK_KING;
  b[7][1] = xiangqi.PIECES.RED_CANNON;
  b[7][4] = xiangqi.PIECES.RED_PAWN; // 炮架
  b[7][7] = xiangqi.PIECES.BLACK_ROOK; // 隔山可吃目标

  const moves = xiangqi.getLegalMoves(b, 1).filter(m => m.fromRow === 7 && m.fromCol === 1);
  assert.ok(moves.some(m => m.toRow === 7 && m.toCol === 7), '炮应可隔山打黑车');
  assert.ok(!moves.some(m => m.toRow === 7 && m.toCol === 4), '炮不能直接吃炮架');
  assert.ok(moves.some(m => m.toRow === 7 && m.toCol === 2), '炮无阻挡可平移动');
});

test('象棋：兵过河前只能前进、过河后可横走不可后退', () => {
  const b = createEmptyXqBoard();
  b[9][4] = xiangqi.PIECES.RED_KING;
  b[0][3] = xiangqi.PIECES.BLACK_KING;
  b[6][2] = xiangqi.PIECES.RED_PAWN; // 未过河
  b[4][6] = xiangqi.PIECES.RED_PAWN; // 已过河

  const m1 = xiangqi.getLegalMoves(b, 1).filter(m => m.fromRow === 6 && m.fromCol === 2);
  assert.strictEqual(m1.length, 1);
  assert.deepStrictEqual(m1[0], { fromRow: 6, fromCol: 2, toRow: 5, toCol: 2 });

  const m2 = xiangqi.getLegalMoves(b, 1).filter(m => m.fromRow === 4 && m.fromCol === 6);
  assert.strictEqual(m2.length, 3);
  assert.ok(!m2.some(m => m.toRow > 4), '兵不可后退');
});

test('象棋：严禁送将（红黑双向移开两将之间唯一阻挡形成飞将照面）', () => {
  const b = createEmptyXqBoard();
  b[9][4] = xiangqi.PIECES.RED_KING;
  b[0][4] = xiangqi.PIECES.BLACK_KING;
  b[5][4] = xiangqi.PIECES.RED_ROOK;

  const redRookMoves = xiangqi.getLegalMoves(b, 1).filter(m => m.fromRow === 5 && m.fromCol === 4);
  // 红车只能沿第4列上下移动，若横向离开第4列会造成将帅照面
  assert.ok(redRookMoves.every(m => m.toCol === 4), '红方移开将帅同列阻挡子应被飞将规则禁止');

  // 黑方视角：红帅在 row=8 且身后 row=9 有红士阻挡，黑士在 (3,4) 移开也会触发红帅向上飞将
  const b2 = createEmptyXqBoard();
  b2[8][4] = xiangqi.PIECES.RED_KING;
  b2[9][4] = xiangqi.PIECES.RED_ADVISOR;
  b2[0][4] = xiangqi.PIECES.BLACK_KING;
  b2[3][4] = xiangqi.PIECES.BLACK_ROOK;
  const blackRookMoves = xiangqi.getLegalMoves(b2, 2).filter(m => m.fromRow === 3 && m.fromCol === 4);
  assert.ok(blackRookMoves.every(m => m.toCol === 4), '黑方移开将帅同列阻挡子应被飞将规则禁止');
});

test('象棋：被将军时所有合法走法均能解除将军 & 兜底 AI', () => {
  const b = createEmptyXqBoard();
  b[9][4] = xiangqi.PIECES.RED_KING;
  b[0][3] = xiangqi.PIECES.BLACK_KING;
  b[2][4] = xiangqi.PIECES.BLACK_ROOK; // 黑车第4列直接将军

  assert.strictEqual(xiangqi.isKingInCheck(b, 1), true);
  const legal = xiangqi.getLegalMoves(b, 1);
  assert.ok(legal.length > 0);
  legal.forEach(m => {
    const nb = b.map(r => [...r]);
    nb[m.toRow][m.toCol] = nb[m.fromRow][m.fromCol];
    nb[m.fromRow][m.fromCol] = 0;
    assert.strictEqual(xiangqi.isKingInCheck(nb, 1), false, '应将走法执行后必须不再被将军');
  });

  const aiMove = xiangqi.findBestMove(xiangqi.createInitialBoard(), 1, { maxDepth: 2, timeLimitMs: 1500 });
  assert.ok(aiMove && Number.isInteger(aiMove.fromRow) && Number.isInteger(aiMove.toRow));

  const zeroTimeMove = xiangqi.findBestMove(xiangqi.createInitialBoard(), 1, { maxDepth: 2, timeLimitMs: 0 });
  assert.ok(zeroTimeMove && Number.isInteger(zeroTimeMove.fromRow) && Number.isInteger(zeroTimeMove.toRow), '极短时间限制下仍应保底返回合法走法');
});

// ===================== 3. 围棋单元测试 =====================
}

module.exports = { run };
