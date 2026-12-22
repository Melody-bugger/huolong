/**
 * Rapfi 五子棋引擎桥接（Piskvork 协议）
 * 二进制与权重放在本目录，见 README.md
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { isExecutable, listBinaryCandidates: findBinaries, BaseEnginePool } = require('../base-pool');
const { createLogger } = require('../../shared/logger');
const log = createLogger('Rapfi');

const ENGINE_DIR = __dirname;
const BOARD_SIZE = 15;

// ========== 默认配置 ==========
// 思考时间（毫秒）- 必须 > 0，否则引擎会乱下！
// Piskvork 协议中 timeout_turn=0 表示尽快下棋（只做静态评估），会导致乱下
let TIMEOUT_MS = Number(process.env.RAPFI_TIMEOUT_MS) || 10000;  // 默认 10 秒（10,000ms）

// 引擎池大小 - 并发引擎实例数量，支持多房间同时对局
let POOL_SIZE = Math.max(1, Math.min(8, Number(process.env.RAPFI_POOL_SIZE) || 2));  // 默认 2 个实例

// 读取缓冲时间（毫秒）- 等待引擎输出的最长时间
const READ_BUFFER_MS = Number(process.env.RAPFI_READ_BUFFER_MS) || 3000;

// avx2 优先（更快）；启动失败会自动回退后面的 sse
const LINUX_CANDIDATES = [
  'pbrain-rapfi-linux-clang-avx2',
  'pbrain-rapfi-linux-clang-sse',
  'pbrain-rapfi-linux-clang-avxvnni',
  'pbrain-rapfi-linux-clang-avx512',
  'pbrain-rapfi-linux-clang-avx512vnni'
];

const WIN_CANDIDATES = [
  'pbrain-rapfi-windows-sse.exe',
  'pbrain-rapfi-windows-avx2.exe',
  'pbrain-rapfi-windows-avxvnni.exe',
  'pbrain-rapfi-windows-avx512.exe',
  'pbrain-rapfi-windows-avx512vnni.exe'
];

function candidateNames() {
  if (process.platform === 'linux') return LINUX_CANDIDATES;
  if (process.platform === 'win32') return WIN_CANDIDATES;
  if (process.platform === 'darwin') return ['pbrain-rapfi-macos-apple-silicon'];
  return [];
}

function listBinaryCandidates() {
  return findBinaries(ENGINE_DIR, candidateNames());
}

/** @returns {{ ok: boolean, path?: string, reason?: string }} */
function getStatus() {
  if (_disabled) return { ok: false, reason: 'disabled' };
  const candidates = listBinaryCandidates();
  if (candidates.length) return { ok: true, path: candidates[0] };
  let foundNotExec = null;
  for (const name of candidateNames()) {
    const p = path.join(ENGINE_DIR, name);
    if (!fs.existsSync(p)) continue;
    if (process.platform !== 'win32' && !isExecutable(p)) foundNotExec = p;
  }
  if (foundNotExec) return { ok: false, reason: 'noexec', path: foundNotExec };
  return { ok: false, reason: 'missing' };
}

function scoreToWinratePct(score) {
  if (!score) return null;
  if (score.type === 'mate') {
    if (score.value > 0) return 99;
    if (score.value < 0) return 1;
    return null;
  }
  if (score.type === 'cp') {
    const cp = Number(score.value);
    if (!Number.isFinite(cp)) return null;
    return Math.round(100 / (1 + Math.exp(-cp / 300)));
  }
  return null;
}

function parseRapfiEval(line) {
  if (!line || !/\bev\b/i.test(line)) return null;
  const m = /\bev\s+([+-]?M)?(-?\d+)/i.exec(line);
  if (!m) return null;
  if (m[1]) {
    const sign = m[1].startsWith('-') ? -1 : 1;
    return { type: 'mate', value: sign * Math.abs(parseInt(m[2], 10)) };
  }
  const cp = parseInt(m[2], 10);
  return Number.isFinite(cp) ? { type: 'cp', value: cp } : null;
}

