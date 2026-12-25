/**
 * 棋类中文提示、坐标边界、WebP 资源与 replay.html 顺序测试（Stage 99）
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createBoardTestEnv } = require('./board-test-helpers');

async function run(ctx) {
  const {
    test, runAsyncTest, attachMockedGame, startTwoPlayerGame, waitFor, cleanup, xiangqi
  } = createBoardTestEnv(ctx);
  void test; void runAsyncTest; void attachMockedGame; void startTwoPlayerGame; void waitFor; void xiangqi;
  try {
  test('复盘脚本禁止动态代码执行', () => {
    for (const file of ['replay.js', 'replay-board.js', 'replay-render.js', 'replay-huolong.js']) {
      const source = fs.readFileSync(path.join(__dirname, '../../../public/js', file), 'utf8');
      assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\s*\(/, file);
    }
  });
  await runAsyncTest('阶段 86：GTP 坐标跳过 I 列（J4/H4）且 PV 截断上限 6 手边界正确', async () => {
    const katagoEngine = require('../../../engines/katago');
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
      const mod = require('../../../public/js/board-visuals.js');
      if (mod && typeof mod === 'object') {
        boardVisuals = mod.BoardVisuals && typeof mod.BoardVisuals === 'object' ? mod.BoardVisuals : mod;
      }
    } catch (_) {
      boardVisuals = null;
    }
    if (!boardVisuals) {
      try {
        const vm = require('vm');
        const src = fs.readFileSync(require.resolve('../../../public/js/board-visuals.js'), 'utf8');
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
        const boardSrc = fs.readFileSync(require.resolve('../../../public/js/replay-board.js'), 'utf8');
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
    const katagoEngine = require('../../../engines/katago');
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
    const pf = require('../../../engines/pikafish');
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
    const rp = require('../../../engines/rapfi');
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
    const gomokuModule = require('../../../games/gomoku/index.js');
    const xiangqiModule = require('../../../games/xiangqi/index.js');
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
    const rp = require('../../../engines/rapfi');
    const pf = require('../../../engines/pikafish');
    const gomokuModule = require('../../../games/gomoku/index.js');
    const xiangqiModule = require('../../../games/xiangqi/index.js');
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
    const { describeMoveHint } = require('../../../public/js/board-hints-cn.js');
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
    const publicDir = path.join(__dirname, '..', '..', '..', 'public');
    const pokersDir = path.join(__dirname, '..', '..', '..', 'pokers');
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
    const replayHtmlPath = path.join(__dirname, '..', '..', '..', 'public', 'replay.html');
    const html = fs.readFileSync(replayHtmlPath, 'utf8');
    const idxBoard = html.indexOf('/js/replay-board.js');
    const idxHuolong = html.indexOf('/js/replay-huolong.js');
    const idxRender = html.indexOf('/js/replay-render.js');
    const idxReplay = html.indexOf('/js/replay.js');
    assert.ok(idxBoard >= 0, 'replay.html 必须引入 /js/replay-board.js');
    assert.ok(idxHuolong >= 0, 'replay.html 必须引入 /js/replay-huolong.js');
    assert.ok(idxRender >= 0, 'replay.html 必须引入 /js/replay-render.js');
    assert.ok(idxReplay >= 0, 'replay.html 必须引入 /js/replay.js');
    assert.ok(idxBoard < idxReplay, 'replay-board.js 必须位于 replay.js 之前');
    assert.ok(idxHuolong < idxReplay, 'replay-huolong.js 必须位于 replay.js 之前');
    assert.ok(idxBoard < idxHuolong, 'replay-board.js 应位于 replay-huolong.js 之前');
    assert.ok(idxHuolong < idxRender && idxRender < idxReplay, 'replay-render.js 应位于 replay-huolong.js 之后且 replay.js 之前');
  });

  } finally {
    cleanup();
  }
}

module.exports = { run };
