/**
 * Pikafish 象棋引擎桥接（UCI 协议）
 * 二进制与权重放在本目录，见 README.md
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { listBinaryCandidates: findBinaries, BaseEnginePool } = require('../base-pool');
const { createLogger } = require('../../shared/logger');
const log = createLogger('Pikafish');

const ENGINE_DIR = __dirname;

// ========== 默认配置 ==========
// 思考时间（秒）- 0 表示无限制，建议 5-30 秒获得合理的响应速度与棋力
let TIMEOUT_MS = Number(process.env.PIKAFISH_TIMEOUT_MS) || 10000;  // 默认 10 秒

// 搜索深度 - 控制引擎思考的层数，越高越强但越慢，建议 12-20
let SEARCH_DEPTH = Number(process.env.PIKAFISH_DEPTH) || 15;  // 默认 15 层

// 线程数 - 使用多核 CPU 加速，建议 2-4，过多反而降低效率
let THREADS = Math.max(1, Number(process.env.PIKAFISH_THREADS) || 2);  // 默认 2 线程

// 引擎池大小 - 并发引擎实例数量，支持多房间同时对局，建议 1-4
const POOL_SIZE = Math.max(1, Math.min(4, Number(process.env.PIKAFISH_POOL_SIZE) || 2));  // 默认 2 个实例

// Windows 优先级
const WIN_CANDIDATES = [
  'Pikafish.exe',
  'pikafish.exe',
  'Pikafish64.exe',
  'pikafish64.exe'
];

// Linux/Mac
const UNIX_CANDIDATES = [
  './Pikafish',
  './pikafish'
];

function candidateNames() {
  if (process.platform === 'win32') return WIN_CANDIDATES;
  return UNIX_CANDIDATES;
}

function listBinaryCandidates() {
  return findBinaries(ENGINE_DIR, candidateNames());
}

/**
 * @returns {{ ok: boolean, path?: string, reason?: string }}
 */
function getStatus() {
  if (_disabled) return { ok: false, reason: 'disabled' };
  const candidates = listBinaryCandidates();
  if (candidates.length) return { ok: true, path: candidates[0] };
  return { ok: false, reason: 'missing' };
}

/**
 * 中国象棋棋盘表示
 * 棋盘: 10行 x 9列
 * 红方在下（行0-4），黑方在上（行5-9）
 * 红方：车R 马N 象B 相A 将K 炮C 兵P（兵过河前只能前进，过河后可左右）
 * 黑方：车R 马N 象B 相A 将K 炮C 卒P
 *
 * FEN 格式（中国象棋）
 * rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1
 * 数字表示连续的空位
 * 小写=黑方，大写=红方
 * w/b = 红方/黑方走棋
 */

/**
 * 将内部棋盘转为 FEN 字符串
 * @param {number[][]} board 10x9 数组，0=空，1=红车，2=红马，3=红象，4=红士，5=红帅，6=红炮，7=红兵，8=黑车，9=黑马，10=黑象，11=黑士，12=黑将，13=黑炮，14=黑卒
 * @param {number} color 1=红方，2=黑方
 */
function boardToFen(board, color) {
  // 构建棋盘部分
  let fen = '';
  for (let r = 0; r < 10; r++) {
    let empty = 0;
    for (let c = 0; c < 9; c++) {
      const v = board[r][c];
      if (v === 0) {
        empty++;
      } else {
        if (empty > 0) {
          fen += empty;
          empty = 0;
        }
        fen += pieceToFen(v);
      }
    }
    if (empty > 0) fen += empty;
    if (r < 9) fen += '/';
  }

  // 红方先手用 w，黑方用 b
  const side = color === 1 ? 'w' : 'b';

  // 中国象棋 FEN 通常用 '- -' 表示无特殊状态
  return `${fen} ${side} - - 0 1`;
}