/**
 * 解析五子棋代数坐标（不跳过 I 列）
 * @param {string} token 例如 h8 / i9
 * @param {number} [boardSize=15]
 * @param {boolean} [invertRow=false]
 * @returns {{row:number,col:number,label:string}|null}
 */
function parseGomokuAlgebraic(token, boardSize = 15, invertRow = false) {
  if (typeof token !== 'string') return null;
  const m = /^([a-oA-O])(\d{1,2})$/.exec(token);
  if (!m) return null;
  const col = token.toLowerCase().charCodeAt(0) - 97;
  const num = parseInt(m[2], 10);
  if (!Number.isInteger(num) || num < 1 || num > boardSize) return null;
  const row = invertRow ? (boardSize - num) : (num - 1);
  if (row < 0 || row >= boardSize || col < 0 || col >= boardSize) return null;
  return { row, col, label: token.toUpperCase() };
}

/**
 * 解析 Rapfi MESSAGE 行（含 ev 评分与 pv 坐标）
 * @param {string} line
 * @param {number} [boardSize=15]
 * @returns {{score:object,winratePct:number|null,pvTokens:string[]}|null}
 */
function parseRapfiMessage(line, boardSize = 15) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!/^MESSAGE\b/i.test(trimmed)) return null;
  let score = parseRapfiEval(trimmed);
  if (!score) {
    const m = /\beval\s+([+-]?M)?(-?\d+)\b/i.exec(trimmed);
    if (m) {
      if (m[1]) {
        const sign = m[1].startsWith('-') ? -1 : 1;
        score = { type: 'mate', value: sign * Math.abs(parseInt(m[2], 10)) };
      } else {
        const cp = parseInt(m[2], 10);
        score = Number.isFinite(cp) ? { type: 'cp', value: cp } : null;
      }
    }
  }
  if (!score) return null;
  const pvMatch = /\bpv\s+([a-oA-O]\d{1,2}(?:\s+[a-oA-O]\d{1,2})*)/i.exec(trimmed);
  let rawTokens = [];
  if (pvMatch) {
    rawTokens = pvMatch[1].trim().split(/\s+/);
  } else {
    const segments = trimmed.split('|');
    const tail = segments[segments.length - 1].trim();
    rawTokens = tail ? tail.split(/\s+/) : [];
  }
  const pvTokens = rawTokens
    .filter(t => parseGomokuAlgebraic(t, boardSize, false) || parseGomokuAlgebraic(t, boardSize, true))
    .slice(0, 6);
  return {
    score,
    winratePct: scoreToWinratePct(score),
    pvTokens
  };
}

/**
 * 校验 POST /api/gomoku/analyze 入参（纯函数，供路由与单测复用）
 * @param {*} body
 * @returns {{ok:boolean,error?:string,moves?:Array<{row:number,col:number,color:number}>,currentColor?:number}}
 */
function validateGomokuAnalyzeRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: '请求体格式不正确' };
  }
  const { moves, currentColor } = body;
  if (currentColor !== 1 && currentColor !== 2) {
    return { ok: false, error: 'currentColor 必须为 1 或 2' };
  }
  if (!Array.isArray(moves)) {
    return { ok: false, error: 'moves 必须为数组' };
  }
  if (moves.length > 225) {
    return { ok: false, error: '手数过多，最多 225 手' };
  }
  const normalized = [];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      return { ok: false, error: `第 ${i + 1} 手格式不正确` };
    }
    if (m.color !== 1 && m.color !== 2) {
      return { ok: false, error: `第 ${i + 1} 手 color 必须为 1 或 2` };
    }
    if (!Number.isInteger(m.row) || m.row < 0 || m.row >= BOARD_SIZE) {
      return { ok: false, error: `第 ${i + 1} 手 row 超出范围（0..${BOARD_SIZE - 1}）` };
    }
    if (!Number.isInteger(m.col) || m.col < 0 || m.col >= BOARD_SIZE) {
      return { ok: false, error: `第 ${i + 1} 手 col 超出范围（0..${BOARD_SIZE - 1}）` };
    }
    normalized.push({ row: m.row, col: m.col, color: m.color });
  }
  return { ok: true, moves: normalized, currentColor };
}

