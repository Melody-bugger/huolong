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

// ===================== 4. 棋类公共房间聊天（board-common handleBoardChat） =====================
console.log('\n=== 棋类公共聊天限流与历史缓存单元测试 ===');
const os = require('os');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
// board-common 会间接加载 shared 并初始化 SQLite：指向临时库，避免测试触碰仓库 data/huolong.db
const tmpBoardChatDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'huolong-board-rules-'));
process.env.DB_FILE = path.join(tmpBoardChatDbDir, 'board-rules-chat.db');
const { createBoardRoomInfra } = require('../games/board-common');

function createChatHarness() {
  const infra = createBoardRoomInfra({ game: 'gomoku', maxRooms: 2 });
  const room = infra.rooms[1];
  const makeWs = (extra) => {
    const sent = [];
    return {
      readyState: WebSocket.OPEN,
      sent,
      send(raw) {
        try { sent.push(JSON.parse(raw)); } catch (_) { sent.push(raw); }
      },
      ...extra
    };
  };
  const wsP1 = makeWs({ roomId: 1, playerName: '棋手甲' });
  const wsP2 = makeWs({ roomId: 1, playerName: '棋手乙' });
  const wsSpec = makeWs({ isSpectator: true, roomId: 1, spectateRoomId: 1, playerName: '观众甲' });
  room.players = [
    { name: '棋手甲', position: 'black', ws: wsP1 },
    { name: '棋手乙', position: 'white', ws: wsP2 }
  ];
  room.spectators = [{ ws: wsSpec, name: '观众甲' }];
  return { infra, room, wsP1, wsSpec };
}

test('棋类聊天：空消息不广播，1 秒内连续发言触发 chatError 限流', () => {
  const { infra, room, wsP1, wsSpec } = createChatHarness();
  infra.handleBoardChat(wsP1, { type: 'chat', message: '  \r\n\t  ' });
  assert.ok(!Array.isArray(room.chatHistory) || room.chatHistory.length === 0, '空消息不得写入 chatHistory');
  assert.strictEqual(wsP1.sent.length, 0, '空消息不得广播给棋手');
  assert.strictEqual(wsSpec.sent.length, 0, '空消息不得广播给观战者');

  infra.handleBoardChat(wsP1, { type: 'chat', message: '你好\n世界\t！' });
  const chat1 = wsP1.sent.find(m => m.type === 'chat');
  assert.ok(chat1, '合法消息应广播给棋手');
  assert.strictEqual(chat1.role, 'player');
  assert.strictEqual(chat1.playerName, '棋手甲');
  assert.strictEqual(chat1.message, '你好 世界 ！', '换行/制表符应替换为空格并裁剪');
  assert.ok(wsSpec.sent.some(m => m.type === 'chat'), '合法消息应广播给观战者');
  assert.strictEqual(room.chatHistory.length, 1);
  assert.strictEqual(typeof room.chatHistory[0].ts, 'number');

  const beforeSpecChats = wsSpec.sent.filter(m => m.type === 'chat').length;
  infra.handleBoardChat(wsP1, { type: 'chat', message: '刷屏第二条' });
  const err = wsP1.sent.find(m => m.type === 'chatError');
  assert.ok(err && err.message === '发言过快，请稍后再试', '1 秒内连续发言应收到 chatError 限流提示');
  assert.strictEqual(wsSpec.sent.filter(m => m.type === 'chat').length, beforeSpecChats, '被限流的消息不得广播');
  assert.strictEqual(room.chatHistory.length, 1, '被限流的消息不得写入 chatHistory');
});

test('棋类聊天：观战者可发 role==="spectator" 聊天且 chatHistory 上限截断为 30 条', () => {
  const { infra, room, wsP1, wsSpec } = createChatHarness();
  infra.handleBoardChat(wsSpec, { type: 'chat', message: '观战发言' });
  const specMsg = wsP1.sent.find(m => m.type === 'chat' && m.message === '观战发言');
  assert.ok(specMsg, '观战者聊天应广播给棋手');
  assert.strictEqual(specMsg.role, 'spectator', '观战者消息 role 必须为 spectator');
  assert.strictEqual(specMsg.playerName, '观众甲');
  assert.strictEqual(room.chatHistory.length, 1);
  assert.strictEqual(room.chatHistory[0].role, 'spectator');

  for (let i = 0; i < 34; i++) {
    wsSpec._lastBoardChatAt = 0;
    infra.handleBoardChat(wsSpec, { type: 'chat', message: `观战消息 ${i}` });
  }
  assert.strictEqual(room.chatHistory.length, 30, 'chatHistory 上限应截断为 30 条');
  assert.strictEqual(room.chatHistory[0].message, '观战消息 4', '超出上限的早期消息应被 shift 移除');
  assert.strictEqual(room.chatHistory[29].message, '观战消息 33');
  assert.ok(room.chatHistory.every(e => e.role === 'spectator' && typeof e.ts === 'number'));
});