function pieceToFen(piece) {
  const map = {
    1: 'R', 2: 'N', 3: 'B', 4: 'A', 5: 'K', 6: 'C', 7: 'P',  // 红方
    8: 'r', 9: 'n', 10: 'b', 11: 'a', 12: 'k', 13: 'c', 14: 'p'  // 黑方
  };
  return map[piece] || '.';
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

function parseInfoScore(line) {
  const m = /\bscore\s+(cp|mate)\s+(-?\d+)\b/.exec(line);
  if (!m) return null;
  return { type: m[1], value: parseInt(m[2], 10) };
}

class PikafishProcess {
  constructor(binaryPath) {
    this.binaryPath = binaryPath;
    this.proc = null;
    this.buf = '';
    this.ready = false;
    this._lastScore = null;
    this._boot = this._start();
  }

  _start() {
    return new Promise((resolve, reject) => {
      const fail = (err) => {
        this.dead = true;
        this.ready = false;
        reject(err);
      };

      try {
        this.proc = spawn(this.binaryPath, [], {
          cwd: ENGINE_DIR,
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (err) {
        fail(err);
        return;
      }

      this.proc.stdout.setEncoding('utf8');
      this.proc.stderr.setEncoding('utf8');
      this.proc.stdout.on('data', (chunk) => this._onData(chunk));
      this.proc.stdin.on('error', fail);
      this.proc.on('error', fail);
      this.proc.on('exit', (code) => {
        this.dead = true;
        this.ready = false;
      });

      this.init().then(resolve).catch(fail);
    });
  }

  _onData(chunk) {
    this.buf += chunk;
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).replace(/\r$/, '');
      this.buf = this.buf.slice(idx + 1);
      this._handleLine(line);
    }
  }

  send(cmd) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error('Pikafish stdin 不可用');
    }
    this.proc.stdin.write(`${cmd}\n`);
  }

  kill() {
    try { this.proc && this.proc.kill(); } catch (_) {}
    this.dead = true;
  }

  async init() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Pikafish 初始化超时'));
        }
      }, 10000);

      this.send('uci');
      const checkLine = (line) => {
        if (line === 'uciok') {
          clearTimeout(timer);
          this.offLine = checkLine;
          settled = true;
          this.send(`setoption name Threads value ${THREADS}`);
          setTimeout(() => {
            this.ready = true;
            resolve();
          }, 100);
        }
      };
      this.onLine = checkLine;
      this._initResolve = resolve;
    });
  }

  _handleLine(line) {
    if (line.startsWith('info')) {
      const parsed = parseInfoScore(line);
      if (parsed) this._lastScore = parsed;
      if (typeof this._onInfo === 'function') {
        try { this._onInfo(line); } catch (_) {}
      }
    }
    // 只在收到最终结果时打印（减少日志）
    if (line.startsWith('bestmove')) {
      log.debug('结果:', line);
    }
    if (this.onLine) this.onLine(line);
    if (this._waiting && line.startsWith('bestmove')) {
      const w = this._waiting;
      this._waiting = null;
      w.resolve(line);
    }
  }

  _enqueue(fn) {
    const next = (this._queue || Promise.resolve()).then(fn, fn);
    this._queue = next.catch(() => {});
    return next;
  }

  /**
   * 寻找最佳走法
   * @param {number[][]} board 10x9 棋盘
   * @param {number} color 当前行棋方 1=红 2=黑
   * @returns {Promise<{from:{row:number,col:number},to:{row:number,col:number}}|null>}
   */
  bestMove(board, color) {
    return this._enqueue(async () => {
      await this._boot;
      if (!this.ready) throw new Error('Pikafish 未就绪');

      const fen = boardToFen(board, color);
      // 不打印 FEN，减少日志

      // 防止上一次分析残留 MultiPV
      this.send('setoption name MultiPV value 1');
      // 设置局面
      this.send(`position fen ${fen}`);
      this._lastScore = null;

      // 根据配置选择搜索方式
      if (TIMEOUT_MS > 0) {
        // 使用时间限制
        this.send(`go movetime ${TIMEOUT_MS}`);
      } else {
        // 使用深度限制
        this.send(`go depth ${SEARCH_DEPTH}`);
      }

      return new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          fn(value);
        };
        this._waiting = {
          resolve: (line) => {
            const move = parseBestMove(line);
            const score = this._lastScore || null;
            finish(resolve, move ? { ...move, score, winratePct: scoreToWinratePct(score) } : null);
          },
          reject: (err) => finish(reject, err)
        };

        // 超时保护：引擎思考时间 + 1秒缓冲
        const timeoutMs = TIMEOUT_MS > 0 ? TIMEOUT_MS + 1000 : 60000;
        timer = setTimeout(() => {
          if (this._waiting) {
            log.warn('思考超时');
            this._waiting = null;
            finish(resolve, null);
          }
        }, timeoutMs);
      });
    });
  }

  analyzePosition(board, color, options = {}) {
    const maxCandidates = Math.max(1, Math.min(5, options.maxCandidates || 3));
    const maxTimeMs = Math.max(200, Math.min(2000, options.maxTimeMs || 600));
    return this._enqueue(async () => {
      await this._boot;
      if (!this.ready) throw new Error('Pikafish 未就绪');

      const fen = boardToFen(board, color);
      const pvMap = new Map();
      const prevOnInfo = this._onInfo;
      const prevWaiting = this._waiting;
      this._onInfo = (line) => {
        const parsed = parseUciInfoLine(line);
        if (parsed && parsed.multipv <= maxCandidates) {
          pvMap.set(parsed.multipv, parsed);
        }
      };
      let forceTimer = null;
      let stopTimer = null;
      try {
        this.send(`setoption name MultiPV value ${maxCandidates}`);
        this.send(`position fen ${fen}`);
        this.send(`go movetime ${maxTimeMs}`);
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (forceTimer) { clearTimeout(forceTimer); forceTimer = null; }
            if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
            this._waiting = null;
            resolve();
          };
          this._waiting = {
            resolve: finish,
            reject: finish
          };
          forceTimer = setTimeout(() => {
            try { this.send('stop'); } catch (_) {}
            stopTimer = setTimeout(finish, 300);
          }, maxTimeMs + 1200);
        });
        return Array.from(pvMap.values())
          .sort((a, b) => a.multipv - b.multipv)
          .slice(0, maxCandidates);
      } finally {
        if (forceTimer) clearTimeout(forceTimer);
        if (stopTimer) clearTimeout(stopTimer);
        this._onInfo = prevOnInfo;
        this._waiting = prevWaiting || null;
        try { this.send('setoption name MultiPV value 1'); } catch (_) {}
      }
    });
  }
}