class RapfiProcess {
  constructor(binaryPath) {
    this.binaryPath = binaryPath;
    this.proc = null;
    this.buf = '';
    this.stderrBuf = '';
    this.lineQueue = [];
    this.lineWaiters = [];
    this.dead = false;
    this.ready = false;
    this._lastScore = null;
    this._boot = this._start();
  }

  _start() {
    return new Promise((resolve, reject) => {
      const fail = (err) => {
        if (this.dead && this._bootSettled) return;
        this.dead = true;
        this.ready = false;
        const hint = this.stderrBuf.trim();
        const base = err && err.message ? err.message : String(err);
        const msg = hint ? `${base} | ${hint.slice(0, 300)}` : base;
        while (this.lineWaiters.length) {
          const w = this.lineWaiters.shift();
          w.reject(new Error(`Rapfi 启动失败: ${msg}`));
        }
        reject(new Error(`Rapfi 启动失败: ${msg}`));
      };

      try {
        this.proc = spawn(this.binaryPath, [], {
          cwd: ENGINE_DIR,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true
        });
      } catch (err) {
        fail(err);
        return;
      }

      this.proc.stdout.setEncoding('utf8');
      this.proc.stderr.setEncoding('utf8');
      this.proc.stdout.on('data', (chunk) => this._onData(chunk));
      this.proc.stderr.on('data', (chunk) => {
        this.stderrBuf += chunk;
      });
      this.proc.stdin.on('error', fail);
      this.proc.on('error', fail);
      this.proc.on('exit', (code, signal) => {
        const booting = !this._bootSettled;
        this.dead = true;
        this.ready = false;
        const hint = this.stderrBuf.trim();
        const msg = hint
          ? `Rapfi 进程已退出 code=${code} signal=${signal || ''} | ${hint.slice(0, 300)}`
          : `Rapfi 进程已退出 code=${code} signal=${signal || ''}`;
        while (this.lineWaiters.length) {
          const w = this.lineWaiters.shift();
          w.reject(new Error(msg));
        }
        if (booting) fail(new Error(msg));
      });

      this.init().then(resolve).catch(fail);
    }).then((v) => {
      this._bootSettled = true;
      return v;
    }).catch((e) => {
      this._bootSettled = true;
      throw e;
    });
  }

