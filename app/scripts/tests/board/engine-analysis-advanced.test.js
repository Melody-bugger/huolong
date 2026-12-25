/**
 * 棋类引擎解析、超时、并发排队与异步竞态测试（Stage 99）
 */
'use strict';
const assert = require('assert');
const { createBoardTestEnv } = require('./board-test-helpers');

async function run(ctx) {
  const { runAsyncTest, cleanup, waitFor } = createBoardTestEnv(ctx);
  try {
  await runAsyncTest('KataGo kata-analyze 解析：多候选 winrate 小数转百分比、scoreLead 精度、按 order 排序截断', async () => {
    const katagoEngine = require('../../../engines/katago');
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
    const katagoEngine = require('../../../engines/katago');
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

  await runAsyncTest('KataGo kata-analyze ack 协议：=<id> 仅确认不结束，info move 后中断收尾且不污染后续 genmove', async () => {
    const katagoEngine = require('../../../engines/katago');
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

  } finally {
    cleanup();
  }
}

module.exports = { run };