/**
 * 解析单步 UCI 走法（如 h2e2）
 * @param {string} moveStr
 * @returns {{from:{row:number,col:number},to:{row:number,col:number},uci:string}|null}
 */
function parseUciMove(moveStr) {
  if (typeof moveStr !== 'string' || (moveStr.length !== 4 && moveStr.length !== 5)) return null;
  const fromCol = moveStr.charCodeAt(0) - 97;
  const fromRank = parseInt(moveStr[1], 10);
  const toCol = moveStr.charCodeAt(2) - 97;
  const toRank = parseInt(moveStr[3], 10);
  if (!Number.isInteger(fromCol) || !Number.isInteger(fromRank) ||
      !Number.isInteger(toCol) || !Number.isInteger(toRank)) return null;
  if (fromCol < 0 || fromCol > 8 || toCol < 0 || toCol > 8) return null;
  if (fromRank < 0 || fromRank > 9 || toRank < 0 || toRank > 9) return null;
  return {
    from: { row: 9 - fromRank, col: fromCol },
    to: { row: 9 - toRank, col: toCol },
    uci: moveStr.slice(0, 4)
  };
}

/**
 * 解析 UCI bestmove 行
 * @param {string} line 例如 "bestmove e2e0"
 * @returns {{from:{row:number,col:number},to:{row:number,col:number}}|null}
 */
function parseBestMove(line) {
  const match = line.match(/^bestmove\s+(\w+)/);
  if (!match) return null;
  return parseUciMove(match[1]);
}

/**
 * 解析 Pikafish MultiPV info 行
 * @param {string} line
 * @returns {object|null}
 */
function parseUciInfoLine(line) {
  if (typeof line !== 'string' || !line.startsWith('info ')) return null;
  if (/\b(?:upperbound|lowerbound)\b/.test(line)) return null;
  if (!line.includes(' score ') || !line.includes(' pv ')) return null;
  const score = parseInfoScore(line);
  if (!score) return null;
  const multipvMatch = /\bmultipv\s+(\d+)\b/.exec(line);
  const depthMatch = /\bdepth\s+(\d+)\b/.exec(line);
  const multipv = multipvMatch ? parseInt(multipvMatch[1], 10) : 1;
  const depth = depthMatch ? parseInt(depthMatch[1], 10) : 0;
  const pvMatch = /\bpv\s+([a-i]\d[a-i]\d(?:\s+[a-i]\d[a-i]\d)*)/.exec(line);
  if (!pvMatch) return null;
  const tokens = pvMatch[1].trim().split(/\s+/).slice(0, 6);
  const parsedPv = [];
  for (let i = 0; i < tokens.length; i++) {
    const move = parseUciMove(tokens[i]);
    if (!move) {
      if (i === 0) return null;
      break;
    }
    parsedPv.push(move);
  }
  if (parsedPv.length === 0) return null;
  return {
    multipv,
    depth,
    from: parsedPv[0].from,
    to: parsedPv[0].to,
    uci: parsedPv[0].uci,
    score,
    winratePct: scoreToWinratePct(score),
    pv: parsedPv
  };
}

/**
 * 校验 POST /api/xiangqi/analyze 入参（纯函数，供路由与单测复用）
 * @param {*} body
 * @returns {{ok:boolean,error?:string,board?:number[][],currentColor?:number}}
 */
function validateXiangqiAnalyzeRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: '请求体格式不正确' };
  }
  const { board, currentColor } = body;
  if (currentColor !== 1 && currentColor !== 2) {
    return { ok: false, error: 'currentColor 必须为 1 或 2' };
  }
  if (!Array.isArray(board) || board.length !== 10) {
    return { ok: false, error: 'board 必须为 10 行 × 9 列' };
  }
  const normalized = [];
  for (let r = 0; r < 10; r++) {
    const row = board[r];
    if (!Array.isArray(row) || row.length !== 9) {
      return { ok: false, error: `第 ${r + 1} 行必须为 9 列` };
    }
    const out = [];
    for (let c = 0; c < 9; c++) {
      const v = row[c];
      if (!Number.isInteger(v) || v < 0 || v > 14) {
        return { ok: false, error: `第 ${r + 1} 行第 ${c + 1} 列棋子值非法（0..14）` };
      }
      out.push(v);
    }
    normalized.push(out);
  }
  return { ok: true, board: normalized, currentColor };
}

class EnginePool extends BaseEnginePool {
  constructor(binaryPath, size) {
    super({
      maxSize: size,
      name: 'Pikafish',
      createEngine: () => new PikafishProcess(binaryPath)
    });
    this.binaryPath = binaryPath;
  }

  bestMove(board, color) {
    return this.run((engine) => engine.bestMove(board, color));
  }

  analyzePosition(board, color, options) {
    return this.run((engine) => engine.analyzePosition(board, color, options));
  }
}

let _pool = null;
let _activeBinary = null;
let _disabled = process.env.PIKAFISH_ENABLED === '0';

function isAvailable() {
  return getStatus().ok;
}

/**
 * @param {number[][]} board
 * @param {number} color 1=红方，2=黑方
 * @returns {Promise<{from:{row:number,col:number},to:{row:number,col:number}}|null>}
 */
async function findBestMove(board, color) {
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
      const move = await _pool.bestMove(board, color);
      if (_activeBinary !== bin) {
        console.log(`[Pikafish] 使用引擎: ${path.basename(bin)}`);
        _activeBinary = bin;
      }
      return move;
    } catch (e) {
      console.error(`[Pikafish] ${path.basename(bin)} 失败:`, e.message);
      _pool = null;
    }
  }
  return null;
}

/**
 * 分析当前局面的候选走法（仅返回 Pikafish 真实引擎输出）
 * @param {number[][]} board
 * @param {number} color 1=红方，2=黑方
 * @param {{maxCandidates?:number,maxTimeMs?:number}} [options]
 * @returns {Promise<Array<object>|null>}
 */
async function analyzePosition(board, color, options = {}) {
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
      const result = await _pool.analyzePosition(board, color, options);
      if (_activeBinary !== bin) {
        console.log(`[Pikafish] 使用引擎: ${path.basename(bin)}`);
        _activeBinary = bin;
      }
      return result;
    } catch (e) {
      console.error(`[Pikafish] ${path.basename(bin)} 分析失败:`, e.message);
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
    depth: SEARCH_DEPTH,
    timeoutSec: TIMEOUT_MS / 1000,  // 返回秒而不是毫秒
    threads: THREADS,
    poolSize: POOL_SIZE
  };
}

/**
 * 更新引擎配置（运行时动态调整）
 * @param {object} config - { depth?: number, timeoutMs?: number, threads?: number }
 * @returns {boolean} 是否更新成功
 */
function updateConfig(config) {
  try {
    if (config.depth !== undefined) {
      SEARCH_DEPTH = Math.max(1, Math.min(30, config.depth));
      console.log(`[Pikafish] 搜索深度更新为: ${SEARCH_DEPTH}`);
    }
    
    if (config.timeoutSec !== undefined) {
      // 改为秒单位，转换为毫秒
      TIMEOUT_MS = Math.max(0, config.timeoutSec * 1000);
      console.log(`[Pikafish] 超时时间更新为: ${config.timeoutSec}秒 (0=无限制)`);
    }
    
    if (config.threads !== undefined) {
      THREADS = Math.max(1, Math.min(16, config.threads));
      console.log(`[Pikafish] 线程数更新为: ${THREADS}`);
      
      // 重启引擎池以应用新的线程数
      if (_pool) {
        console.log('[Pikafish] 配置已更新，将在下次对局时生效');
        try { _pool.shutdown(); } catch (_) {}
        _pool = null;
        _activeBinary = null;
      }
    }
    
    return true;
  } catch (e) {
    console.error('[Pikafish] 配置更新失败:', e.message);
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
  parseUciMove,
  parseUciInfoLine,
  validateXiangqiAnalyzeRequest,
  scoreToWinratePct,
  parseInfoScore
};