  _onData(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).replace(/\r$/, '').trim();
      this.buf = this.buf.slice(idx + 1);
      const w = this.lineWaiters.shift();
      // 没有等待者时入队缓存，否则一次到达多行会把坐标行丢掉
      if (w) w.resolve(line);
      else this.lineQueue.push(line);
    }
  }

  readLine(ms) {
    if (this.lineQueue.length) return Promise.resolve(this.lineQueue.shift());
    if (this.dead) return Promise.reject(new Error('Rapfi 进程未运行'));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      this.lineWaiters.push(waiter);
      if (ms > 0) {
        setTimeout(() => {
          const i = this.lineWaiters.indexOf(waiter);
          if (i >= 0) {
            this.lineWaiters.splice(i, 1);
            reject(new Error('Rapfi 读取超时'));
          }
        }, ms).unref();
      }
    });
  }

  send(cmd) {
    if (this.dead || !this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error('Rapfi stdin 不可用');
    }
    if (!this.proc.stdin.writable) {
      throw new Error('Rapfi stdin 不可写');
    }
    try {
      this.proc.stdin.write(`${cmd}\n`);
    } catch (err) {
      this.dead = true;
      throw new Error(`Rapfi 写入失败: ${err.message}`);
    }
  }

  kill() {
    try { this.proc && this.proc.kill(); } catch (_) {}
    this.dead = true;
  }

  async init() {
    this.send(`START ${BOARD_SIZE}`);
    await this._drainStartup();
    
    // 配置引擎参数（标准 Piskvork 协议）
    // timeout_turn: 毫秒为单位，0=尽快下棋（可能乱下），建议 >= 1000
    if (TIMEOUT_MS > 0) {
      this.send(`INFO timeout_turn ${TIMEOUT_MS}`);
    } else {
      // 避免 0 导致乱下，使用最小值
      this.send(`INFO timeout_turn 1000`);
    }
    this.send('INFO rule 1');  // 五子棋标准规则（连续五子获胜）
    this.send('INFO game_type 0');  // 对手是人类
    this.ready = true;
  }

  async _drainStartup() {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const line = await this.readLine(Math.max(50, deadline - Date.now()));
      if (line.toUpperCase() === 'OK') return;
    }
    throw new Error('Rapfi 启动未收到 OK');
  }

  async _readCoord(deadline) {
    const pat = /^(-?\d+)\s*,\s*(-?\d+)\s*$/;
    while (Date.now() < deadline) {
      const line = await this.readLine(Math.max(50, deadline - Date.now()));
      const parsedEval = parseRapfiEval(line);
      if (parsedEval) this._lastScore = parsedEval;
      const m = pat.exec(line);
      if (!m) continue;
      const col = parseInt(m[1], 10);
      const row = parseInt(m[2], 10);
      if (row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE) {
        return { row, col };
      }
    }
    throw new Error('Rapfi 未返回合法坐标');
  }

  _enqueue(fn) {
    const next = (this._queue || Promise.resolve()).then(fn, fn);
    this._queue = next.catch(() => {});
    return next;
  }

  bestMove(moveHistory) {
    return this._enqueue(() => this._bestMoveImpl(moveHistory));
  }

  async _bestMoveImpl(moveHistory) {
    await this._boot;
    if (!this.ready || this.dead) throw new Error('Rapfi 未就绪');
    this.lineQueue.length = 0; // 丢掉上一手残留的输出，避免误读旧坐标
    this._lastScore = null;
    
    this.send('BOARD');
    const moves = moveHistory || [];
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const player = m.color || (i % 2 === 0 ? 1 : 2);
      const cmd = `${m.col},${m.row},${player}`;
      this.send(cmd);
    }
    this.send('DONE');
    // TIMEOUT_MS 为 0 表示无超时限制，使用较长的读取超时
    const deadline = TIMEOUT_MS > 0 
      ? Date.now() + TIMEOUT_MS + READ_BUFFER_MS 
      : Date.now() + 60000; // 无超时限制时，使用 60 秒
    const result = await this._readCoord(deadline);
    const score = this._lastScore || null;
    const output = { ...result, score, winratePct: scoreToWinratePct(score) };
    log.debug('结果:', output.col, output.row);
    return output;
  }

  analyzePosition(moveHistory, options = {}) {
    return this._enqueue(() => this._analyzePositionImpl(moveHistory, options));
  }

  async _analyzePositionImpl(moveHistory, options = {}) {
    const maxCandidates = Math.max(1, Math.min(5, options.maxCandidates || 3));
    const maxTimeMs = Math.max(200, Math.min(1500, options.maxTimeMs || 500));
    await this._boot;
    if (!this.ready || this.dead) throw new Error('Rapfi 未就绪');
    this.lineQueue.length = 0;
    this._lastScore = null;
    const rawMessages = [];
    let finalCoord = null;
    try {
      this.send(`INFO timeout_turn ${maxTimeMs}`);
      this.send('BOARD');
      const moves = moveHistory || [];
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const player = m.color || (i % 2 === 0 ? 1 : 2);
        this.send(`${m.col},${m.row},${player}`);
      }
      this.send('DONE');
      const deadline = Date.now() + maxTimeMs + 1500;
      const coordPat = /^(-?\d+)\s*,\s*(-?\d+)\s*$/;
      while (Date.now() < deadline) {
        let line;
        try {
          line = await this.readLine(Math.max(50, deadline - Date.now()));
        } catch (_) {
          break;
        }
        const msg = parseRapfiMessage(line, BOARD_SIZE);
        if (msg) {
          rawMessages.push(msg);
          if (msg.score) this._lastScore = msg.score;
        }
        const cm = coordPat.exec(String(line || '').trim());
        if (cm) {
          const col = parseInt(cm[1], 10);
          const row = parseInt(cm[2], 10);
          if (row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE) {
            finalCoord = { row, col };
            break;
          }
        }
      }
    } finally {
      try {
        this.send(`INFO timeout_turn ${TIMEOUT_MS > 0 ? TIMEOUT_MS : 1000}`);
      } catch (_) {}
    }

    let invertRow = false;
    if (finalCoord) {
      for (let i = rawMessages.length - 1; i >= 0; i--) {
        const toks = rawMessages[i].pvTokens;
        if (!Array.isArray(toks) || !toks.length) continue;
        const normal = parseGomokuAlgebraic(toks[0], BOARD_SIZE, false);
        const inverted = parseGomokuAlgebraic(toks[0], BOARD_SIZE, true);
        if (normal && normal.row === finalCoord.row && normal.col === finalCoord.col) {
          invertRow = false;
          break;
        }
        if (inverted && inverted.row === finalCoord.row && inverted.col === finalCoord.col) {
          invertRow = true;
          break;
        }
      }
    }

    const candMap = new Map();
    for (const msg of rawMessages) {
      const toks = Array.isArray(msg.pvTokens) ? msg.pvTokens : [];
      const pv = [];
      for (const tok of toks) {
        const parsed = parseGomokuAlgebraic(tok, BOARD_SIZE, invertRow);
        if (!parsed) continue;
        pv.push(parsed);
        if (pv.length >= 6) break;
      }
      if (!pv.length) continue;
      const root = pv[0];
      candMap.set(`${root.row},${root.col}`, {
        row: root.row,
        col: root.col,
        score: msg.score,
        winratePct: msg.winratePct,
        pv
      });
    }

    let first = null;
    const others = [];
    for (const cand of candMap.values()) {
      if (finalCoord && cand.row === finalCoord.row && cand.col === finalCoord.col) {
        first = cand;
      } else {
        others.push(cand);
      }
    }
    if (!first && finalCoord) {
      const fallbackMsg = rawMessages.length ? rawMessages[rawMessages.length - 1] : null;
      first = {
        row: finalCoord.row,
        col: finalCoord.col,
        score: fallbackMsg ? fallbackMsg.score : null,
        winratePct: fallbackMsg ? fallbackMsg.winratePct : null,
        pv: []
      };
    }
    others.sort((a, b) => {
      const av = typeof a.winratePct === 'number' ? a.winratePct : -Infinity;
      const bv = typeof b.winratePct === 'number' ? b.winratePct : -Infinity;
      return bv - av;
    });
    const ordered = first ? [first, ...others] : others;
    return ordered.slice(0, maxCandidates);
  }
}

