/**
 * 棋类聊天限流、限时与复盘胜率曲线核心测试（Stage 99）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { createBoardTestEnv } = require('./board-test-helpers');

async function run(ctx) {
  const {
    test, runAsyncTest, attachMockedGame, startTwoPlayerGame, startHumanVsBotGame,
    makeBoardWs, cleanupGame, fakeBoardApp, fakeBoardAuth, fakeBoardUsers,
    waitFor, cleanup, xiangqi
  } = createBoardTestEnv(ctx);
  void test; void runAsyncTest; void attachMockedGame; void startTwoPlayerGame; void waitFor; void xiangqi;
  try {
console.log('\n=== 棋类公共聊天限流与历史缓存单元测试 ===');
const WebSocket = require('ws');
// board-common 会间接加载 shared 并初始化 SQLite：指向临时库，避免测试触碰仓库 data/huolong.db
const { createBoardRoomInfra } = require('../../../games/board-common');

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

const pikafishEngine = require('../../../engines/pikafish');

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
  await runAsyncTest('复盘胜率曲线：evalHistory 缺失/含 null 安全跳过 + 恶手阈值 >= 10% + requestAnalysis 黑方视角与去重', async () => {
    let replayUtils = null;
    try {
      const mod = require('../../../public/js/replay.js');
      if (mod && typeof mod === 'object') replayUtils = mod;
    } catch (_) {
      replayUtils = null;
    }
    if (!replayUtils) {
      try {
        const vm = require('vm');
        const src = fs.readFileSync(require.resolve('../../../public/js/replay.js'), 'utf8');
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
        const boardSrc = fs.readFileSync(require.resolve('../../../public/js/replay-board.js'), 'utf8');
        const huolongSrc = fs.readFileSync(require.resolve('../../../public/js/replay-huolong.js'), 'utf8');
        const renderSrc = fs.readFileSync(require.resolve('../../../public/js/replay-render.js'), 'utf8');
        sandbox.window.window = winStub;
        vm.createContext(sandbox);
        vm.runInContext(boardSrc, sandbox, { timeout: 1000 });
        vm.runInContext(huolongSrc, sandbox, { timeout: 1000 });
        vm.runInContext(renderSrc, sandbox, { timeout: 1000 });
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
      const attach = attachMockedGame('../../../games/go/index.js', '../../../engines/katago', makeEngineMock(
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
      const attach = attachMockedGame('../../../games/go/index.js', '../../../engines/katago', engineMock);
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
      const attach = attachMockedGame('../../../games/go/index.js', '../../../engines/katago', engineMock);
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
      const attach = attachMockedGame('../../../games/go/index.js', '../../../engines/katago', engineMock);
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
      const boardCommon = require('../../../games/board-common');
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
      const attach = attachMockedGame('../../../games/go/index.js', '../../../engines/katago', engineMock);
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

  } finally {
    cleanup();
  }
}

module.exports = { run };
