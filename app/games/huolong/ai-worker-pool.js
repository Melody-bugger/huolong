/**
 * 攉龙 AI 独立 worker_threads 线程池（Stage 93）
 * - 维护 idleWorkers + FIFO taskQueue（MAX_QUEUE=64）
 * - 单任务硬超时 timeoutMs=1500ms：超时 reject 并销毁重建卡死 Worker
 * - Worker 非 0 退出自动补起新 Worker
 * - 队列满返回 { degraded: true, reason: 'queue_full' } 由调用方主线程降级兜底
 * - 传入数据严格 JSON 可序列化快照（禁止 Room / Socket 等对象）
 */
'use strict';
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

const _envWorkers = Number(process.env.HUOLONG_AI_WORKERS);
const POOL_SIZE = (Number.isInteger(_envWorkers) && _envWorkers >= 1)
  ? Math.min(_envWorkers, 4)
  : Math.max(2, Math.min(os.cpus().length - 1, 4));
const MAX_QUEUE = 64;
const DEFAULT_TIMEOUT_MS = 1500;

let poolState = null;
let taskSeq = 0;

function createSlot(state) {
  const worker = new Worker(path.join(__dirname, 'ai-worker.js'));
  const slot = { worker, busy: false, task: null, dead: false, state };
  worker.on('message', (msg) => onWorkerMessage(slot, msg));
  worker.on('error', (err) => onWorkerBroken(slot, err));
  worker.on('exit', (code) => {
    if (slot.dead) return;
    onWorkerBroken(slot, new Error(`AI worker exited with code ${code}`));
  });
  return slot;
}

function settleTask(task, ok, value) {
  if (!task || task.settled) return;
  task.settled = true;
  if (task.timer) clearTimeout(task.timer);
  if (ok) task.resolve(value);
  else task.reject(value instanceof Error ? value : new Error(String(value)));
}

function removeSlot(slot) {
  const state = slot.state;
  if (!state) return;
  const idx = state.slots.indexOf(slot);
  if (idx >= 0) state.slots.splice(idx, 1);
}

function onWorkerMessage(slot, msg) {
  if (slot.dead || !slot.task) return;
  const task = slot.task;
  if (!msg || msg.taskId !== task.taskId) return;
  slot.task = null;
  slot.busy = false;
  if (msg.ok) {
    settleTask(task, true, msg.result);
  } else {
    settleTask(task, false, new Error(msg.error || 'AI worker error'));
  }
  dispatchNext(slot.state);
}

function onWorkerBroken(slot, err) {
  if (slot.dead) return;
  slot.dead = true;
  const state = slot.state;
  const task = slot.task;
  slot.task = null;
  slot.busy = false;
  removeSlot(slot);
  try { slot.worker.terminate().catch(() => {}); } catch (_e) { /* ignore */ }
  if (task && !task.settled) {
    settleTask(task, false, err instanceof Error ? err : new Error(String(err)));
  }
  if (state && !state.shuttingDown && poolState === state) {
    try {
      state.slots.push(createSlot(state));
    } catch (_e) { /* next dispatch will report if no slot */ }
    dispatchNext(state);
  }
}

function handleTimeout(slot) {
  if (slot.dead) return;
  const task = slot.task;
  slot.dead = true;
  slot.task = null;
  slot.busy = false;
  const state = slot.state;
  removeSlot(slot);
  settleTask(task, false, new Error(`AI worker timeout after ${task && task.timeoutMs ? task.timeoutMs : DEFAULT_TIMEOUT_MS}ms`));
  try { slot.worker.terminate().catch(() => {}); } catch (_e) { /* ignore */ }
  if (state && !state.shuttingDown && poolState === state) {
    try {
      state.slots.push(createSlot(state));
    } catch (_e) { /* ignore */ }
    dispatchNext(state);
  }
}

function runJob(slot, job) {
  slot.busy = true;
  const taskId = `ai_${++taskSeq}`;
  const task = {
    taskId,
    type: job.type,
    timeoutMs: job.timeoutMs,
    resolve: job.resolve,
    reject: job.reject,
    settled: false
  };
  const timer = setTimeout(() => handleTimeout(slot), job.timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  task.timer = timer;
  slot.task = task;
  try {
    slot.worker.postMessage({ taskId, type: job.type, payload: job.payload });
  } catch (err) {
    onWorkerBroken(slot, err);
  }
}

function dispatchNext(state) {
  if (!state || state.shuttingDown) return;
  while (state.queue.length > 0) {
    const slot = state.slots.find((s) => !s.busy && !s.dead);
    if (!slot) return;
    const job = state.queue.shift();
    runJob(slot, job);
  }
}

function initPool(poolSize) {
  if (poolState && !poolState.shuttingDown) return poolState;
  const size = Math.max(1, Math.floor(Number(poolSize) || POOL_SIZE));
  const state = { poolSize: size, slots: [], queue: [], shuttingDown: false };
  poolState = state;
  for (let i = 0; i < size; i++) state.slots.push(createSlot(state));
  return state;
}

function getPoolSize() {
  return poolState ? poolState.poolSize : POOL_SIZE;
}

function requestAiDecision(task, options = {}) {
  const timeoutRaw = Number(options && options.timeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_TIMEOUT_MS;
  const isTaskEnvelope = task && typeof task === 'object' && (task.type !== undefined || task.payload !== undefined);
  const type = isTaskEnvelope && task.type !== undefined ? String(task.type) : 'play';
  const rawPayload = isTaskEnvelope && task.payload !== undefined ? task.payload : task;
  let payload;
  try {
    payload = JSON.parse(JSON.stringify(rawPayload === undefined ? null : rawPayload));
  } catch (err) {
    return Promise.reject(new Error(`AI payload 必须为纯 JSON 可序列化快照: ${err && err.message ? err.message : String(err)}`));
  }
  const state = initPool(options && options.poolSize);
  if (!state || state.shuttingDown) return Promise.resolve({ degraded: true, reason: 'pool_shutdown' });
  // 队列满保护：无空闲 Worker 且等待队列已达上限时返回降级标识（不阻塞、不抛异常）
  const hasIdle = state.slots.some((s) => !s.busy && !s.dead);
  if (!hasIdle && state.queue.length >= MAX_QUEUE) {
    return Promise.resolve({ degraded: true, reason: 'queue_full' });
  }
  return new Promise((resolve, reject) => {
    state.queue.push({ type, payload, timeoutMs, resolve, reject });
    dispatchNext(state);
  });
}

async function shutdownPool() {
  const state = poolState;
  if (!state) return;
  state.shuttingDown = true;
  const queued = state.queue.splice(0);
  for (const job of queued) job.reject(new Error('AI worker pool shutdown'));
  const slots = state.slots.splice(0);
  for (const slot of slots) {
    slot.dead = true;
    const task = slot.task;
    slot.task = null;
    if (task) settleTask(task, false, new Error('AI worker pool shutdown'));
    try { await slot.worker.terminate(); } catch (_e) { /* ignore */ }
  }
  if (poolState === state) poolState = null;
}

module.exports = {
  POOL_SIZE,
  MAX_QUEUE,
  DEFAULT_TIMEOUT_MS,
  initPool,
  getPoolSize,
  requestAiDecision,
  shutdownPool
};