class EnginePool extends BaseEnginePool {
  constructor(binaryPath, size) {
    super({
      maxSize: size,
      name: 'Rapfi',
      createEngine: () => new RapfiProcess(binaryPath)
    });
    this.binaryPath = binaryPath;
  }

  bestMove(moveHistory) {
    return this.run((engine) => engine.bestMove(moveHistory));
  }

  analyzePosition(moveHistory, options) {
    return this.run((engine) => engine.analyzePosition(moveHistory, options));
  }
}

let _pool = null;
let _activeBinary = null;
let _disabled = process.env.RAPFI_ENABLED === '0';

function isAvailable() {
  return getStatus().ok;
}

/**
 * @param {Array<{row:number,col:number,color?:number}>} moveHistory
 * @returns {Promise<{row:number,col:number}|null>}
 */
async function findBestMove(moveHistory) {
  if (_disabled) return null;
  const candidates = listBinaryCandidates();
  if (!candidates.length) return null;

  const startIdx = _activeBinary ? Math.max(0, candidates.indexOf(_activeBinary)) : 0;

  for (let i = startIdx; i < candidates.length; i++) {
    const bin = candidates[i];
    try {
      if (!_pool || _pool.binaryPath !== bin) {
        _pool = new EnginePool(bin, POOL_SIZE);
      }
      const move = await _pool.bestMove(moveHistory);
      if (_activeBinary !== bin) {
        console.log(`[Rapfi] 使用引擎: ${path.basename(bin)}`);
        _activeBinary = bin;
      }
      return move;
    } catch (e) {
      console.error(`[Rapfi] ${path.basename(bin)} 失败:`, e.message);
      _pool = null;
    }
  }
  return null;
}

