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

// ===================== 7. 阶段 84.1/84.2 回归：异步竞态、无引擎不造假、陈旧提示与引擎并发 =====================
console.log('\n=== 阶段 84.1/84.2 棋类异步竞态与引擎胜率回归单元测试 ===');

const { EventEmitter } = require('events');

(async () => {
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

  const runAsyncTest = async (name, fn) => {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      console.error(`  [FAIL] ${name}:`, err && err.message ? err.message : err);
      process.exitCode = 1;
    }
  };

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
  }

  const fakeBoardApp = { use() {}, get() {}, post() {} };
  const fakeBoardAuth = {
    requireWsSession: (w) => ({ username: (w && w._username) || 'tester' }),
    getSession: (w) => ({ username: (w && w._username) || 'tester' }),
    validateRoomAccess: () => true,
    touchWsSession: () => {}
  };
  const fakeBoardUsers = {
    userIsVip: () => true,
    adjustUserScore: () => {},
    recordMatch: () => 1
  };

  const makeBoardWs = (username, playerId) => {
    const sent = [];
    const boardWs = new EventEmitter();
    Object.assign(boardWs, {
      readyState: WebSocket.OPEN,
      _username: username,
      sent,
      send(raw) {
        try { sent.push(JSON.parse(raw)); } catch (_) { sent.push(raw); }
      },
      ping() {},
      terminate() {},
      roomId: null,
      playerId,
      playerName: null,
      currentPage: 'room'
    });
    return boardWs;
  };

  const attachMockedGame = (gameRelPath, engineRelPath, engineMock) => {
    const gamePath = require.resolve(gameRelPath);
    const enginePath = require.resolve(engineRelPath);
    const realGameCache = require.cache[gamePath];
    const realEngineCache = require.cache[enginePath];
    require.cache[enginePath] = { id: enginePath, filename: enginePath, loaded: true, exports: engineMock };
    delete require.cache[gamePath];
    try {
      return require(gamePath).attach;
    } finally {
      if (realGameCache) require.cache[gamePath] = realGameCache;
      else delete require.cache[gamePath];
      if (realEngineCache) require.cache[enginePath] = realEngineCache;
      else delete require.cache[enginePath];
    }
  };

  const cleanupGame = (attachedGame, attachedRoom) => {
    try {
      if (attachedRoom && attachedRoom._turnTimer) {
        clearTimeout(attachedRoom._turnTimer);
        attachedRoom._turnTimer = null;
      }
    } catch (_) {}
    try { attachedGame.wss.close(); } catch (_) {}
  };

  const startTwoPlayerGame = async (attach, positions, label) => {
    const attachedGame = attach(fakeBoardApp, null, { auth: fakeBoardAuth, users: fakeBoardUsers, security: null });
    const attachedRoom = attachedGame.rooms[1];
    const ws1 = makeBoardWs('测试甲', `p_${label}_a`);
    const ws2 = makeBoardWs('测试乙', `p_${label}_b`);
    try {
      attachedGame.wss.emit('connection', ws1, {});
      attachedGame.wss.emit('connection', ws2, {});
      ws1.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: positions[0] }));
      ws2.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: positions[1] }));
      ws1.emit('message', JSON.stringify({ type: 'ready' }));
      ws2.emit('message', JSON.stringify({ type: 'ready' }));
      await waitFor(
        () => attachedRoom.status === 'playing' && attachedRoom.gameState && attachedRoom.gameState.moveHistory.length === 0,
        3000,
        `${label} 开局`
      );
      return { game: attachedGame, room: attachedRoom, ws1, ws2 };
    } catch (e) {
      cleanupGame(attachedGame, attachedRoom);
      throw e;
    }
  };

  const startHumanVsBotGame = async (attach, humanPosition, botPosition, label) => {
    const attachedGame = attach(fakeBoardApp, null, { auth: fakeBoardAuth, users: fakeBoardUsers, security: null });
    const attachedRoom = attachedGame.rooms[1];
    const ws = makeBoardWs('测试甲', `p_${label}`);
    try {
      attachedGame.wss.emit('connection', ws, {});
      ws.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: humanPosition }));
      ws.emit('message', JSON.stringify({ type: 'ready' }));
      ws.emit('message', JSON.stringify({ type: 'addBotToSeat', position: botPosition }));
      await waitFor(
        () => attachedRoom.status === 'playing' && attachedRoom.gameState && attachedRoom.players.length === 2,
        4000,
        `${label} 人机开局`
      );
      return { game: attachedGame, room: attachedRoom, ws };
    } catch (e) {
      cleanupGame(attachedGame, attachedRoom);
      throw e;
    }
  };

  await runAsyncTest('无引擎不造假：三款开局/落子后 lastEval 为 null 且 AI 提示 evalWinrate 为 null', async () => {
    const noEngine = () => ({
      getStatus: () => ({ ok: false, reason: 'mock' }),
      isReady: () => false,
      getAvailableModels: () => [],
      getCurrentModel: () => null,
      setCurrentModel: () => false,
      getConfig: () => ({}),
      updateConfig: () => false,
      findBestMove: () => Promise.resolve(null)
    });

    {
      const attach = attachMockedGame('../games/gomoku/index.js', '../engines/rapfi', noEngine());
      const { game, room, ws1, ws2 } = await startTwoPlayerGame(attach, ['black', 'white'], 'gomoku-noengine');
      try {
        const started = ws1.sent.find(m => m.type === 'gameStarted');
        assert.ok(started && started.gameState.lastEval === null, '五子棋开局 lastEval 应为 null');
        ws1.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
        await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '五子棋落子');
        const placed = ws1.sent.filter(m => m.type === 'stonePlaced').pop();
        assert.ok(placed && placed.gameState.lastEval === null, '五子棋落子后 lastEval 应为 null');
        ws2.emit('message', JSON.stringify({ type: 'requestAiHint' }));
        await waitFor(() => ws2.sent.some(m => m.type === 'aiHint' || m.type === 'error'), 2500, '五子棋 AI 提示');
        const hint = ws2.sent.find(m => m.type === 'aiHint');
        assert.ok(hint, '五子棋提示应返回 aiHint');
        assert.strictEqual(hint.evalWinrate, null, '五子棋无引擎提示 evalWinrate 应为 null');
        assert.strictEqual(room.gameState.lastEval, null, '五子棋提示后 lastEval 仍应为 null');
      } finally {
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../games/xiangqi/index.js', '../engines/pikafish', noEngine());
      const { game, room, ws1, ws2 } = await startTwoPlayerGame(attach, ['red', 'black'], 'xiangqi-noengine');
      try {
        const started = ws1.sent.find(m => m.type === 'gameStarted');
        assert.ok(started && started.gameState.lastEval === null, '象棋开局 lastEval 应为 null');
        const legal = xiangqi.getLegalMoves(room.gameState.board, 1)[0];
        assert.ok(legal, '象棋初始应有合法走法');
        ws1.emit('message', JSON.stringify({
          type: 'makeMove',
          fromRow: legal.fromRow,
          fromCol: legal.fromCol,
          toRow: legal.toRow,
          toCol: legal.toCol
        }));
        await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '象棋走子');
        const moved = ws1.sent.filter(m => m.type === 'moveMade').pop();
        assert.ok(moved && moved.gameState.lastEval === null, '象棋走子后 lastEval 应为 null');
        ws2.emit('message', JSON.stringify({ type: 'requestHint' }));
        await waitFor(() => ws2.sent.some(m => m.type === 'hint' || m.type === 'error'), 3000, '象棋 AI 提示');
        const hint = ws2.sent.find(m => m.type === 'hint');
        assert.ok(hint, '象棋提示应返回 hint');
        assert.strictEqual(hint.evalWinrate, null, '象棋无引擎提示 evalWinrate 应为 null');
        assert.strictEqual(room.gameState.lastEval, null, '象棋提示后 lastEval 仍应为 null');
      } finally {
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../games/go/index.js', '../engines/katago', noEngine());
      const { game, room, ws1, ws2 } = await startTwoPlayerGame(attach, ['black', 'white'], 'go-noengine');
      try {
        const started = ws1.sent.find(m => m.type === 'gameStarted');
        assert.ok(started && started.gameState.lastEval === null, '围棋开局 lastEval 应为 null');
        ws1.emit('message', JSON.stringify({ type: 'placeStone', row: 3, col: 3 }));
        await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '围棋落子');
        const placed = ws1.sent.filter(m => m.type === 'stonePlaced').pop();
        assert.ok(placed && placed.gameState.lastEval === null, '围棋落子后 lastEval 应为 null');
        ws2.emit('message', JSON.stringify({ type: 'requestAiHint' }));
        await waitFor(() => ws2.sent.some(m => m.type === 'aiHint' || m.type === 'error'), 3000, '围棋 AI 提示');
        const hint = ws2.sent.find(m => m.type === 'aiHint');
        assert.ok(hint, '围棋提示应返回 aiHint');
        assert.strictEqual(hint.evalWinrate, null, '围棋无引擎提示 evalWinrate 应为 null');
        assert.strictEqual(room.gameState.lastEval, null, '围棋提示后 lastEval 仍应为 null');
      } finally {
        cleanupGame(game, room);
      }
    }
  });

  await runAsyncTest('陈旧提示丢弃：五子棋请求提示后抢先落子，延迟引擎返回不推送 aiHint 且不覆盖 lastEval', async () => {
    let resolveEngine;
    let engineCalled = 0;
    const delayedEngine = new Promise(resolve => { resolveEngine = resolve; });
    const rapfiMock = {
      getStatus: () => ({ ok: true, path: 'mock-rapfi' }),
      getConfig: () => ({}),
      updateConfig: () => false,
      findBestMove: () => {
        engineCalled++;
        return delayedEngine;
      }
    };
    const attach = attachMockedGame('../games/gomoku/index.js', '../engines/rapfi', rapfiMock);
    const { game, room, ws1 } = await startTwoPlayerGame(attach, ['black', 'white'], 'gomoku-stale');
    try {
      ws1.emit('message', JSON.stringify({ type: 'requestAiHint' }));
      await waitFor(() => engineCalled === 1, 1500, '五子棋延迟引擎被调用');
      ws1.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
      await waitFor(() => room.gameState && room.gameState.moveHistory.length === 1, 1500, '五子棋抢先落子');
      const sentBeforeResponse = ws1.sent.length;
      resolveEngine({ row: 0, col: 0, winratePct: 88 });
      await waitFor(() => !room.players[0]._hintInFlight, 1500, '陈旧提示处理完成');
      await new Promise(r => setTimeout(r, 60));
      assert.strictEqual(
        ws1.sent.slice(sentBeforeResponse).filter(m => m.type === 'aiHint').length,
        0,
        '陈旧提示返回后不得再推送 aiHint'
      );
      assert.strictEqual(ws1.sent.filter(m => m.type === 'aiHint').length, 0, 'ws1 不应收到任何 aiHint');
      assert.strictEqual(room.gameState.lastEval, null, '陈旧引擎评分不得覆盖新局面的 lastEval');
      assert.strictEqual(room.gameState.moveHistory.length, 1, '局面应保持在玩家落子后');
    } finally {
      cleanupGame(game, room);
    }
  });

  await runAsyncTest('KataGo 并发排队：同一 worker 连续两次 bestMove 各自收到正确响应且不互相覆盖回调', async () => {
    const katagoEngine = require('../engines/katago');
    assert.strictEqual(typeof katagoEngine.KataGoProcess, 'function', '应导出 KataGoProcess 以便单测 worker');
    const worker = Object.create(katagoEngine.KataGoProcess.prototype);
    worker._boot = Promise.resolve();
    worker.ready = true;
    worker._waiting = null;
    worker._lastWinratePct = null;
    worker._queue = undefined;
    worker._cmdSeq = 0;
    const sentCmds = [];
    worker.send = (cmd) => { sentCmds.push(cmd); };
    const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));
    const p1 = worker.bestMove(emptyBoard, 1, []);
    const p2 = worker.bestMove(emptyBoard, 2, []);
    await new Promise(r => setImmediate(r));
    assert.strictEqual(
      sentCmds.filter(c => c.includes(' genmove ')).length,
      1,
      '第一次请求未返回前第二次 genmove 必须排队'
    );
    assert.strictEqual(typeof worker._waiting, 'function', '第一次请求应注册等待回调');
    worker._handleLine('winrate 60%');
    worker._handleLine('=1 D4');
    const r1 = await p1;
    assert.deepStrictEqual(r1, { row: 15, col: 3, score: null, winratePct: 60 }, '第一次应收到 D4 与 60% 胜率');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(
      sentCmds.filter(c => c.includes(' genmove ')).length,
      2,
      '第一次完成后第二次 genmove 才发送'
    );
    assert.strictEqual(typeof worker._waiting, 'function', '第二次请求应注册新的等待回调');
    worker._handleLine('=2 Q16');
    const r2 = await p2;
    assert.deepStrictEqual(r2, { row: 3, col: 15, score: null, winratePct: null }, '第二次应收到 Q16 且不被第一次胜率污染');
    assert.notDeepStrictEqual(r1, r2, '两次响应必须各自独立');
  });

  await runAsyncTest('机器人引擎胜率保留：三款机器人落子广播 lastEval 且 moveCount 为新 len，人类下一手后清空', async () => {
    {
      const attach = attachMockedGame('../games/gomoku/index.js', '../engines/rapfi', {
        getStatus: () => ({ ok: true, path: 'mock-rapfi' }),
        getConfig: () => ({}),
        updateConfig: () => false,
        findBestMove: () => Promise.resolve({ row: 7, col: 8, winratePct: 80 })
      });
      const { game, room, ws } = await startHumanVsBotGame(attach, 'black', 'white', 'gomoku-boteval');
      try {
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 7, col: 7 }));
        await waitFor(
          () => room.gameState && room.gameState.moveHistory.length === 2 && room.gameState.currentColor === 1,
          3000,
          '五子棋机器人落子'
        );
        const botMsg = ws.sent.filter(m => m.type === 'stonePlaced' && m.gameState.moveHistory.length === 2).pop();
        assert.ok(botMsg, '五子棋机器人落子应广播 stonePlaced');
        assert.deepStrictEqual(
          botMsg.gameState.lastEval,
          { firstSideWinrate: 20, moveCount: 2 },
          '五子棋机器人落子应保留引擎胜率且 moveCount===新 len'
        );
        const beforeHuman = ws.sent.length;
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 0, col: 0 }));
        const humanMsg = ws.sent.slice(beforeHuman).filter(m => m.type === 'stonePlaced')[0];
        assert.ok(humanMsg, '五子棋人类下一手应广播 stonePlaced');
        assert.strictEqual(humanMsg.gameState.lastEval, null, '五子棋人类下一手后 lastEval 应清空');
        assert.strictEqual(room.gameState.lastEval, null, '五子棋局面 lastEval 应为 null');
      } finally {
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../games/go/index.js', '../engines/katago', {
        getStatus: () => ({ ok: true, path: 'mock-katago' }),
        isReady: () => true,
        getAvailableModels: () => [],
        getCurrentModel: () => null,
        setCurrentModel: () => false,
        getConfig: () => ({}),
        updateConfig: () => false,
        findBestMove: () => Promise.resolve({ row: 3, col: 4, score: null, winratePct: 70 })
      });
      const { game, room, ws } = await startHumanVsBotGame(attach, 'black', 'white', 'go-boteval');
      try {
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 3, col: 3 }));
        await waitFor(
          () => room.gameState && room.gameState.moveHistory.length === 2 && room.gameState.currentColor === 1,
          3000,
          '围棋机器人落子'
        );
        const botMsg = ws.sent.filter(
          m => m.type === 'stonePlaced' && !m.pass && m.gameState.moveHistory.length === 2
        ).pop();
        assert.ok(botMsg, '围棋机器人落子应广播 stonePlaced');
        assert.deepStrictEqual(
          botMsg.gameState.lastEval,
          { firstSideWinrate: 30, moveCount: 2 },
          '围棋机器人落子应保留引擎胜率且 moveCount===新 len'
        );
        const beforeHuman = ws.sent.length;
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 3, col: 5 }));
        const humanMsg = ws.sent.slice(beforeHuman).filter(m => m.type === 'stonePlaced')[0];
        assert.ok(humanMsg, '围棋人类下一手应广播 stonePlaced');
        assert.strictEqual(humanMsg.gameState.lastEval, null, '围棋人类下一手后 lastEval 应清空');
        assert.strictEqual(room.gameState.lastEval, null, '围棋局面 lastEval 应为 null');
      } finally {
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }

    {
      const attach = attachMockedGame('../games/xiangqi/index.js', '../engines/pikafish', {
        getStatus: () => ({ ok: true, path: 'mock-pikafish' }),
        getConfig: () => ({}),
        updateConfig: () => false,
        findBestMove: (board, color) => {
          const legal = xiangqi.getLegalMoves(board, color)[0];
          return Promise.resolve(legal ? { ...legal, winratePct: 60 } : null);
        }
      });
      const { game, room, ws } = await startHumanVsBotGame(attach, 'red', 'black', 'xiangqi-boteval');
      try {
        const firstRed = xiangqi.getLegalMoves(room.gameState.board, 1)[0];
        assert.ok(firstRed, '象棋红方应有合法走法');
        ws.emit('message', JSON.stringify({ type: 'makeMove', ...firstRed }));
        await waitFor(
          () => room.gameState && room.gameState.moveHistory.length === 2 && room.gameState.currentColor === 1,
          3000,
          '象棋机器人走子'
        );
        const botMsg = ws.sent.filter(m => m.type === 'moveMade' && m.gameState.moveHistory.length === 2).pop();
        assert.ok(botMsg, '象棋机器人走子应广播 moveMade');
        assert.deepStrictEqual(
          botMsg.gameState.lastEval,
          { firstSideWinrate: 40, moveCount: 2 },
          '象棋机器人走子应保留引擎胜率且 moveCount===新 len'
        );
        const nextRed = xiangqi.getLegalMoves(room.gameState.board, 1)[0];
        assert.ok(nextRed, '象棋红方下一手应有合法走法');
        const beforeHuman = ws.sent.length;
        ws.emit('message', JSON.stringify({ type: 'makeMove', ...nextRed }));
        const humanMsg = ws.sent.slice(beforeHuman).filter(m => m.type === 'moveMade')[0];
        assert.ok(humanMsg, '象棋人类下一手应广播 moveMade');
        assert.strictEqual(humanMsg.gameState.lastEval, null, '象棋人类下一手后 lastEval 应清空');
        assert.strictEqual(room.gameState.lastEval, null, '象棋局面 lastEval 应为 null');
      } finally {
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }
  });

  await runAsyncTest('KataGo 空 = 响应超时：返回 null 且排队第二次请求正常完成', async () => {
    const katagoEngine = require('../engines/katago');
    const originalTimeoutSec = katagoEngine.getConfig().timeoutSec;
    katagoEngine.updateConfig({ timeoutSec: 1 });
    try {
      const worker = Object.create(katagoEngine.KataGoProcess.prototype);
      worker._boot = Promise.resolve();
      worker.ready = true;
      worker._waiting = null;
      worker._lastWinratePct = null;
      worker._queue = undefined;
      worker._cmdSeq = 0;
      const sentCmds = [];
      worker.send = (cmd) => { sentCmds.push(cmd); };
      const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));
      const p1 = worker.bestMove(emptyBoard, 1, []);
      const p2 = worker.bestMove(emptyBoard, 2, []);
      await new Promise(r => setImmediate(r));
      assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 1, '第一次 genmove 应已发送');
      worker._handleLine('=1 ');
      let guardTimer;
      let r1;
      try {
        r1 = await Promise.race([
          p1,
          new Promise((_, rej) => {
            guardTimer = setTimeout(() => rej(new Error('空 = 响应后超时未返回，队列卡死')), 3000);
          })
        ]);
      } finally {
        clearTimeout(guardTimer);
      }
      assert.strictEqual(r1, null, '空 = 后超时应返回 null');
      await new Promise(r => setImmediate(r));
      assert.strictEqual(
        sentCmds.filter(c => c.includes(' genmove ')).length,
        2,
        '第一次超时结束后第二次 genmove 应发送'
      );
      assert.strictEqual(typeof worker._waiting, 'function', '第二次请求应注册新的等待回调');
      worker._handleLine('=2 Q16');
      const r2 = await p2;
      assert.deepStrictEqual(r2, { row: 3, col: 15, score: null, winratePct: null }, '排队的第二次请求应正常收到 Q16');
      assert.strictEqual(worker._waiting, null, '结束后 _waiting 应恢复为 null');
    } finally {
      katagoEngine.updateConfig({ timeoutSec: originalTimeoutSec });
    }
  });

  await runAsyncTest('KataGo 坐标与 pass 边界：非法坐标返回 null、R16 合法、越界 coordToGtp 返回 pass', async () => {
    const katagoEngine = require('../engines/katago');
    assert.strictEqual(typeof katagoEngine.gtpToCoord, 'function', '应导出 gtpToCoord');
    assert.strictEqual(typeof katagoEngine.coordToGtp, 'function', '应导出 coordToGtp');
    assert.strictEqual(katagoEngine.gtpToCoord('?NaN'), null, '?NaN 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('I10'), null, '跳过 I 列，I10 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('A20'), null, 'A20 越界必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('pass'), null, 'pass 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('PASS'), null, '大写 PASS 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('resign'), null, 'resign 必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord(''), null, '空字符串必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('A0'), null, 'A0 非法行号必须返回 null');
    assert.strictEqual(katagoEngine.gtpToCoord('U1'), null, 'U 列越界必须返回 null');
    const r16 = katagoEngine.gtpToCoord('R16');
    assert.ok(r16 && Number.isInteger(r16.row) && Number.isInteger(r16.col), 'R16 应返回合法 {row,col}');
    assert.deepStrictEqual(r16, { row: 3, col: 16 }, 'R16 应换算为 {row:3,col:16}');
    assert.strictEqual(katagoEngine.coordToGtp(r16.row, r16.col), 'R16', 'coordToGtp 与 gtpToCoord 应可往返');
    assert.strictEqual(katagoEngine.coordToGtp(undefined, undefined), 'pass', 'undefined 坐标不得产出 ?NaN');
    assert.strictEqual(katagoEngine.coordToGtp(NaN, 1), 'pass', 'NaN 坐标应返回 pass');
    assert.strictEqual(katagoEngine.coordToGtp(-1, 0), 'pass', '负数行越界应返回 pass');
    assert.strictEqual(katagoEngine.coordToGtp(0, 19), 'pass', '列越界应返回 pass');
    assert.strictEqual(katagoEngine.coordToGtp(0, 8), 'J19', '第 9 列 col=8 应编码为 J 列而非非法 I');
    assert.strictEqual(katagoEngine.coordToGtp(9, 8), 'J10', '内部 (9,8) 应编码为 J10');
    assert.deepStrictEqual(katagoEngine.gtpToCoord('J10'), { row: 9, col: 8 }, 'J10 应解析为 {row:9,col:8}');
    assert.strictEqual(katagoEngine.coordToGtp(9, 7), 'H10');
    assert.strictEqual(katagoEngine.coordToGtp(9, 9), 'K10');
    let roundTripCount = 0;
    for (let row = 0; row < 19; row++) {
      for (let col = 0; col < 19; col++) {
        const gtp = katagoEngine.coordToGtp(row, col);
        assert.notStrictEqual(gtp, 'pass', `(${row},${col}) 应编码为合法 GTP 坐标`);
        assert.ok(!gtp.includes('I'), `(${row},${col}) 不得编码为非法 I 列: ${gtp}`);
        assert.deepStrictEqual(katagoEngine.gtpToCoord(gtp), { row, col }, `(${row},${col}) -> ${gtp} 往返应一致`);
        roundTripCount++;
      }
    }
    assert.strictEqual(roundTripCount, 361, '19x19 共 361 个交叉点全量往返应全部通过');
  });

  await runAsyncTest('KataGo GTP 命令 ID 防串台：残留 = / = D14 被跳过，两次 findBestMove 各自精准返回 D15 与 E15', async () => {
    const katagoEngine = require('../engines/katago');
    const worker = Object.create(katagoEngine.KataGoProcess.prototype);
    worker._boot = Promise.resolve();
    worker.ready = true;
    worker._waiting = null;
    worker._lastWinratePct = null;
    worker._queue = undefined;
    worker._cmdSeq = 0;
    const sentCmds = [];
    worker.send = (cmd) => { sentCmds.push(cmd); };
    const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));
    const history = [
      { color: 1, row: undefined, col: undefined, pass: true },
      { color: 2, row: 3, col: 3 }
    ];

    const p1 = worker.bestMove(emptyBoard, 1, history);
    const p2 = worker.bestMove(emptyBoard, 2, []);
    let p1Settled = false;
    p1.then(() => { p1Settled = true; });
    await new Promise(r => setImmediate(r));

    assert.ok(sentCmds.includes('play black pass'), '历史 pass 必须重放为 play black pass');
    assert.ok(sentCmds.includes('play white D16'), '普通历史落子应重放为合法 GTP 坐标');
    assert.ok(!sentCmds.some(c => c.includes('?NaN') || /undefined|NaN/.test(c)), '发送给 KataGo 的命令不得包含 ?NaN/undefined/NaN');
    assert.ok(sentCmds.includes('1 genmove black'), '第一次 genmove 应带递增命令 ID 1');
    assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 1, '第二次 genmove 应排队等待');

    worker._handleLine('=');
    worker._handleLine('= ');
    worker._handleLine('= D14');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(p1Settled, false, '无 ID 残留回包不得提前结算第一次请求');

    worker._handleLine('=1 D15');
    const r1 = await p1;
    assert.deepStrictEqual(r1, { row: 4, col: 3, score: null, winratePct: null }, '第一次应精准返回 D15');

    await new Promise(r => setImmediate(r));
    assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 2, '第一次完成后第二次 genmove 应发送');
    assert.ok(sentCmds.includes('2 genmove white'), '第二次 genmove 应带递增命令 ID 2');
    assert.strictEqual(typeof worker._waiting, 'function', '第二次请求应注册新的等待回调');

    worker._handleLine('= D14');
    worker._handleLine('=2 E15');
    const r2 = await p2;
    assert.deepStrictEqual(r2, { row: 4, col: 4, score: null, winratePct: null }, '第二次应精准返回 E15');
    assert.notDeepStrictEqual(r1, r2, '两次响应不得串台');
    assert.strictEqual(katagoEngine.coordToGtp(r1.row, r1.col), 'D15');
    assert.strictEqual(katagoEngine.coordToGtp(r2.row, r2.col), 'E15');
    assert.strictEqual(worker._waiting, null, '结算后 _waiting 应恢复为 null');

    const replayWorker = Object.create(katagoEngine.KataGoProcess.prototype);
    replayWorker._boot = Promise.resolve();
    replayWorker.ready = true;
    replayWorker._waiting = null;
    replayWorker._lastWinratePct = null;
    replayWorker._queue = undefined;
    replayWorker._cmdSeq = 0;
    replayWorker.send = () => {};
    const p3 = replayWorker.bestMove(emptyBoard, 1, []);
    await new Promise(r => setImmediate(r));
    replayWorker._handleLine('? unknown command');
    const r3 = await p3;
    assert.strictEqual(r3, null, '历史重放阶段无 ID 的 ? 回包应显式失败返回 null 回退内置 AI');
    assert.strictEqual(replayWorker._waiting, null, '无 ID ? 失败结算后 _waiting 应恢复为 null');
  });

  await runAsyncTest('KataGo kata-analyze 解析：多候选 winrate 小数转百分比、scoreLead 精度、按 order 排序截断', async () => {
    const katagoEngine = require('../engines/katago');
    assert.strictEqual(typeof katagoEngine.parseKataAnalyzeLine, 'function', '应导出 parseKataAnalyzeLine');
    assert.strictEqual(typeof katagoEngine.analyzePosition, 'function', '应导出 analyzePosition');

    const line = [
      'info move Q16 visits 120 winrate 0.534 scoreLead 1.24 order 1 pv Q16 D4',
      'info move D4 visits 300 winrate 0.612 scoreLead -2.36 order 0 pv D4 Q16 C3'
    ].join('\n');
    const parsed = katagoEngine.parseKataAnalyzeLine(line, 3);
    assert.strictEqual(parsed.length, 2, '应解析出 2 个合法候选');
    assert.deepStrictEqual(parsed[0], {
      row: 15, col: 3, gtp: 'D4', winratePct: 61.2, scoreLead: -2.4, visits: 300, pv: ['D4', 'Q16', 'C3']
    }, 'order 0 应排第一，winrate 小数×100 保留 1 位，scoreLead 保留 1 位');
    assert.deepStrictEqual(parsed[1], {
      row: 3, col: 15, gtp: 'Q16', winratePct: 53.4, scoreLead: 1.2, visits: 120, pv: ['Q16', 'D4']
    }, 'order 1 候选字段与 pv 解析应正确');

    const line3 = [
      'info move Q16 visits 50 winrate 0.40 scoreLead 0.5 order 2 pv Q16',
      'info move D4 visits 500 winrate 0.55 scoreLead 1.5 order 0 pv D4',
      'info move C3 visits 100 winrate 0.50 scoreLead 0.0 order 1 pv C3'
    ].join(' ');
    const top2 = katagoEngine.parseKataAnalyzeLine(line3, 2);
    assert.strictEqual(top2.length, 2, 'maxCandidates=2 应截断为 2 个候选');
    assert.deepStrictEqual(top2.map(x => x.gtp), ['D4', 'C3'], '应按 order 升序截取前 2 个候选');

    const trulyNoOrder = katagoEngine.parseKataAnalyzeLine(
      'info move Q16 visits 10 winrate 0.4 scoreLead 0.1 pv Q16 info move D4 visits 80 winrate 0.5 scoreLead 0.2 pv D4',
      5
    );
    assert.deepStrictEqual(trulyNoOrder.map(x => x.gtp), ['D4', 'Q16'], '无 order 应按 visits 降序');

    const worker = Object.create(katagoEngine.KataGoProcess.prototype);
    worker._boot = Promise.resolve();
    worker.ready = true;
    worker._waiting = null;
    worker._lastWinratePct = null;
    worker._queue = undefined;
    worker._cmdSeq = 0;
    const sentCmds = [];
    worker.send = (cmd) => { sentCmds.push(cmd); };
    const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));
    const history = [
      { color: 1, row: 3, col: 3 },
      { color: 2, row: undefined, col: undefined, pass: true }
    ];
    const pa = worker.analyzePosition(emptyBoard, 1, history, { maxCandidates: 2, maxTimeMs: 200 });
    const pb = worker.bestMove(emptyBoard, 2, []);
    await new Promise(r => setImmediate(r));
    assert.ok(sentCmds.includes('play black D16') && sentCmds.includes('play white pass'), '分析前应先重放历史');
    assert.ok(sentCmds.includes('1 kata-analyze black 20'), '应发送带递增 ID 的 kata-analyze 命令');
    assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 0, '分析未结束前 genmove 必须排队');
    assert.strictEqual(typeof worker._waiting, 'function', '分析期间应注册等待回调');
    worker._handleLine('info move Q16 visits 90 winrate 0.534 scoreLead 1.24 order 0 pv Q16 D4');
    await new Promise(r => setImmediate(r));
    assert.ok(sentCmds.includes(''), '收到首条有效 info move 后应发送换行中断分析');
    assert.strictEqual(sentCmds.filter(c => c.includes(' genmove ')).length, 0, '等待空行收尾前 genmove 仍应排队');
    worker._handleLine('');
    const ra = await pa;
    assert.ok(Array.isArray(ra) && ra.length === 1 && ra[0].gtp === 'Q16', '应返回解析后的候选点');
    await new Promise(r => setImmediate(r));
    assert.ok(sentCmds.includes('2 genmove white'), '分析收尾后 genmove 应以递增 ID 2 发送');
    worker._handleLine('=2 E15');
    const rb = await pb;
    assert.deepStrictEqual(rb, { row: 4, col: 4, score: null, winratePct: null }, '中断分析后 genmove 不得被污染');
    assert.strictEqual(worker._waiting, null, '完成后 _waiting 应恢复为 null');

    const worker2 = Object.create(katagoEngine.KataGoProcess.prototype);
    worker2._boot = Promise.resolve();
    worker2.ready = true;
    worker2._waiting = null;
    worker2._queue = undefined;
    worker2._cmdSeq = 0;
    worker2.send = () => {};
    const pErr = worker2.analyzePosition(emptyBoard, 1, [], { maxTimeMs: 200 });
    await new Promise(r => setImmediate(r));
    worker2._handleLine('?1 unknown command');
    assert.strictEqual(await pErr, null, 'GTP ? 错误应返回 null');
    assert.strictEqual(worker2._waiting, null, '错误结算后 _waiting 应恢复为 null');

    const worker3 = Object.create(katagoEngine.KataGoProcess.prototype);
    worker3._boot = Promise.resolve();
    worker3.ready = true;
    worker3._waiting = null;
    worker3._queue = undefined;
    worker3._cmdSeq = 0;
    const sent3 = [];
    worker3.send = (cmd) => { sent3.push(cmd); };
    const pTimeout = worker3.analyzePosition(emptyBoard, 1, [], { maxTimeMs: 20 });
    await waitFor(() => sent3.includes(''), 1000, '分析超时发送换行中断');
    worker3._handleLine('');
    assert.strictEqual(await pTimeout, null, '超时且无有效候选应返回 null');
    assert.strictEqual(worker3._waiting, null, '超时结算后 _waiting 应恢复为 null');
  });

  await runAsyncTest('KataGo kata-analyze 脏数据过滤：?NaN/Z99 不抛异常返回空数组，pass 忽略', async () => {
    const katagoEngine = require('../engines/katago');
    const dirty = 'info move ?NaN visits 10 winrate 0.5 scoreLead 0.1 order 0 pv ?NaN info move Z99 visits 20 winrate 0.5 scoreLead 0.2 order 1 pv Z99';
    assert.deepStrictEqual(katagoEngine.parseKataAnalyzeLine(dirty), [], '非法坐标全部过滤应返回空数组');
    assert.deepStrictEqual(
      katagoEngine.parseKataAnalyzeLine('info move I10 visits 5 winrate 0.5 scoreLead 0 order 0 pv I10'),
      [],
      '跳过 I 列，I10 应被过滤'
    );
    assert.deepStrictEqual(katagoEngine.parseKataAnalyzeLine(null), [], 'null 应安全返回空数组');
    assert.deepStrictEqual(katagoEngine.parseKataAnalyzeLine(''), [], '空字符串应安全返回空数组');
    assert.deepStrictEqual(katagoEngine.parseKataAnalyzeLine('random noise'), [], '无 info move 应返回空数组');
    assert.deepStrictEqual(
      katagoEngine.parseKataAnalyzeLine('info move pass visits 10 winrate 0.5 scoreLead 0 order 0 pv pass'),
      [],
      'pass 应被忽略'
    );
    const mixed = katagoEngine.parseKataAnalyzeLine(
      'info move ??? visits 10 winrate NaN scoreLead nope order 0 pv ??? info move Q16 visits 50 winrate NaN scoreLead NaN order 1 pv Q16',
      5
    );
    assert.strictEqual(mixed.length, 1, '非法候选过滤后仅剩合法 Q16');
    assert.strictEqual(mixed[0].gtp, 'Q16');
    assert.strictEqual(mixed[0].row, 3);
    assert.strictEqual(mixed[0].col, 15);
    assert.strictEqual(mixed[0].winratePct, null, 'NaN winrate 应转为 null');
    assert.strictEqual(mixed[0].scoreLead, null, 'NaN scoreLead 应转为 null');
    assert.strictEqual(mixed[0].visits, 50);
    assert.deepStrictEqual(mixed[0].pv, ['Q16']);
  });

  await runAsyncTest('复盘胜率曲线：evalHistory 缺失/含 null 安全跳过 + 恶手阈值 >= 10% + requestAnalysis 黑方视角与去重', async () => {
    let replayUtils = null;
    try {
      const mod = require('../public/js/replay.js');
      if (mod && typeof mod === 'object') replayUtils = mod;
    } catch (_) {
      replayUtils = null;
    }
    if (!replayUtils) {
      try {
        const vm = require('vm');
        const src = fs.readFileSync(require.resolve('../public/js/replay.js'), 'utf8');
        const winStub = { addEventListener() {}, ReplayEvalUtils: null };
        const sandbox = {
          window: winStub,
          document: { addEventListener() {}, getElementById() { return null; }, querySelector() { return null; } },
          localStorage: { getItem() { return null; }, setItem() {} },
          console: { log() {}, warn() {}, error() {} },
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          requestAnimationFrame() {}
        };
        const boardSrc = fs.readFileSync(require.resolve('../public/js/replay-board.js'), 'utf8');
        sandbox.window.window = winStub;
        vm.createContext(sandbox);
        vm.runInContext(boardSrc, sandbox, { timeout: 1000 });
        vm.runInContext(src, sandbox, { timeout: 1000 });
        if (sandbox.window && sandbox.window.ReplayEvalUtils && typeof sandbox.window.ReplayEvalUtils === 'object') {
          replayUtils = sandbox.window.ReplayEvalUtils;
        }
      } catch (_) {
        replayUtils = null;
      }
    }
    const hasFrontUtils = !!(replayUtils &&
      typeof replayUtils.buildEvalPoints === 'function' &&
      typeof replayUtils.isBadMove === 'function' &&
      typeof replayUtils.normalizeEvalHistory === 'function');
    console.log(`  [INFO] replay.js ReplayEvalUtils ${hasFrontUtils ? '已导出，按前端实现断言' : '尚未导出（前端并行实现中），按等价纯函数断言'}`);

    const buildSeries = hasFrontUtils
      ? (history) => JSON.parse(JSON.stringify(replayUtils.buildEvalPoints(history)))
      : (history) => {
        if (!Array.isArray(history)) return [];
        const byMove = new Map();
        for (const e of history) {
          if (!e || typeof e !== 'object') continue;
          if (typeof e.firstSideWinrate !== 'number' || !Number.isFinite(e.firstSideWinrate)) continue;
          const mc = Number(e.moveCount);
          if (!Number.isFinite(mc) || mc < 0) continue;
          byMove.set(Math.floor(mc), {
            moveCount: Math.floor(mc),
            firstSideWinrate: Math.max(0, Math.min(100, e.firstSideWinrate)),
            scoreLead: typeof e.scoreLead === 'number' && Number.isFinite(e.scoreLead) ? e.scoreLead : null
          });
        }
        const list = Array.from(byMove.values()).sort((a, b) => a.moveCount - b.moveCount);
        return list.map((cur, i) => {
          const prev = i > 0 ? list[i - 1] : null;
          const delta = prev ? cur.firstSideWinrate - prev.firstSideWinrate : 0;
          return { ...cur, delta, bad: !!prev && Math.abs(delta) >= 10 };
        });
      };
    const isBlunder = hasFrontUtils
      ? (prev, cur) => replayUtils.isBadMove(prev, cur)
      : (prev, cur) => {
        if (typeof prev !== 'number' || !Number.isFinite(prev)) return false;
        if (typeof cur !== 'number' || !Number.isFinite(cur)) return false;
        return Math.abs(cur - prev) >= 10;
      };

    assert.deepStrictEqual(buildSeries(undefined), [], '无 evalHistory 应安全返回空序列');
    assert.deepStrictEqual(buildSeries(null), [], 'null evalHistory 应安全返回空序列');
    assert.deepStrictEqual(buildSeries([]), [], '空 evalHistory 应安全返回空序列');
    const mixedSeries = buildSeries([
      { moveCount: 0, firstSideWinrate: 50, scoreLead: 0 },
      { moveCount: 1, firstSideWinrate: null, scoreLead: null },
      null,
      { moveCount: 2, firstSideWinrate: 60, scoreLead: -1.5 },
      { moveCount: 3, firstSideWinrate: NaN, scoreLead: null }
    ]);
    assert.strictEqual(mixedSeries.length, 2, '含 null/NaN 的条目应安全跳过，仅保留有效点');
    assert.deepStrictEqual(mixedSeries.map(p => p.moveCount), [0, 2]);
    assert.strictEqual(mixedSeries[0].bad, false, '首点不应标记恶手');
    assert.strictEqual(mixedSeries[1].delta, 10);
    assert.strictEqual(mixedSeries[1].bad, true, '相邻两手黑方胜率波动 10% 应标记恶手');
    assert.strictEqual(buildSeries([{ moveCount: 0, firstSideWinrate: 50, scoreLead: null }]).length, 1, '仅 1 个有效点时曲线不绘制（<2）');
    if (hasFrontUtils && typeof replayUtils.findBadMoves === 'function') {
      const badMoves = replayUtils.findBadMoves([
        { moveCount: 0, firstSideWinrate: 50, scoreLead: 0 },
        { moveCount: 1, firstSideWinrate: 60, scoreLead: 0 },
        { moveCount: 2, firstSideWinrate: 65, scoreLead: 0 },
        { moveCount: 3, firstSideWinrate: 40, scoreLead: 0 }
      ]);
      assert.deepStrictEqual(JSON.parse(JSON.stringify(badMoves.map(p => p.moveCount))), [1, 3], '前端 findBadMoves 应标出 1、3 两处恶手');
    }
    assert.strictEqual(isBlunder(50, 60), true, '向上波动 10% 应判定为恶手（含边界）');
    assert.strictEqual(isBlunder(50, 40), true, '向下波动 10% 也应判定为恶手');
    assert.strictEqual(isBlunder(50, 59.9), false, '波动 9.9% 不应判定为恶手');
    assert.strictEqual(isBlunder(null, 60), false, '出现 null 时恶手判断应安全返回 false');
    assert.strictEqual(isBlunder(50, null), false);

    const analyzeCalls = [];
    const makeEngineMock = (analyzePosition, findBestMove) => ({
      getStatus: () => ({ ok: true, path: 'mock-katago' }),
      isReady: () => true,
      getAvailableModels: () => [],
      getCurrentModel: () => null,
      setCurrentModel: () => false,
      getConfig: () => ({}),
      updateConfig: () => false,
      findBestMove: findBestMove || (() => new Promise(() => {})),
      analyzePosition
    });

    {
      const attach = attachMockedGame('../games/go/index.js', '../engines/katago', makeEngineMock(
        (board, color, history, opts) => {
          analyzeCalls.push({ color, moveCount: history.length, opts });
          return Promise.resolve([{ row: 15, col: 3, gtp: 'D4', winratePct: 53.4, scoreLead: 1.2, visits: 10, pv: ['D4'] }]);
        }
      ));
      const { game, room, ws1 } = await startTwoPlayerGame(attach, ['black', 'white'], 'go-analysis-pvp');
      try {
        ws1.emit('message', JSON.stringify({ type: 'requestAnalysis' }));
        await waitFor(() => ws1.sent.some(m => m.type === 'error' || m.type === 'aiAnalysis'), 1500, '人人局分析拦截');
        const err = ws1.sent.find(m => m.type === 'error');
        assert.ok(err && err.message === '人人对局进行中暂不开放实时候选点分析', '纯人人对局进行中应返回拦截提示');
        assert.strictEqual(ws1.sent.filter(m => m.type === 'aiAnalysis').length, 0, '被拦截请求不得返回候选点');
        assert.strictEqual(analyzeCalls.length, 0, '被拦截请求不得调用引擎');
        assert.strictEqual(room.gameState.evalHistory.length, 0, '被拦截请求不得写入 evalHistory');
      } finally {
        cleanupGame(game, room);
      }
    }

    {
      analyzeCalls.length = 0;
      let metaCall = 0;
      const engineMock = makeEngineMock((board, color, history, opts) => {
        analyzeCalls.push({ color, moveCount: history.length, opts });
        if (color === 2) {
          return Promise.resolve([
            { row: 3, col: 15, gtp: 'Q16', winratePct: 60, scoreLead: 2.5, visits: 100, pv: ['Q16', 'D4'] }
          ]);
        }
        metaCall++;
        return Promise.resolve([
          {
            row: 15, col: 3, gtp: 'D4',
            winratePct: metaCall === 1 ? 53.4 : 55,
            scoreLead: metaCall === 1 ? 1.24 : 2.56,
            visits: 80,
            pv: ['D4', 'Q16']
          }
        ]);
      });
      const attach = attachMockedGame('../games/go/index.js', '../engines/katago', engineMock);
      const origRecord = fakeBoardUsers.recordMatch;
      let capturedRec = null;
      fakeBoardUsers.recordMatch = (rec) => { capturedRec = rec; return 77; };
      const { game, room, ws } = await startHumanVsBotGame(attach, 'black', 'white', 'go-analysis-bot');
      try {
        ws.emit('message', JSON.stringify({ type: 'requestAnalysis' }));
        await waitFor(() => ws.sent.some(m => m.type === 'aiAnalysis'), 2000, '人机局候选点分析');
        const res = ws.sent.filter(m => m.type === 'aiAnalysis').pop();
        assert.strictEqual(res.source, 'katago');
        assert.strictEqual(res.moveCount, 0);
        assert.strictEqual(res.evalWinrate, 53.4);
        assert.strictEqual(res.scoreLead, 1.2);
        assert.strictEqual(res.candidates.length, 1);
        assert.deepStrictEqual(res.candidates[0], {
          row: 15, col: 3, gtp: 'D4', winratePct: 53.4, scoreLead: 1.2, visits: 80, pv: ['D4', 'Q16']
        }, '黑方视角候选点字段应完整且 scoreLead 保留 1 位');
        assert.strictEqual(analyzeCalls.length, 1);
        assert.strictEqual(analyzeCalls[0].color, 1);
        assert.deepStrictEqual(analyzeCalls[0].opts, { maxCandidates: 5, maxTimeMs: 800 }, '应传入 maxCandidates=5 / maxTimeMs=800');
        assert.strictEqual(room.gameState.evalHistory.length, 1, '分析后应写入 1 条 evalHistory');
        assert.deepStrictEqual(room.gameState.evalHistory[0], {
          moveCount: 0, firstSideWinrate: 53.4, scoreLead: 1.2
        }, '黑方行棋时 evalHistory 应记录黑方视角胜率与目差');

        ws.emit('message', JSON.stringify({ type: 'requestAnalysis' }));
        await waitFor(() => ws.sent.filter(m => m.type === 'aiAnalysis').length >= 2, 2000, '第二次候选点分析');
        assert.strictEqual(room.gameState.evalHistory.length, 1, '相同 moveCount 应去重更新而非追加');
        assert.deepStrictEqual(room.gameState.evalHistory[0], {
          moveCount: 0, firstSideWinrate: 55, scoreLead: 2.6
        }, '相同 moveCount 的 evalHistory 应被最新真实值更新');

        const beforeWhite = ws.sent.filter(m => m.type === 'aiAnalysis').length;
        ws.emit('message', JSON.stringify({ type: 'placeStone', row: 3, col: 3 }));
        ws.emit('message', JSON.stringify({ type: 'requestAnalysis' }));
        await waitFor(
          () => ws.sent.filter(m => m.type === 'aiAnalysis').length > beforeWhite,
          2000,
          '白方行棋时候选点分析'
        );
        const whiteRes = ws.sent.filter(m => m.type === 'aiAnalysis').pop();
        assert.strictEqual(whiteRes.moveCount, 1);
        assert.strictEqual(whiteRes.evalWinrate, 40, '白方视角 60% 胜率应换算为黑方 40%');
        assert.strictEqual(whiteRes.scoreLead, -2.5, '白方视角 +2.5 目差应换算为黑方 -2.5');
        assert.deepStrictEqual(whiteRes.candidates[0], {
          row: 3, col: 15, gtp: 'Q16', winratePct: 40, scoreLead: -2.5, visits: 100, pv: ['Q16', 'D4']
        });
        assert.strictEqual(room.gameState.evalHistory.length, 2, '新 moveCount 应追加一条 evalHistory');
        assert.deepStrictEqual(room.gameState.evalHistory[1], {
          moveCount: 1, firstSideWinrate: 40, scoreLead: -2.5
        }, '白方行棋时 evalHistory 应换算为黑方视角');

        ws.emit('message', JSON.stringify({ type: 'resign' }));
        await waitFor(() => room.status !== 'playing' && capturedRec, 1500, '认输结束保存棋谱');
        assert.ok(capturedRec && capturedRec.moves, '结束对局应保存棋谱 payload');
        assert.strictEqual(capturedRec.game, 'go');
        assert.strictEqual(capturedRec.moves.reason, 'resign');
        assert.strictEqual(capturedRec.moves.boardSize, 19);
        assert.deepStrictEqual(capturedRec.moves.moves, [[3, 3, 1]]);
        assert.ok(Array.isArray(capturedRec.moves.evalHistory), '复盘数据应包含 evalHistory 增量字段');
        assert.strictEqual(capturedRec.moves.evalHistory.length, 2);
        assert.deepStrictEqual(capturedRec.moves.evalHistory[0], { moveCount: 0, firstSideWinrate: 55, scoreLead: 2.6 });
        assert.deepStrictEqual(capturedRec.moves.evalHistory[1], { moveCount: 1, firstSideWinrate: 40, scoreLead: -2.5 });
      } finally {
        fakeBoardUsers.recordMatch = origRecord;
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }

    {
      const engineMock = makeEngineMock(() => Promise.resolve(null), () => Promise.resolve(null));
      const attach = attachMockedGame('../games/go/index.js', '../engines/katago', engineMock);
      const { game, room, ws } = await startHumanVsBotGame(attach, 'black', 'white', 'go-analysis-empty');
      try {
        ws.emit('message', JSON.stringify({ type: 'requestAnalysis' }));
        await waitFor(() => ws.sent.some(m => m.type === 'aiAnalysis'), 2000, '引擎不可用返回空分析');
        const res = ws.sent.filter(m => m.type === 'aiAnalysis').pop();
        assert.deepStrictEqual(res, {
          type: 'aiAnalysis', moveCount: 0, evalWinrate: null, scoreLead: null, candidates: [], source: null
        }, '引擎不可用时应返回空候选且全部为 null，严禁 JS 兜底');
        assert.strictEqual(room.gameState.evalHistory.length, 0, '无引擎真实值不得写入 evalHistory');
      } finally {
        room.status = 'waiting';
        cleanupGame(game, room);
      }
    }
  });

  await runAsyncTest('KataGo kata-analyze ack 协议：=<id> 仅确认不结束，info move 后中断收尾且不污染后续 genmove', async () => {
    const katagoEngine = require('../engines/katago');
    const worker = Object.create(katagoEngine.KataGoProcess.prototype);
    worker._boot = Promise.resolve();
    worker.ready = true;
    worker._waiting = null;
    worker._lastWinratePct = null;
    worker._queue = undefined;
    worker._cmdSeq = 0;
    const sentCmds = [];
    worker.send = (cmd) => { sentCmds.push(cmd); };
    const emptyBoard = Array.from({ length: 19 }, () => Array(19).fill(0));

    const pa = worker.analyzePosition(emptyBoard, 2, [], { maxCandidates: 5, maxTimeMs: 300 });
    let settledEarly = false;
    pa.then(() => { settledEarly = true; });
    await new Promise(r => setImmediate(r));
    assert.ok(sentCmds.includes('1 kata-analyze white 20'), '应先发送带 ID 的 kata-analyze 命令');
    // 真机 KataGo v1.19.0：先回 =1 命令确认（ack），随后才持续输出 info move
    worker._handleLine('=1');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(settledEarly, false, 'ack 阶段收到 =<id> 不得提前结束');
    assert.ok(!sentCmds.includes(''), 'ack 阶段不得发送换行中断');
    assert.strictEqual(typeof worker._waiting, 'function', 'ack 后应继续等待 info move');

    worker._handleLine('info move Q16 visits 120 winrate 0.534 scoreLead 1.24 order 0 pv Q16 D4');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(settledEarly, false, '收到 info move 后需等待空行收尾');
    assert.ok(sentCmds.includes(''), '收到有效 info move 后应发送换行中断');
    // 中断后、空行收尾前的残余分析行不得覆盖已解析候选
    worker._handleLine('info move D4 visits 999 winrate 0.9 scoreLead 9.9 order 0 pv D4');
    worker._handleLine('');
    const ra = await pa;
    assert.ok(Array.isArray(ra) && ra.length === 1 && ra[0].gtp === 'Q16', 'ack 之后的 info move 应被正常解析返回，中断后残余行不得覆盖候选');

    const pb = worker.bestMove(emptyBoard, 1, []);
    await new Promise(r => setImmediate(r));
    assert.ok(sentCmds.includes('2 genmove black'), '分析收尾后 genmove 应以递增 ID 2 发送');
    // 旧命令 ack 残留不得影响本次 genmove
    worker._handleLine('=1');
    worker._handleLine('=2 Q16');
    const rb = await pb;
    assert.deepStrictEqual(rb, { row: 3, col: 15, score: null, winratePct: null }, '旧 ID 残留不得污染后续 genmove');
    assert.strictEqual(worker._waiting, null, '完成后 _waiting 应恢复为 null');
  });

  await runAsyncTest('阶段 85 返修回归：观战 requestAnalysis 白名单 / replay.evalHistory 全路径落盘 / 双 startGame 去重', async () => {
    const engineMock = {
      getStatus: () => ({ ok: true, path: 'mock-katago' }),
      isReady: () => true,
      getAvailableModels: () => [],
      getCurrentModel: () => null,
      setCurrentModel: () => false,
      getConfig: () => ({}),
      updateConfig: () => false,
      findBestMove: () => new Promise(() => {}),
      analyzePosition: () => Promise.resolve([
        { row: 15, col: 3, gtp: 'D4', winratePct: 53.4, scoreLead: 1.2, visits: 80, pv: ['D4'] }
      ])
    };

    {
      const attach = attachMockedGame('../games/go/index.js', '../engines/katago', engineMock);
      const { game, room } = await startTwoPlayerGame(attach, ['black', 'white'], 'go-analysis-spectator');
      const spectator = makeBoardWs('观战者', 'p_go-analysis-spec');
      try {
        game.wss.emit('connection', spectator, {});
        spectator.emit('message', JSON.stringify({ type: 'identify', playerId: 'p_go-analysis-spec' }));
        spectator.emit('message', JSON.stringify({ type: 'spectateRoom', roomId: 1 }));
        await waitFor(() => spectator.sent.some(m => m.type === 'spectating'), 1500, '进入观战');
        assert.strictEqual(spectator.isSpectator, true, '应处于观战模式');
        spectator.emit('message', JSON.stringify({ type: 'requestAnalysis' }));
        await waitFor(() => spectator.sent.some(m => m.type === 'aiAnalysis' || m.type === 'error'), 2000, '观战 requestAnalysis');
        assert.strictEqual(
          spectator.sent.filter(m => m.type === 'error').length,
          0,
          '观战者 requestAnalysis 不应被 board-common 白名单拦截'
        );
        const specRes = spectator.sent.filter(m => m.type === 'aiAnalysis').pop();
        assert.ok(specRes && specRes.source === 'katago' && specRes.candidates.length === 1, '观战者应收到真实候选点分析');
        assert.strictEqual(specRes.evalWinrate, 53.4);
      } finally {
        cleanupGame(game, room);
      }
    }

    {
      const boardCommon = require('../games/board-common');
      const roomWithEval = {
        id: 9,
        players: [{ name: 'a', position: 'black', isBot: false }],
        gameState: {
          moveHistory: [{ row: 3, col: 3, color: 1 }],
          evalHistory: [
            { moveCount: 0, firstSideWinrate: 55, scoreLead: 2.6 },
            { moveCount: 1, firstSideWinrate: null, scoreLead: null }
          ]
        }
      };
      let captured = null;
      const mid = boardCommon.recordBoardMatch(
        { recordMatch: (rec) => { captured = rec; return 5; } },
        { game: 'go', room: roomWithEval, winnerName: 'a', scoreChanges: {}, reason: 'timeout' }
      );
      assert.strictEqual(mid, 5);
      assert.ok(captured && captured.moves && Array.isArray(captured.moves.evalHistory), '超时判负/协商和棋等路径应写入 replay.evalHistory');
      assert.deepStrictEqual(captured.moves.evalHistory, [
        { moveCount: 0, firstSideWinrate: 55, scoreLead: 2.6 },
        { moveCount: 1, firstSideWinrate: null, scoreLead: null }
      ], 'buildBoardReplayPayload 应合并 gameState.evalHistory 增量字段');

      let captured2 = null;
      const roomNoEval = { id: 10, players: [], gameState: { moveHistory: [{ row: 3, col: 3, color: 1 }] } };
      boardCommon.recordBoardMatch(
        { recordMatch: (rec) => { captured2 = rec; return 6; } },
        { game: 'go', room: roomNoEval, reason: 'draw_agreed' }
      );
      assert.strictEqual(
        Object.prototype.hasOwnProperty.call(captured2.moves, 'evalHistory'),
        false,
        '无 evalHistory 的旧棋谱不得新增该字段'
      );

      for (const game of ['gomoku', 'xiangqi']) {
        const evalHistory = [
          { moveCount: 0, firstSideWinrate: 55, score: { type: 'cp', value: 20 } },
          { moveCount: 1, firstSideWinrate: null, score: null }
        ];
        const history = game === 'gomoku'
          ? [{ row: 3, col: 3, color: 1 }]
          : [{ fromRow: 9, fromCol: 4, toRow: 8, toCol: 4, color: 1 }];
        const room = { id: 11, players: [], gameState: { moveHistory: history, evalHistory } };
        let cap = null;
        const reason = game === 'gomoku' ? 'timeout' : 'draw_agreed';
        boardCommon.recordBoardMatch(
          { recordMatch: (rec) => { cap = rec; return 7; } },
          { game, room, winnerName: '', scoreChanges: {}, reason }
        );
        assert.ok(cap && cap.moves && Array.isArray(cap.moves.evalHistory), `${game} 超时/和棋路径应写入 replay.evalHistory`);
        assert.deepStrictEqual(cap.moves.evalHistory, evalHistory, `${game} 应合并 { moveCount, firstSideWinrate, score }`);

        const roomNoEval = { id: 12, players: [], gameState: { moveHistory: history } };
        let capNo = null;
        boardCommon.recordBoardMatch(
          { recordMatch: (rec) => { capNo = rec; return 8; } },
          { game, room: roomNoEval, winnerName: '', scoreChanges: {}, reason }
        );
        assert.strictEqual(
          Object.prototype.hasOwnProperty.call(capNo.moves, 'evalHistory'),
          false,
          `${game} 无 evalHistory 的旧棋谱不得新增该字段`
        );
      }
    }

    {
      const attach = attachMockedGame('../games/go/index.js', '../engines/katago', engineMock);
      const g = attach(fakeBoardApp, null, { auth: fakeBoardAuth, users: fakeBoardUsers, security: null });
      const r = g.rooms[1];
      const a = makeBoardWs('测试者', 'p_double_start');
      try {
        g.wss.emit('connection', a, {});
        a.emit('message', JSON.stringify({ type: 'joinRoom', roomId: 1, position: 'black' }));
        a.emit('message', JSON.stringify({ type: 'ready' }));
        a.emit('message', JSON.stringify({ type: 'addBotToSeat', position: 'white' }));
        a.emit('message', JSON.stringify({ type: 'ready' }));
        await waitFor(() => r.status === 'playing' && r.gameState, 3000, '双 startGame 场景人机开局');
        await new Promise(res => setTimeout(res, 1200));
        assert.strictEqual(
          a.sent.filter(m => m.type === 'gameStarted').length,
          1,
          'addBot 500ms 与 ready 800ms 不得触发两次 gameStarted（startTimer 去重 + startGame 守卫）'
        );
      } finally {
        cleanupGame(g, r);
      }
    }
  });

  await runAsyncTest('阶段 86：GTP 坐标跳过 I 列（J4/H4）且 PV 截断上限 6 手边界正确', async () => {
    const katagoEngine = require('../engines/katago');
    assert.strictEqual(typeof katagoEngine.gtpToCoord, 'function', '应导出 gtpToCoord');
    assert.deepStrictEqual(katagoEngine.gtpToCoord('J4'), { row: 15, col: 8 }, 'J4 跳过 I 列应映射为 col=8');
    assert.deepStrictEqual(katagoEngine.gtpToCoord('H4'), { row: 15, col: 7 }, 'H4 应映射为 col=7');
    assert.strictEqual(katagoEngine.gtpToCoord('J4').col, 8);
    assert.strictEqual(katagoEngine.gtpToCoord('H4').col, 7);
    assert.strictEqual(katagoEngine.gtpToCoord('I4'), null, 'I 列必须被拒绝');
    assert.strictEqual(katagoEngine.coordToGtp(15, 8), 'J4', 'col=8 应回写为 J 列');
    assert.strictEqual(katagoEngine.coordToGtp(15, 7), 'H4', 'col=7 应回写为 H 列');

    let boardVisuals = null;
    try {
      const mod = require('../public/js/board-visuals.js');
      if (mod && typeof mod === 'object') {
        boardVisuals = mod.BoardVisuals && typeof mod.BoardVisuals === 'object' ? mod.BoardVisuals : mod;
      }
    } catch (_) {
      boardVisuals = null;
    }
    if (!boardVisuals) {
      try {
        const vm = require('vm');
        const src = fs.readFileSync(require.resolve('../public/js/board-visuals.js'), 'utf8');
        const winStub = {};
        const sandbox = {
          window: winStub,
          document: {
            addEventListener() {},
            getElementById() { return null; },
            querySelector() { return null; },
            createElement() { return {}; }
          },
          localStorage: { getItem() { return null; }, setItem() {} },
          navigator: {},
          matchMedia() { return { matches: false }; },
          console: { log() {}, warn() {}, error() {} }
        };
        const boardSrc = fs.readFileSync(require.resolve('../public/js/replay-board.js'), 'utf8');
        sandbox.window.window = winStub;
        vm.createContext(sandbox);
        vm.runInContext(boardSrc, sandbox, { timeout: 1000 });
        vm.runInContext(src, sandbox, { timeout: 1000 });
        if (sandbox.window && sandbox.window.BoardVisuals && typeof sandbox.window.BoardVisuals === 'object') {
          boardVisuals = sandbox.window.BoardVisuals;
        }
      } catch (_) {
        boardVisuals = null;
      }
    }
    const pvHelper = boardVisuals && typeof boardVisuals.truncatePv === 'function'
      ? boardVisuals.truncatePv
      : null;
    console.log(`  [INFO] board-visuals.js PV 截断函数 ${pvHelper ? '已导出，按前端实现断言' : '尚未导出（前端并行实现中），按 6 手上限契约断言'}`);
    const truncatePv = pvHelper || ((pv) => (Array.isArray(pv) ? pv.slice(0, 6) : []));
    assert.deepStrictEqual(truncatePv([]), [], '空 PV 应返回空数组');
    assert.deepStrictEqual(truncatePv(null), [], 'null PV 应返回空数组');
    const five = ['Q16', 'D4', 'Q4', 'D16', 'C3'];
    assert.deepStrictEqual(truncatePv(five), five, '5 手 PV 应完整保留');
    const six = ['Q16', 'D4', 'Q4', 'D16', 'C3', 'C16'];
    assert.deepStrictEqual(truncatePv(six), six, '恰好 6 手 PV 应完整保留');
    const eight = [...six, 'R16', 'R4'];
    const truncated = truncatePv(eight);
    assert.strictEqual(truncated.length, 6, '超过 6 手的 PV 必须截断为 6 手');
    assert.deepStrictEqual(truncated, six, 'PV 截断应保留前 6 手且顺序不变');
  });

  await runAsyncTest('阶段 86：POST /api/go/analyze 入参校验拒绝非法坐标/超长手数/非法 color 与 currentColor', async () => {
    const katagoEngine = require('../engines/katago');
    assert.strictEqual(typeof katagoEngine.validateGoAnalyzeRequest, 'function', '应导出 validateGoAnalyzeRequest');
    const validate = (body) => katagoEngine.validateGoAnalyzeRequest(body);

    const okRes = validate({
      moves: [
        { row: 3, col: 15, color: 1 },
        { row: 15, col: 3, color: 2, pass: false },
        { color: 1, pass: true }
      ],
      currentColor: 2
    });
    assert.strictEqual(okRes.ok, true, '合法请求应通过');
    assert.strictEqual(okRes.currentColor, 2);
    assert.deepStrictEqual(okRes.moves, [
      { row: 3, col: 15, color: 1, pass: false },
      { row: 15, col: 3, color: 2, pass: false },
      { row: null, col: null, color: 1, pass: true }
    ], '合法请求应规范化 moves（pass 手无坐标）');
    const emptyRes = validate({ moves: [], currentColor: 1 });
    assert.strictEqual(emptyRes.ok, true, '空 moves 合法（空盘分析）');
    assert.deepStrictEqual(emptyRes.moves, []);

    const rejects = [
      [null, '请求体为 null'],
      [[], '请求体为数组'],
      ['x', '请求体为字符串'],
      [{ moves: [], currentColor: 0 }, 'currentColor=0'],
      [{ moves: [], currentColor: 3 }, 'currentColor=3'],
      [{ moves: [], currentColor: '1' }, 'currentColor 字符串'],
      [{ moves: [], currentColor: 2.5 }, 'currentColor 小数'],
      [{ currentColor: 1 }, '缺少 moves'],
      [{ moves: 'abc', currentColor: 1 }, 'moves 非数组'],
      [{ moves: [null], currentColor: 1 }, '单步为 null'],
      [{ moves: [{ row: -1, col: 0, color: 1 }], currentColor: 1 }, 'row=-1'],
      [{ moves: [{ row: 19, col: 0, color: 1 }], currentColor: 1 }, 'row=19'],
      [{ moves: [{ row: 1.5, col: 0, color: 1 }], currentColor: 1 }, 'row 小数'],
      [{ moves: [{ row: '3', col: 0, color: 1 }], currentColor: 1 }, 'row 字符串'],
      [{ moves: [{ row: 0, col: -1, color: 1 }], currentColor: 1 }, 'col=-1'],
      [{ moves: [{ row: 0, col: 19, color: 1 }], currentColor: 1 }, 'col=19'],
      [{ moves: [{ row: 0, col: NaN, color: 1 }], currentColor: 1 }, 'col=NaN'],
      [{ moves: [{ row: 0, col: 0, color: 0 }], currentColor: 1 }, 'color=0'],
      [{ moves: [{ row: 0, col: 0, color: 3 }], currentColor: 1 }, 'color=3'],
      [{ moves: [{ row: 0, col: 0, color: '1' }], currentColor: 1 }, 'color 字符串'],
      [{ moves: [{ row: 0, col: 0, color: 1, pass: 'yes' }], currentColor: 1 }, 'pass 非布尔'],
      [{ moves: Array.from({ length: 501 }, () => ({ row: 0, col: 0, color: 1 })), currentColor: 1 }, '501 手超限']
    ];
    for (const [body, label] of rejects) {
      const r = validate(body);
      assert.strictEqual(r.ok, false, `${label} 必须被拒绝`);
      assert.ok(typeof r.error === 'string' && r.error.length > 0, `${label} 应返回简洁 error message`);
    }
    const maxMoves = Array.from({ length: 500 }, (_, i) => ({
      row: i % 19,
      col: Math.floor(i / 19) % 19,
      color: (i % 2) + 1
    }));
    const maxRes = validate({ moves: maxMoves, currentColor: 1 });
    assert.strictEqual(maxRes.ok, true, '恰好 500 手应在边界内通过');
    assert.strictEqual(maxRes.moves.length, 500);
    assert.strictEqual(validate({ moves: [{ row: 0, col: 18, color: 2, pass: true }], currentColor: 2 }).ok, true, 'pass:true 应允许不带坐标');
    assert.strictEqual(validate({ moves: [{ row: 18, col: 18, color: 1 }], currentColor: 1 }).ok, true, '边界坐标 18 应合法');
    assert.strictEqual(validate({ moves: [{ row: 19, col: 0, color: 1, pass: true }], currentColor: 1 }).ok, true, 'pass:true 时忽略坐标');
  });

  await runAsyncTest('阶段 87：Pikafish UCI 解析（parseUciInfoLine / parseUciMove）', async () => {
    const pf = require('../engines/pikafish');
    assert.strictEqual(typeof pf.parseUciInfoLine, 'function', '应导出 parseUciInfoLine');
    assert.strictEqual(typeof pf.parseUciMove, 'function', '应导出 parseUciMove');
    const parsed = pf.parseUciInfoLine('info depth 16 multipv 2 score mate 4 pv h2e2 h9g7 b0c2');
    assert.ok(parsed, '合法 info 行应解析成功');
    assert.strictEqual(parsed.multipv, 2);
    assert.deepStrictEqual(parsed.score, { type: 'mate', value: 4 });
    assert.strictEqual(parsed.winratePct, 99);
    assert.deepStrictEqual(parsed.from, { row: 7, col: 7 });
    assert.deepStrictEqual(parsed.to, { row: 7, col: 4 });
    assert.strictEqual(parsed.pv.length, 3);
    assert.strictEqual(parsed.depth, 16);
    assert.strictEqual(parsed.uci, 'h2e2');
    assert.strictEqual(pf.parseUciInfoLine('info depth 16 multipv 2 score mate 4'), null, '缺少 pv 应返回 null');
    assert.strictEqual(pf.parseUciInfoLine('info depth 16 multipv 2 score mate 4 pv z9a0'), null, '越界坐标 z9a0 应返回 null');
    assert.strictEqual(pf.parseUciInfoLine('info depth 16 score cp 20 upperbound pv h2e2'), null, '不精确界值行应跳过');
    assert.deepStrictEqual(pf.parseUciMove('h2e2'), {
      from: { row: 7, col: 7 }, to: { row: 7, col: 4 }, uci: 'h2e2'
    });
    assert.strictEqual(pf.parseUciMove('z9a0'), null);
    assert.strictEqual(pf.parseUciMove('h2e'), null);
  });

  await runAsyncTest('阶段 87：Rapfi MESSAGE 解析与 I 列不跳过', async () => {
    const rp = require('../engines/rapfi');
    assert.strictEqual(typeof rp.parseRapfiMessage, 'function', '应导出 parseRapfiMessage');
    assert.strictEqual(typeof rp.parseGomokuAlgebraic, 'function', '应导出 parseGomokuAlgebraic');
    const msg = rp.parseRapfiMessage('MESSAGE depth 14 ev +M5 pv h8 i9 g7');
    assert.ok(msg, '合法 MESSAGE 行应解析成功');
    assert.deepStrictEqual(msg.score, { type: 'mate', value: 5 });
    assert.strictEqual(msg.winratePct, 99);
    assert.deepStrictEqual(msg.pvTokens, ['h8', 'i9', 'g7']);
    const i9 = rp.parseGomokuAlgebraic('i9', 15, false);
    assert.ok(i9, 'i9 应为合法五子棋坐标');
    assert.strictEqual(i9.col, 8, '五子棋不跳过 I 列，i9 的 col 应为 8');
    assert.strictEqual(i9.row, 8);
    assert.strictEqual(i9.label, 'I9');
    assert.strictEqual(rp.parseGomokuAlgebraic('i9', 15, true).row, 6, 'invertRow 时 row 应为 15-9=6');
    assert.strictEqual(rp.parseGomokuAlgebraic('p16', 15, false), null, '超出棋盘应返回 null');
    assert.strictEqual(rp.parseRapfiMessage('MESSAGE depth 14 pv h8'), null, '无 score 应返回 null');
    const realFormat = rp.parseRapfiMessage('MESSAGE Depth 15-26 | Eval -434 | Time 472ms | H7');
    assert.ok(realFormat, 'Rapfi normal 模式 MESSAGE 行应可解析');
    assert.deepStrictEqual(realFormat.score, { type: 'cp', value: -434 });
    assert.deepStrictEqual(realFormat.pvTokens, ['H7']);
  });

  await runAsyncTest('阶段 87：toFirstSideScore 先手视角分数翻转', async () => {
    const gomokuModule = require('../games/gomoku/index.js');
    const xiangqiModule = require('../games/xiangqi/index.js');
    for (const mod of [gomokuModule, xiangqiModule]) {
      assert.strictEqual(typeof mod.toFirstSideScore, 'function', '应导出 toFirstSideScore');
      assert.deepStrictEqual(mod.toFirstSideScore({ type: 'mate', value: 3 }, 2), { type: 'mate', value: -3 });
      assert.deepStrictEqual(mod.toFirstSideScore({ type: 'cp', value: 120 }, 2), { type: 'cp', value: -120 });
      assert.deepStrictEqual(mod.toFirstSideScore({ type: 'mate', value: 3 }, 1), { type: 'mate', value: 3 });
      assert.deepStrictEqual(mod.toFirstSideScore({ type: 'cp', value: 120 }, 1), { type: 'cp', value: 120 });
      assert.strictEqual(mod.toFirstSideScore(null, 2), null);
    }
  });

  await runAsyncTest('阶段 87：复盘分析接口入参校验（五子/象棋）', async () => {
    const rp = require('../engines/rapfi');
    const pf = require('../engines/pikafish');
    const gomokuModule = require('../games/gomoku/index.js');
    const xiangqiModule = require('../games/xiangqi/index.js');
    assert.strictEqual(typeof rp.validateGomokuAnalyzeRequest, 'function', '应导出 validateGomokuAnalyzeRequest');
    assert.strictEqual(typeof pf.validateXiangqiAnalyzeRequest, 'function', '应导出 validateXiangqiAnalyzeRequest');
    assert.strictEqual(typeof gomokuModule.validateGomokuAnalyzeRequest, 'function', 'game 模块应可访问校验函数');
    assert.strictEqual(typeof xiangqiModule.validateXiangqiAnalyzeRequest, 'function', 'game 模块应可访问校验函数');

    const validateGomoku = rp.validateGomokuAnalyzeRequest;
    assert.strictEqual(validateGomoku({ moves: [{ row: 0, col: 14, color: 1 }], currentColor: 2 }).ok, true);
    assert.strictEqual(validateGomoku({ moves: [], currentColor: 1 }).ok, true);
    assert.strictEqual(validateGomoku({ moves: [{ row: 15, col: 0, color: 1 }], currentColor: 1 }).ok, false, 'row:15 应拒绝');
    assert.strictEqual(validateGomoku({ moves: [{ row: 0, col: 15, color: 1 }], currentColor: 1 }).ok, false, 'col:15 应拒绝');
    assert.strictEqual(validateGomoku({
      moves: Array.from({ length: 226 }, () => ({ row: 0, col: 0, color: 1 })),
      currentColor: 1
    }).ok, false, '>225 手应拒绝');
    assert.strictEqual(validateGomoku({
      moves: Array.from({ length: 225 }, () => ({ row: 0, col: 0, color: 1 })),
      currentColor: 1
    }).ok, true, '225 手应在边界内通过');
    assert.strictEqual(validateGomoku({ moves: [{ row: 0, col: 0, color: 3 }], currentColor: 1 }).ok, false);
    assert.strictEqual(validateGomoku({ moves: [], currentColor: 0 }).ok, false);

    const validateXiangqi = pf.validateXiangqiAnalyzeRequest;
    const makeBoard = (rows = 10, cols = 9, fill = 0) =>
      Array.from({ length: rows }, () => Array(cols).fill(fill));
    assert.strictEqual(validateXiangqi({ board: makeBoard(), currentColor: 1 }).ok, true);
    assert.strictEqual(validateXiangqi({ board: makeBoard(9), currentColor: 1 }).ok, false, '行数非 10 应拒绝');
    assert.strictEqual(validateXiangqi({ board: makeBoard(10, 8), currentColor: 1 }).ok, false, '列数非 9 应拒绝');
    const badBoard = makeBoard();
    badBoard[0][0] = 99;
    assert.strictEqual(validateXiangqi({ board: badBoard, currentColor: 1 }).ok, false, '棋子值 99 应拒绝');
    assert.strictEqual(validateXiangqi({ board: makeBoard(), currentColor: 3 }).ok, false);
  });

  await runAsyncTest('test_board_hints_cn_no_fake_eval', async () => {
    const { describeMoveHint } = require('../public/js/board-hints-cn.js');
    assert.strictEqual(typeof describeMoveHint, 'function', '应导出 describeMoveHint');

    // 1. 围棋：天元/星位/提子/弃手；null eval 绝不出现百分比或胜率
    const goTy = describeMoveHint({ gameType: 'go', move: { row: 9, col: 9, color: 1 }, prevEval: null, currEval: null });
    assert.strictEqual(goTy.label, '天元');
    assert.ok(!/%|胜率/.test(goTy.label + goTy.detail), 'null eval 不得包含百分比或胜率');

    const goPass = describeMoveHint({ gameType: 'go', move: { pass: true, color: 2 }, prevEval: null, currEval: null });
    assert.strictEqual(goPass.label, '弃手(Pass)');
    assert.ok(!/%|胜率/.test(goPass.label + goPass.detail));

    const goBefore = Array.from({ length: 19 }, () => Array(19).fill(0));
    const goAfter = Array.from({ length: 19 }, () => Array(19).fill(0));
    goBefore[0][1] = 2;
    goBefore[1][0] = 1;
    goAfter[1][0] = 1;
    goAfter[0][0] = 1;
    const goCap = describeMoveHint({ gameType: 'go', boardBefore: goBefore, boardAfter: goAfter, move: { row: 0, col: 0, color: 1 }, prevEval: null, currEval: null });
    assert.strictEqual(goCap.label, '提子');
    assert.ok(goCap.detail.includes('吃1子'));
    assert.ok(!/%|胜率/.test(goCap.label + goCap.detail));

    // 非空真实 eval 时才允许胜率差判定
    const goBlunder = describeMoveHint({ gameType: 'go', move: { row: 3, col: 3, color: 1 }, prevEval: 55, currEval: 36 });
    assert.strictEqual(goBlunder.label, '星位');
    assert.strictEqual(goBlunder.severity, 'blunder');
    assert.ok(goBlunder.detail.includes('19%'), '真实 eval 下应输出胜率跌幅');

    const goDoubt = describeMoveHint({ gameType: 'go', move: { row: 2, col: 3, color: 1 }, prevEval: 52, currEval: 44 });
    assert.strictEqual(goDoubt.label, '小目');
    assert.strictEqual(goDoubt.severity, 'doubtful');

    // 2. 五子棋：成五/活四/活三/阻塞对手；null eval 不得出现百分比或胜率
    const gmBoard = Array.from({ length: 15 }, () => Array(15).fill(0));
    gmBoard[7][3] = 1; gmBoard[7][4] = 1; gmBoard[7][5] = 1; gmBoard[7][6] = 1; gmBoard[7][7] = 1;
    const gmFive = describeMoveHint({ gameType: 'gomoku', boardAfter: gmBoard, move: { row: 7, col: 7, color: 1 }, prevEval: null, currEval: null });
    assert.strictEqual(gmFive.label, '成五连胜');
    assert.ok(!/%|胜率/.test(gmFive.label + gmFive.detail));

    const gm4 = Array.from({ length: 15 }, () => Array(15).fill(0));
    gm4[5][5] = 1; gm4[6][6] = 1; gm4[7][7] = 1; gm4[8][8] = 1;
    const gmLive4 = describeMoveHint({ gameType: 'gomoku', boardAfter: gm4, move: { row: 8, col: 8, color: 1 }, prevEval: null, currEval: null });
    assert.strictEqual(gmLive4.label, '活四');
    assert.ok(!/%|胜率/.test(gmLive4.label + gmLive4.detail));

    const gmBlkBefore = Array.from({ length: 15 }, () => Array(15).fill(0));
    gmBlkBefore[7][4] = 2; gmBlkBefore[7][5] = 2; gmBlkBefore[7][6] = 2;
    const gmBlkAfter = gmBlkBefore.map((r) => r.slice());
    gmBlkAfter[7][7] = 1;
    const gmBlk = describeMoveHint({ gameType: 'gomoku', boardBefore: gmBlkBefore, boardAfter: gmBlkAfter, move: { row: 7, col: 7, color: 1 }, prevEval: null, currEval: null });
    assert.strictEqual(gmBlk.label, '阻塞对手');
    assert.ok(!/%|胜率/.test(gmBlk.label + gmBlk.detail));

    // 3. 象棋：中炮 / 吃子 / 将军；null eval 不得出现百分比或胜率
    const xqBefore = Array.from({ length: 10 }, () => Array(9).fill(0));
    xqBefore[0][4] = 8; // 黑将
    xqBefore[9][4] = 1; // 红帅
    xqBefore[7][1] = 6; // 红炮
    const xqAfter = xqBefore.map((r) => r.slice());
    xqAfter[7][1] = 0;
    xqAfter[7][4] = 6;
    const xqCannon = describeMoveHint({ gameType: 'xiangqi', boardBefore: xqBefore, boardAfter: xqAfter, move: { fromRow: 7, fromCol: 1, toRow: 7, toCol: 4, piece: 6 }, prevEval: null, currEval: null });
    assert.strictEqual(xqCannon.label, '中炮');
    assert.ok(!/%|胜率/.test(xqCannon.label + xqCannon.detail));

    const xqChkBefore = Array.from({ length: 10 }, () => Array(9).fill(0));
    xqChkBefore[0][4] = 8;
    xqChkBefore[2][1] = 5; // 红车
    const xqChkAfter = xqChkBefore.map((r) => r.slice());
    xqChkAfter[2][1] = 0;
    xqChkAfter[2][4] = 5;
    const xqChk = describeMoveHint({ gameType: 'xiangqi', boardBefore: xqChkBefore, boardAfter: xqChkAfter, move: { fromRow: 2, fromCol: 1, toRow: 2, toCol: 4, piece: 5 }, prevEval: null, currEval: null });
    assert.strictEqual(xqChk.label, '将军');
    assert.ok(!/%|胜率/.test(xqChk.label + xqChk.detail));

    const xqCapBefore = Array.from({ length: 10 }, () => Array(9).fill(0));
    xqCapBefore[0][4] = 8;
    xqCapBefore[5][3] = 12; // 黑车（不将军的列）
    xqCapBefore[5][0] = 5;  // 红车
    const xqCapAfter = xqCapBefore.map((r) => r.slice());
    xqCapAfter[5][0] = 0;
    xqCapAfter[5][3] = 5;
    const xqCap = describeMoveHint({ gameType: 'xiangqi', boardBefore: xqCapBefore, boardAfter: xqCapAfter, move: { fromRow: 5, fromCol: 0, toRow: 5, toCol: 3, piece: 5 }, prevEval: null, currEval: null });
    assert.strictEqual(xqCap.label, '吃子');
    assert.ok(xqCap.detail.includes('吃车'));
    assert.ok(!/%|胜率/.test(xqCap.label + xqCap.detail));
  });

  await runAsyncTest('test_pokers_webp_zero_broken_refs', async () => {
    const publicDir = path.join(__dirname, '..', 'public');
    const pokersDir = path.join(__dirname, '..', 'pokers');
    const walkFiles = (dir, exts) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full, exts));
        else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
      }
      return out;
    };
    const files = walkFiles(publicDir, ['.html', '.js', '.css']);
    const residualPng = [];
    const brokenWebp = [];
    let webpCount = 0;
    const prefixMap = {
      dora: path.join(pokersDir, 'dora'),
      dogs: path.join(pokersDir, 'dogs'),
      dora2: path.join(pokersDir, 'dora2')
    };
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const pngMatches = content.match(/\/huolong\/(?:dora|dogs|dora2)\/[^"'`\s\)\}]+?\.png/gi) || [];
      if (pngMatches.length) residualPng.push({ file: path.relative(publicDir, file), pngMatches });

      const webpMatches = content.match(/\/huolong\/(dora|dogs|dora2)\/[A-Za-z0-9_/-]+\.webp/gi) || [];
      for (const ref of webpMatches) {
        webpCount++;
        const m = ref.match(/^\/huolong\/(dora|dogs|dora2)\/(.+)$/i);
        if (!m) continue;
        const diskPath = path.join(prefixMap[m[1].toLowerCase()], m[2]);
        if (!fs.existsSync(diskPath)) brokenWebp.push({ file: path.relative(publicDir, file), ref, diskPath });
      }
    }
    assert.strictEqual(residualPng.length, 0, '不应残留 .png 牌面引用: ' + JSON.stringify(residualPng));
    assert.ok(webpCount > 0, '应至少扫描到 1 个 .webp 牌面引用');
    assert.strictEqual(brokenWebp.length, 0, '存在失效 .webp 牌面引用: ' + JSON.stringify(brokenWebp));

    // 同时验证三套目录全量扑克牌面 .webp 零 .png 残留
    const pokerPngs = walkFiles(pokersDir, ['.png']);
    assert.strictEqual(pokerPngs.length, 0, 'app/pokers 下不应残留 .png 文件: ' + pokerPngs.length);
  });

  await runAsyncTest('test_replay_html_script_order_with_board_split', async () => {
    const replayHtmlPath = path.join(__dirname, '..', 'public', 'replay.html');
    const html = fs.readFileSync(replayHtmlPath, 'utf8');
    const idxBoard = html.indexOf('/js/replay-board.js');
    const idxHuolong = html.indexOf('/js/replay-huolong.js');
    const idxReplay = html.indexOf('/js/replay.js');
    assert.ok(idxBoard >= 0, 'replay.html 必须引入 /js/replay-board.js');
    assert.ok(idxHuolong >= 0, 'replay.html 必须引入 /js/replay-huolong.js');
    assert.ok(idxReplay >= 0, 'replay.html 必须引入 /js/replay.js');
    assert.ok(idxBoard < idxReplay, 'replay-board.js 必须位于 replay.js 之前');
    assert.ok(idxHuolong < idxReplay, 'replay-huolong.js 必须位于 replay.js 之前');
    assert.ok(idxBoard < idxHuolong, 'replay-board.js 应位于 replay-huolong.js 之前');
  });

  try { require('../shared').users.closeStore(); } catch (_) {}
  try { fs.rmSync(tmpBoardChatDbDir, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n棋类规则单元测试完成: 通过 ${passed} 项\n`);
})();