// ===================== 5. 房间自定义限时（board-common handleSetTimeControl） =====================
console.log('\n=== 棋类房间自定义限时单元测试 ===');

test('棋类限时：合法 30/0 生效、非法 999 被拒、开局后禁止修改', () => {
  const infra = createBoardRoomInfra({ game: 'gomoku', maxRooms: 2, turnTimeoutSec: 45 });
  const room = infra.rooms[1];
  const sent = [];
  const wsP1 = {
    readyState: WebSocket.OPEN,
    roomId: 1,
    playerName: '棋手甲',
    send(raw) {
      try { sent.push(JSON.parse(raw)); } catch (_) { sent.push(raw); }
    }
  };
  room.players = [{ name: '棋手甲', position: 'black', ws: wsP1, isBot: false }];

  assert.strictEqual(infra.getRoomInfo(1).turnTimeoutSec, 45, '默认应透出房间默认限时');

  infra.handleSetTimeControl(wsP1, { type: 'setTimeControl', turnTimeoutSec: 30 });
  assert.strictEqual(room.turnTimeoutSec, 30, '合法预设 30 应生效');
  assert.ok(sent.some(m => m.type === 'roomUpdate' && m.roomInfo.turnTimeoutSec === 30), '应广播 roomUpdate 同步限时');
  assert.strictEqual(infra.getRoomInfo(1).turnTimeoutSec, 30);

  infra.handleSetTimeControl(wsP1, { type: 'setTimeControl', turnTimeoutSec: 0 });
  assert.strictEqual(room.turnTimeoutSec, 0, '不限时 0 应生效');
  assert.ok(sent.some(m => m.type === 'roomUpdate' && m.roomInfo.turnTimeoutSec === 0));

  const beforeInvalid = sent.length;
  infra.handleSetTimeControl(wsP1, { type: 'setTimeControl', turnTimeoutSec: 999 });
  assert.strictEqual(room.turnTimeoutSec, 0, '非法限时不得修改房间设置');
  assert.ok(sent.slice(beforeInvalid).some(m => m.type === 'error' && m.message === '无效的限时选项'), '非法限时应返回错误');

  room.status = 'playing';
  const beforePlaying = sent.length;
  infra.handleSetTimeControl(wsP1, { type: 'setTimeControl', turnTimeoutSec: 60 });
  assert.strictEqual(room.turnTimeoutSec, 0, '开局后禁止修改限时');
  assert.ok(sent.slice(beforePlaying).some(m => m.type === 'error'), '开局后修改应返回错误');
});

// ===================== 6. 引擎胜率换算（pikafish 纯函数） =====================
console.log('\n=== 引擎胜率换算单元测试 ===');

const pikafishEngine = require('../engines/pikafish');

test('引擎胜率：pikafish score cp 300 换算在 70~76，mate 3 为 99', () => {
  const cpWinrate = pikafishEngine.scoreToWinratePct({ type: 'cp', value: 300 });
  assert.ok(cpWinrate >= 70 && cpWinrate <= 76, `cp 300 胜率应在 70~76，实际 ${cpWinrate}`);
  assert.strictEqual(pikafishEngine.scoreToWinratePct({ type: 'mate', value: 3 }), 99);
  assert.strictEqual(pikafishEngine.scoreToWinratePct({ type: 'mate', value: -3 }), 1);
  assert.strictEqual(pikafishEngine.scoreToWinratePct(null), null);
  assert.deepStrictEqual(
    pikafishEngine.parseInfoScore('info depth 12 score cp 300 nodes 100'),
    { type: 'cp', value: 300 }
  );
});

// ===================== 7. 阶段 84.1 回归：内置胜率兜底与异步竞态 =====================
console.log('\n=== 阶段 84.1 棋类内置胜率兜底与异步竞态单元测试 ===');

function scoreToWinratePct(score, scale) {
  if (!Number.isFinite(score)) return 50;
  const clamped = Math.max(-20, Math.min(20, score / scale));
  const pct = Math.round(100 / (1 + Math.exp(-clamped)));
  return Math.max(1, Math.min(99, pct));
}

