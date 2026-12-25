/**
 * 攉龙 AI 常驻 Worker（Stage 93）
 * 启动时一次性加载 hint-ai / rules / settlement / value-net / bot；
 * 接收 { taskId, type: 'play'|'bottom'|'bid'|'review', payload }，返回 { taskId, ok, result|error, elapsedMs }。
 * 硬脱敏：非庄家视角强制清空 bottomCards（含 payload.gs.bottomCards）。
 */
'use strict';
const { parentPort } = require('worker_threads');

require('./hint-ai');
require('./rules');
require('./settlement');
require('./value-net');

function toSeat(value) {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

function sanitizeBottomPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const p = payload;
  const gs = p.gs && typeof p.gs === 'object' ? p.gs : null;
  const player = p.player && typeof p.player === 'object' ? p.player : null;
  let mySeat = toSeat(p.mySeat !== undefined ? p.mySeat : (p.seat !== undefined ? p.seat : (player && player.seat)));
  let bankerSeat = toSeat(p.bankerSeat !== undefined ? p.bankerSeat : (gs && gs.bankerSeat));
  if (mySeat === null && gs) mySeat = toSeat(gs.mySeat);
  if (mySeat === null && player && typeof player.position === 'string') {
    const order = ['top', 'left', 'bottom', 'right'];
    const idx = order.indexOf(player.position);
    if (idx >= 0) mySeat = idx;
  }
  if (bankerSeat === null && gs && typeof gs.bankerPosition === 'string') {
    const order = ['top', 'left', 'bottom', 'right'];
    const idx = order.indexOf(gs.bankerPosition);
    if (idx >= 0) bankerSeat = idx;
  }
  const isIdleView = mySeat !== null && bankerSeat !== null && mySeat !== bankerSeat;
  const posIdle = !!(player && player.position && gs && gs.bankerPosition && player.position !== gs.bankerPosition);
  if (isIdleView || posIdle) {
    if ('bottomCards' in p) p.bottomCards = null;
    if (gs && 'bottomCards' in gs) gs.bottomCards = null;
    if (gs && gs.belief && typeof gs.belief === 'object' && 'bottomCards' in gs.belief) gs.belief.bottomCards = null;
    if (p.belief && typeof p.belief === 'object' && 'bottomCards' in p.belief) p.belief.bottomCards = null;
    if (p.view && typeof p.view === 'object' && 'bottomCards' in p.view) p.view.bottomCards = null;
  }
  if (p.replayData && typeof p.replayData === 'object' && p.seat !== undefined &&
    p.replayData.bankerSeat !== undefined && Number(p.seat) !== Number(p.replayData.bankerSeat)) {
    p.replayData.bottomCards = null;
  }
  return p;
}

function handlePlay(payload) {
  const p = payload || {};
  const bot = require('./bot');
  const player = p.player || { position: p.position, seat: p.seat, hand: p.hand };
  const gs = { ...(p.gs || {}), eventLoopLagMs: 0 };
  const options = { ...(p.options || {}), eventLoopLagMs: 0 };
  if (!Array.isArray(player.hand) || player.hand.length === 0) {
    return { cardIds: [], strategy: options.isVip ? 'vip' : 'basic', analysis: null };
  }
  return bot.getHintCards(player, gs, options);
}

function handleBottom(payload) {
  const p = payload || {};
  const bot = require('./bot');
  const player = p.player || { hand: p.hand || [] };
  const gs = p.gs || p;
  return bot.getAutoBuryCards(player, gs);
}

function handleBid(payload) {
  const p = payload || {};
  const bot = require('./bot');
  const player = p.player || { position: p.position, seat: p.seat, hand: p.hand };
  const gs = p.gs || p;
  if (p.mode === 'declare') {
    return { declare: bot.shouldBotDeclareJoker(player, gs) };
  }
  return bot.evaluateBidOrCounterForBot(player, gs);
}

function handleReview(payload) {
  const aiReview = require('./ai-review');
  return aiReview.analyzePayloadDirect(payload || {});
}

function dispatch(type, payload) {
  switch (type) {
    case 'play': return handlePlay(payload);
    case 'bottom': return handleBottom(payload);
    case 'bid': return handleBid(payload);
    case 'review': return handleReview(payload);
    default: throw new Error(`未知 AI worker 任务类型: ${type}`);
  }
}

if (parentPort) {
  parentPort.on('message', (msg) => {
    const taskId = msg && msg.taskId;
    const type = msg && msg.type;
    const startMs = Date.now();
    try {
      const payload = sanitizeBottomPayload(msg && msg.payload !== undefined ? msg.payload : {});
      const result = dispatch(type, payload);
      parentPort.postMessage({ taskId, ok: true, result, elapsedMs: Date.now() - startMs });
    } catch (err) {
      parentPort.postMessage({
        taskId,
        ok: false,
        error: err && err.message ? err.message : String(err),
        elapsedMs: Date.now() - startMs
      });
    }
  });
}

module.exports = { sanitizeBottomPayload };