/**
 * 分析当前局面的候选落点（仅返回 Rapfi 真实引擎输出）
 * @param {Array<{row:number,col:number,color?:number}>} moveHistory
 * @param {{maxCandidates?:number,maxTimeMs?:number}} [options]
 * @returns {Promise<Array<object>|null>}
 */
async function analyzePosition(moveHistory, options = {}) {
  if (_disabled) return null;
  const candidates = listBinaryCandidates();
  if (!candidates.length) return null;

  const startIdx = _activeBinary ? Math.max(0, candidates.indexOf(_activeBinary)) : 0;

  for (let i = startIdx; i < candidates.length; i++) {
    const bin = candidates[i];
    try {
      if (!_pool || _pool.binaryPath !== bin) {
        _pool = new EnginePool(bin, POOL_SIZE);
      }
      const result = await _pool.analyzePosition(moveHistory, options);
      if (_activeBinary !== bin) {
        console.log(`[Rapfi] 使用引擎: ${path.basename(bin)}`);
        _activeBinary = bin;
      }
      return result;
    } catch (e) {
      console.error(`[Rapfi] ${path.basename(bin)} 分析失败:`, e.message);
      _pool = null;
    }
  }
  return null;
}

/**
 * 获取当前配置
 * @returns {object} 当前配置
 */
function getConfig() {
  return {
    timeoutSec: TIMEOUT_MS / 1000,
    poolSize: POOL_SIZE
  };
}

/**
 * 更新引擎配置（运行时动态调整）
 * @param {object} config - { timeoutSec?: number, poolSize?: number }
 * @returns {boolean} 是否更新成功
 */
function updateConfig(config) {
  try {
    let needRestart = false;
    
    if (config.timeoutSec !== undefined) {
      // 确保最小值为 1 秒（1000ms），避免 timeout_turn 过小导致乱下
      TIMEOUT_MS = Math.max(1000, Number(config.timeoutSec) * 1000);
      console.log(`[Rapfi] 思考时间: ${TIMEOUT_MS / 1000}秒`);
      needRestart = true;
    }
    
    if (config.poolSize !== undefined) {
      POOL_SIZE = Math.max(1, Math.min(8, config.poolSize));
      console.log(`[Rapfi] 引擎池: ${POOL_SIZE} 个`);
      needRestart = true;
    }
    
    // 重启引擎池以应用新配置
    if (needRestart && _pool) {
      console.log('[Rapfi] 配置已更新');
      try { _pool.shutdown(); } catch (_) {}
      _pool = null;
      _activeBinary = null;
    }
    
    return true;
  } catch (e) {
    console.error('[Rapfi] 配置更新失败:', e.message);
    return false;
  }
}

function shutdown() {
  if (_pool) {
    try { _pool.shutdown(); } catch (_) {}
    _pool = null;
  }
  _activeBinary = null;
}

module.exports = {
  shutdown,
  isAvailable,
  getStatus,
  getConfig,
  updateConfig,
  findBestMove,
  analyzePosition,
  parseGomokuAlgebraic,
  parseRapfiMessage,
  validateGomokuAnalyzeRequest,
  scoreToWinratePct,
  parseRapfiEval
};