test('内置 evaluateBoard 兜底胜率：空盘/初始盘面为 40~60 的 1~99 整数', () => {
  const cases = [
    ['五子棋', gomoku.evaluateBoard(createGomokuBoard(), 1, false), 4000],
    ['象棋', xiangqi.evaluateBoard(xiangqi.createInitialBoard(), 1), 300],
    ['围棋', go.evaluateBoard(go.createEmptyBoard(19), 1), 12]
  ];
  for (const [name, raw, scale] of cases) {
    const pct = scoreToWinratePct(raw, scale);
    assert.ok(Number.isInteger(pct), `${name} 胜率应为整数，实际 ${pct}`);
    assert.ok(pct >= 1 && pct <= 99, `${name} 胜率应在 1~99，实际 ${pct}`);
    assert.ok(pct >= 40 && pct <= 60, `${name} 空盘/初始盘面胜率应在 40~60，实际 ${pct}`);
  }
});

const { EventEmitter } = require('events');

(async () => {
  try {
    const gomokuIndexPath = require.resolve('../games/gomoku/index.js');
    const rapfiModulePath = require.resolve('../engines/rapfi');
    const realRapfi = require(rapfiModulePath);
    const realRapfiCache = require.cache[rapfiModulePath];
    const realGomokuCache = require.cache[gomokuIndexPath];
    let findBestMoveCalls = 0;

    require.cache[rapfiModulePath] = {
      id: rapfiModulePath,
      filename: rapfiModulePath,
      loaded: true,
      exports: {
        ...realRapfi,
        getStatus: () => ({ ok: false, reason: 'mock' }),
        findBestMove: () => {
          findBestMoveCalls++;
          return new Promise(r => setTimeout(() => r({ row: 7, col: 8 }), 120));
        }
      }
    };
    delete require.cache[gomokuIndexPath];
    let attachFn;
    try {
      attachFn = require(gomokuIndexPath).attach;
    } finally {
      if (realGomokuCache) require.cache[gomokuIndexPath] = realGomokuCache;
      else delete require.cache[gomokuIndexPath];
    }

    const fakeApp = { use() {}, get() {}, post() {} };
    const fakeAuth = {
      requireWsSession: () => ({ username: 'tester' }),
      getSession: () => ({ username: 'tester' }),
      validateRoomAccess: () => true,
      touchWsSession: () => {}
    };
    const fakeUsers = {
      userIsVip: () => true,
      adjustUserScore: () => {},
      recordMatch: () => 1
    };
    const game = attachFn(fakeApp, null, { auth: fakeAuth, users: fakeUsers, security: null });
    const room = game.rooms[1];
    const ws = new EventEmitter();
    Object.assign(ws, {
      readyState: WebSocket.OPEN,
      send() {},
      ping() {},
      terminate() {},
      roomId: null,
      playerId: null,
      playerName: null,
      currentPage: 'room'
    });

    let unhandled = null;
    const onUnhandled = (reason) => { unhandled = reason; };
    process.on('unhandledRejection', onUnhandled);

    const waitFor = (cond, timeoutMs, label) => new Promise((res, rej) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (cond()) {
          clearInterval(timer);
          res();
        } else if (Date.now() - started > timeoutMs) {
          clearInterval(timer);
          rej(new Error(`等待超时: ${label}`));
        }
      }, 20);
    });

    try {
      game.wss.emit('connection', ws, {});
      ws.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: 'black', playerId: 'p_test_1' }));
      ws.emit('message', JSON.stringify({ type: 'ready' }));
      ws.emit('message', JSON.stringify({ type: 'addBotToSeat', position: 'white' }));
      await waitFor(() => room.status === 'playing' && room.gameState && room.players.length === 2, 4000, '人机开局');
      ws.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
      await waitFor(() => findBestMoveCalls === 1, 2000, '机器人开始思考');
      room.gameState = null;
      room.status = 'waiting';
      await new Promise(r => setTimeout(r, 260));
      assert.strictEqual(unhandled, null, `不应产生未处理 Promise 拒绝: ${unhandled && unhandled.message}`);
      assert.strictEqual(room.gameState, null, '思考期间清空 gameState 后不应被重新写入');
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      if (realRapfiCache) require.cache[rapfiModulePath] = realRapfiCache;
      try { game.wss.close(); } catch (_) {}
    }
    passed++;
    console.log('  [PASS] 五子棋机器人异步思考期间清空 gameState 不抛异常、不产生未处理拒绝');
  } catch (err) {
    console.error('  [FAIL] 五子棋机器人异步竞态测试:', err && err.message ? err.message : err);
    process.exitCode = 1;
  } finally {
    try { require('../shared').users.closeStore(); } catch (_) {}
    try { fs.rmSync(tmpBoardChatDbDir, { recursive: true, force: true }); } catch (_) {}
    console.log(`\n棋类规则单元测试完成: 通过 ${passed} 项\n`);
  }
})();
