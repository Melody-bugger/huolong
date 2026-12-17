/**
 * 棋类（五子棋 / 中国象棋 / 围棋）核心规则与兜底 AI 单元测试
 * 用法：node app/scripts/test-board-rules.js
 */
const assert = require('assert');
const gomoku = require('../games/gomoku/ai');
const xiangqi = require('../games/xiangqi/ai');
const go = require('../games/go/ai');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

// ===================== 1. 五子棋单元测试 =====================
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

console.log(`\n棋类规则单元测试完成: 通过 ${passed} 项\n`);
