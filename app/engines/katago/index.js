/**
 * KataGo 围棋引擎桥接（GTP 协议）
 * 二进制与权重放在本目录，见 README.md
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { isExecutable, listBinaryCandidates: findBinaries, BaseEnginePool } = require('../base-pool');

const ENGINE_DIR = __dirname;

// ========== 默认配置 ==========
// 思考时间（秒）- 0 表示无限制，建议 10-60 秒，围棋需要更多思考时间
let TIMEOUT_MS = Number(process.env.KATAGO_TIMEOUT_MS) || 20000;  // 默认 20 秒

// 最大访问次数 - 控制 MCTS 搜索的节点数，越高越强但越慢，建议 200-1000
let MAX_VISITS = Math.max(10, Number(process.env.KATAGO_MAX_VISITS) || 500);  // 默认 500 次访问

// 线程数 - 使用多核 CPU 加速神经网络推理，建议 2-8
let THREADS = Math.max(1, Number(process.env.KATAGO_THREADS) || 4);  // 默认 4 线程

// 棋盘大小 - 支持 9x9, 13x13, 19x19，标准为 19 路
const BOARD_SIZE = Math.min(19, Math.max(9, Number(process.env.KATAGO_BOARD_SIZE) || 19));  // 默认 19 路

// 引擎池大小 - 并发引擎实例数量，围棋引擎较重，建议 1-2
const POOL_SIZE = Math.max(1, Math.min(4, Number(process.env.KATAGO_POOL_SIZE || process.env.KATAFISH_POOL_SIZE) || 1));  // 默认 1 个实例

// KataGo 模型列表 - 按优先级排序
const MODEL_LIST = [
  {
    name: 'b10c384h6nbttflrs.bin',
    label: '小型模型 (快速)',
    desc: '42MB，速度快，适合快速对局',
    priority: 1
  },
  {
    name: 'kata1-tf3-b11c768-s11001M-d5973M.bin.gz',
    label: '大型模型 (强棋力)',
    desc: '211MB，最强棋力，适合高水平对局',
    priority: 2
  }
];

// 当前选中的模型
let _currentModelName = null;

/**
 * 获取所有可用的 KataGo 模型（合并预设清单与目录中自动下载的官方模型）
 * @returns {Array<{name: string, label: string, desc: string, exists: boolean}>}
 */
function getAvailableModels() {
  if (!fs.existsSync(ENGINE_DIR)) return [];
  const files = fs.readdirSync(ENGINE_DIR).filter(f => {
    const low = f.toLowerCase();
    return (low.endsWith('.bin') || low.endsWith('.bin.gz'))
      && !low.includes('tune')
      && !low.endsWith('.part');
  });

  const presetMap = new Map(MODEL_LIST.map(m => [m.name, m]));
  const items = files.map((name) => {
    const preset = presetMap.get(name);
    let sizeMB = 0;
    try {
      sizeMB = Math.round(fs.statSync(path.join(ENGINE_DIR, name)).size / (1024 * 1024));
    } catch (_) {}
    if (preset) {
      return { ...preset, sizeMB, exists: true };
    }
    const isLight = /b10c384|b10c512|b18c384/i.test(name);
    return {
      name,
      label: isLight ? `官方轻量模型 (${sizeMB || '?'}MB)` : `官方强力模型 (${sizeMB || '?'}MB)`,
      desc: `${sizeMB || '?'}MB，自动下载官方模型`,
      priority: isLight ? 1 : 2,
      sizeMB,
      exists: true
    };
  });

  return items.sort((a, b) => (a.priority - b.priority) || (a.sizeMB - b.sizeMB));
}

/**
 * 获取当前选中的模型名称
 */
function getCurrentModel() {
  if (_currentModelName) return _currentModelName;

  // 默认返回第一个存在的模型（按优先级与体积从小到大）
  const available = getAvailableModels();
  return available.length > 0 ? available[0].name : null;
}

/**
 * 设置当前使用的模型
 * @param {string} modelName 模型文件名
 * @returns {boolean} 是否设置成功
 */
function setCurrentModel(modelName) {
  const raw = String(modelName || '').trim();
  // 严格安全校验：禁止任何路径穿越与非法字符，仅允许单层 .bin / .bin.gz 文件名
  if (!raw || raw.includes('/') || raw.includes('\\') || raw.includes('..') || !/^[A-Za-z0-9._-]+\.bin(?:\.gz)?$/i.test(raw)) {
    console.error(`[KataGo] 非法模型名称: ${modelName}`);
    return false;
  }
  const available = getAvailableModels();
  if (!available.some(m => m.name === raw)) {
    console.error(`[KataGo] 模型不存在或未就绪: ${raw}`);
    return false;
  }
  _currentModelName = raw;
  console.log(`[KataGo] 已切换模型: ${raw}`);
  return true;
}

/**
 * 获取模型文件路径
 */
function getModelPath() {
  const modelName = getCurrentModel();
  if (modelName) {
    return path.join(ENGINE_DIR, modelName);
  }
  return null;
}

// Windows 优先级
const WIN_CANDIDATES = [
  'katago.exe',
  'KataGo.exe'
];

// Linux/Mac
const UNIX_CANDIDATES = [
  './katago',
  './KataGo'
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
 * GTP 坐标转换
 * GTP 列: A-T (跳过 I)，行: 1-19
 * 内部: row 0-18, col 0-18
 */
function gtpToCoord(gtp) {
  if (!gtp) return null;
  const s = String(gtp).trim().toUpperCase();
  if (s === 'PASS' || s === 'RESIGN') return null;
  if (!/^[A-HJ-T](1[0-9]|[1-9])$/.test(s)) return null; // 跳过 I，仅限 1..19
  const col = s.charCodeAt(0) - 65;
  const row = parseInt(s.slice(1), 10) - 1;
  const actualCol = col > 8 ? col - 1 : col;
  const r = BOARD_SIZE - 1 - row;
  if (r < 0 || r >= BOARD_SIZE || actualCol < 0 || actualCol >= BOARD_SIZE) return null;
  return { row: r, col: actualCol };
}

function coordToGtp(row, col) {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
    return 'pass';
  }
  const actualCol = col >= 8 ? col + 1 : col;  // 跳过 I
  const colLetter = String.fromCharCode('A'.charCodeAt(0) + actualCol);
  const rowNumber = BOARD_SIZE - row;
  return `${colLetter}${rowNumber}`;
}

function extractWinratePct(line) {
  if (!line || !/winrate/i.test(line)) return null;
  const m = /winrate\s*[:=]?\s*([0-9]*\.?[0-9]+)\s*(%?)/i.exec(line);
  if (!m) return null;
  let v = parseFloat(m[1]);
  if (!Number.isFinite(v)) return null;
  if (m[2] !== '%' && v <= 1) v *= 100;
  return Math.max(0, Math.min(100, Math.round(v * 10) / 10));
}

/**
 * 解析 KataGo kata-analyze 输出的 `info move ...` 行（可包含多个 info move 片段）
 * @param {string} line
 * @param {number} [maxCandidates=5]
 * @returns {Array<{row:number,col:number,gtp:string,winratePct:number|null,scoreLead:number|null,visits:number,pv:string[]}>}
 */
function parseKataAnalyzeLine(line, maxCandidates = 5) {
  if (typeof line !== 'string' || !line) return [];
  const limitRaw = Number(maxCandidates);
  const limit = Number.isFinite(limitRaw) ? Math.max(0, Math.trunc(limitRaw)) : 5;
  if (limit === 0) return [];

  const segRe = /\binfo\s+move\b/gi;
  const segments = [];
  let segMatch;
  while ((segMatch = segRe.exec(line)) !== null) {
    segments.push({ start: segMatch.index, bodyStart: segMatch.index + segMatch[0].length });
  }
  if (segments.length === 0) return [];

  const items = [];
  for (let i = 0; i < segments.length; i++) {
    const end = i + 1 < segments.length ? segments[i + 1].start : line.length;
    const seg = line.slice(segments[i].bodyStart, end).trim();
    if (!seg) continue;
    const first = seg.split(/\s+/)[0];
    if (!first || /^pass$/i.test(first)) continue;
    const coord = gtpToCoord(first);
    if (!coord) continue;

    const visitsMatch = /\bvisits\s+(-?\d+(?:\.\d+)?)/i.exec(seg);
    let visits = visitsMatch ? parseInt(visitsMatch[1], 10) : 0;
    if (!Number.isFinite(visits)) visits = 0;

    let winratePct = null;
    const winMatch = /\bwinrate\s+([^\s]+)/i.exec(seg);
    if (winMatch) {
      const raw = parseFloat(winMatch[1]);
      if (Number.isFinite(raw)) {
        const pct = raw >= 0 && raw <= 1 ? raw * 100 : raw;
        winratePct = Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
      }
    }

    let scoreLead = null;
    const leadMatch = /\bscoreLead\s+([^\s]+)/i.exec(seg);
    if (leadMatch) {
      const raw = parseFloat(leadMatch[1]);
      if (Number.isFinite(raw)) scoreLead = Math.round(raw * 10) / 10;
    }

    const orderMatch = /\border\s+(-?\d+)/i.exec(seg);
    const order = orderMatch ? parseInt(orderMatch[1], 10) : null;

    const pv = [];
    const pvMatch = /\bpv\b([\s\S]*)$/i.exec(seg);
    if (pvMatch) {
      for (const tk of pvMatch[1].trim().split(/\s+/).filter(Boolean)) {
        if (/^pass$/i.test(tk)) {
          pv.push('pass');
          continue;
        }
        if (gtpToCoord(tk)) pv.push(tk.toUpperCase());
      }
    }

    items.push({
      row: coord.row,
      col: coord.col,
      gtp: first.toUpperCase(),
      winratePct,
      scoreLead,
      visits,
      pv,
      order: Number.isFinite(order) ? order : null
    });
  }

  items.sort((a, b) => {
    if (a.order !== null && b.order !== null) return a.order - b.order;
    if (a.order !== null) return -1;
    if (b.order !== null) return 1;
    return b.visits - a.visits;
  });

  return items.slice(0, limit).map(it => ({
    row: it.row,
    col: it.col,
    gtp: it.gtp,
    winratePct: it.winratePct,
    scoreLead: it.scoreLead,
    visits: it.visits,
    pv: it.pv
  }));
}

/**
 * 将内部棋盘转为 GTP 格式的落子序列
 * @param {number[][]} board 19x19 数组，0=空，1=黑棋，2=白棋
 * @param {Array<{row:number, col:number, color:number}>} moveHistory
 */
function movesToGtp(board, moveHistory) {
  const moves = [];
  for (const m of moveHistory) {
    const color = m.color === 1 ? 'black' : 'white';
    if (m.pass || !Number.isInteger(m.row) || !Number.isInteger(m.col)) {
      moves.push(`${color} pass`);
    } else {
      moves.push(`${color} ${coordToGtp(m.row, m.col)}`);
    }
  }
  return moves;
}

class KataGoProcess {
  constructor(binaryPath, modelPath) {
    this.binaryPath = binaryPath;
    this.modelPath = modelPath;
    this.proc = null;
    this.buf = '';
    this.ready = false;
    this._cmdSeq = 0;
    this._boot = this._start();
  }

  _start() {
    return new Promise((resolve, reject) => {
      const fail = (err) => {
        this.dead = true;
        this.ready = false;
        reject(err);
      };

      // 使用传入的模型路径
      if (!this.modelPath) {
        fail(new Error('未提供 KataGo 模型文件'));
        return;
      }

      // 使用 gtp 模式，不是 analysis
      const args = ['gtp', '-model', this.modelPath];
      const configPath = path.join(ENGINE_DIR, 'default_gtp.cfg');
      if (fs.existsSync(configPath)) {
        args.push('-config', configPath);
      }

      try {
        this.proc = spawn(this.binaryPath, args, {
          cwd: ENGINE_DIR,
          stdio: ['pipe', 'pipe', 'pipe']
        });
      } catch (err) {
        fail(err);
        return;
      }

      this.proc.stdout.setEncoding('utf8');
      this.proc.stderr.setEncoding('utf8');
      
      // KataGo 把初始化信息输出到 stderr，GTP 响应可能在 stdout 或 stderr
      this.proc.stdout.on('data', (chunk) => {
        this._onData(chunk);
      });
      
      this.proc.stderr.on('data', (chunk) => {
        this._onData(chunk);
      });
      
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

  _handleLine(line) {
    if (this._waiting) {
      this._waiting(line);
    }
  }

  send(cmd) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error('KataGo stdin 不可用');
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
      let initComplete = false;
      
      const timer = setTimeout(() => {
        if (!settled) {
          console.log('[KataGo] 初始化超时 (60s)，继续等待...');
          // 不标记 settled，继续等待响应
        }
      }, 60000); // 增加到 60 秒

      const checkLine = (line) => {
        if (settled) return;
        
        // 打印调试信息
        if (line.trim()) {
          console.log(`[KataGo init] ${line.substring(0, 100)}`);
        }
        
        // 等待 "GTP ready" 消息
        if (line.includes('GTP ready') || line.includes('GTP-ready')) {
          clearTimeout(timer);
          settled = true;
          initComplete = true;
          this.ready = true;
          this._waiting = null;
          console.log('[KataGo] 引擎已就绪');
          // 初始化棋盘
          this.send(`boardsize ${BOARD_SIZE}`);
          this.send('clear_board');
          setTimeout(resolve, 100);
        }
      };

      this._waiting = checkLine;
      
      // 5秒后如果还没初始化完成，打印警告
      setTimeout(() => {
        if (!initComplete && !settled) {
          console.log('[KataGo] 初始化仍在进行中 (autotuning可能需要几分钟)...');
        }
      }, 5000);
      
      // 120秒后强制认为初始化完成（autotuning可能需要很长时间）
      setTimeout(() => {
        if (!initComplete && !settled) {
          console.log('[KataGo] 强制完成初始化，等待首次命令响应...');
          settled = true;
          this.ready = true;
          this._waiting = null;
          this.send(`boardsize ${BOARD_SIZE}`);
          this.send('clear_board');
          setTimeout(resolve, 100);
        }
      }, 120000); // 2分钟
    });
  }

  /**
   * 设置棋盘并下若干步棋
   */
  async setupBoard(board, moveHistory) {
    this.send('clear_board');
    this.send(`boardsize ${BOARD_SIZE}`);

    for (const m of moveHistory) {
      const color = m.color === 1 ? 'black' : 'white';
      if (m.pass || !Number.isInteger(m.row) || !Number.isInteger(m.col)) {
        this.send(`play ${color} pass`);
      } else {
        this.send(`play ${color} ${coordToGtp(m.row, m.col)}`);
      }
    }
  }

  /**
   * 寻找最佳走法
   * @param {number[][]} board 棋盘
   * @param {number} color 当前行棋方 1=黑 2=白
   * @param {Array<{row:number, col:number, color:number}>} moveHistory
   * @returns {Promise<{row:number, col:number}|null>}
   */
  async bestMove(board, color, moveHistory) {
    const run = async () => {
      await this._boot;
      if (!this.ready) {
        console.error('[KataGo] 引擎未就绪，无法计算');
        throw new Error('KataGo 引擎未就绪');
      }

      const startTime = Date.now();
      // 精简日志：只打印开始和结果

      // 清空棋盘并重放历史
      this.send('clear_board');
      this.send(`boardsize ${BOARD_SIZE}`);

      for (const m of moveHistory) {
        const c = m.color === 1 ? 'black' : 'white';
        if (m.pass || !Number.isInteger(m.row) || !Number.isInteger(m.col)) {
          this.send(`play ${c} pass`);
        } else {
          this.send(`play ${c} ${coordToGtp(m.row, m.col)}`);
        }
      }

      // 生成走法
      const side = color === 1 ? 'black' : 'white';
      this._lastWinratePct = null;
      const origWaiting = this._waiting;
      let timeoutTimer = null;
      if (!Number.isInteger(this._cmdSeq)) this._cmdSeq = 0;
      const id = ++this._cmdSeq;
      const idRespRe = new RegExp(`^([=?])${id}(?:\\s+(.*))?$`);

      try {
        this.send(`${id} genmove ${side}`);

        const result = await new Promise((resolve) => {
          let settled = false;
          let waitingForMove = false; // 标记是否在等待下一行的落子位置

          const finish = (value) => {
            if (settled) return;
            settled = true;
            if (timeoutTimer) {
              clearTimeout(timeoutTimer);
              timeoutTimer = null;
            }
            this._waiting = null;
            resolve(value);
          };

          this._waiting = (line) => {
            if (settled) return;
            const wr = extractWinratePct(line);
            if (wr != null) this._lastWinratePct = wr;

            const trimmed = line.trim();
            if (!trimmed) return;

            if (waitingForMove) {
              // 跳过其他命令的残留回包，真正的落子位置单独占一行
              if (/^=\s*$/.test(trimmed) || /^[=?]\d+/.test(trimmed)) return;
              if (trimmed === 'resign' || trimmed === 'pass') {
                finish(null);
              } else {
                const coord = gtpToCoord(trimmed);
                finish(coord ? { ...coord, score: null, winratePct: this._lastWinratePct } : null);
              }
              return;
            }

            // 跳过 clear_board/boardsize/play 等无 ID 的历史回包
            const m = idRespRe.exec(trimmed);
            if (!m) {
              // 无 ID 的 ? 回包说明历史重放命令出错，显式失败回退内置 AI，避免棋盘失步被静默掩盖
              if (trimmed.startsWith('?') && !/^[=?]\d+/.test(trimmed)) {
                console.error(`[KataGo] 历史重放 GTP 错误: ${trimmed}`);
                finish(null);
              }
              return;
            }

            const tag = m[1];
            const body = (m[2] || '').trim();

            if (tag === '?') {
              console.error(`[KataGo] GTP 错误: ${trimmed}`);
              finish(null);
              return;
            }

            if (!body) {
              // 落子位置在下一行，继续等待
              waitingForMove = true;
              return;
            }

            const low = body.toLowerCase();
            if (low === 'resign' || low === 'pass') {
              finish(null);
            } else {
              const coord = gtpToCoord(body);
              finish(coord ? { ...coord, score: null, winratePct: this._lastWinratePct } : null);
            }
          };

          // 超时检查：即使收到空 = 后等待下一行，超时也必须结束请求
          timeoutTimer = setTimeout(() => {
            if (!settled) {
              console.error(`[KataGo] 响应超时`);
              finish(null);
            }
          }, TIMEOUT_MS);
        });

        const elapsed = Date.now() - startTime;
        if (result && Number.isInteger(result.row) && Number.isInteger(result.col)) {
          console.log(`[KataGo] 结果: ${coordToGtp(result.row, result.col)} (${elapsed}ms)`);
        } else {
          console.log(`[KataGo] 计算失败`);
        }
        return result;
      } finally {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        this._waiting = origWaiting;
      }
    };

    const next = (this._queue || Promise.resolve()).then(run, run);
    this._queue = next.catch(() => {});
    return next;
  }

  /**
   * 分析当前局面的候选点（复用 _queue 串行，绝不与 genmove 并发抢 stdio）
   * @param {number[][]} board
   * @param {number} color 当前行棋方 1=黑 2=白
   * @param {Array<{row:number, col:number, color:number}>} moveHistory
   * @param {{maxCandidates?: number, maxTimeMs?: number}} [options]
   * @returns {Promise<Array<{row:number,col:number,gtp:string,winratePct:number|null,scoreLead:number|null,visits:number,pv:string[]}>|null>}
   */
  async analyzePosition(board, color, moveHistory, options = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const maxCandidates = Number.isInteger(opts.maxCandidates) && opts.maxCandidates > 0 ? opts.maxCandidates : 5;
    const maxTimeMs = Number.isFinite(opts.maxTimeMs) && opts.maxTimeMs > 0 ? opts.maxTimeMs : 800;

    const run = async () => {
      await this._boot;
      if (!this.ready) {
        console.error('[KataGo] 引擎未就绪，无法分析');
        return null;
      }

      const origWaiting = this._waiting;
      if (!Number.isInteger(this._cmdSeq)) this._cmdSeq = 0;
      const id = ++this._cmdSeq;
      const idRespRe = new RegExp(`^=\\s*${id}\\s*$`);
      const analysisPrefixRe = new RegExp(`^=\\s*${id}\\s+`);
      let waitTimer = null;
      let interruptTimer = null;

      try {
        this.send('clear_board');
        this.send(`boardsize ${BOARD_SIZE}`);
        const history = Array.isArray(moveHistory) ? moveHistory : [];
        for (const m of history) {
          const c = m.color === 1 ? 'black' : 'white';
          if (m.pass || !Number.isInteger(m.row) || !Number.isInteger(m.col)) {
            this.send(`play ${c} pass`);
          } else {
            this.send(`play ${c} ${coordToGtp(m.row, m.col)}`);
          }
        }

        const side = color === 1 ? 'black' : 'white';
        this.send(`${id} kata-analyze ${side} 20`);

        return await new Promise((resolve) => {
          let settled = false;
          let interruptSent = false;
          let gotValid = false;
          let candidates = null;

          const clearTimers = () => {
            if (waitTimer) {
              clearTimeout(waitTimer);
              waitTimer = null;
            }
            if (interruptTimer) {
              clearTimeout(interruptTimer);
              interruptTimer = null;
            }
          };
          const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimers();
            resolve(value);
          };
          const interruptAndWait = () => {
            if (settled || interruptSent) return;
            interruptSent = true;
            if (waitTimer) {
              clearTimeout(waitTimer);
              waitTimer = null;
            }
            try { this.send(''); } catch (_) {}
            interruptTimer = setTimeout(() => {
              finish(gotValid ? candidates : null);
            }, 500);
          };

          this._waiting = (line) => {
            if (settled) return;
            const trimmed = String(line || '').trim();

            if (interruptSent) {
              if (trimmed === '' || idRespRe.test(trimmed)) {
                finish(gotValid ? candidates : null);
              }
              return;
            }

            if (trimmed.startsWith('?')) {
              console.error(`[KataGo] 分析 GTP 错误: ${trimmed}`);
              finish(null);
              return;
            }

            if (idRespRe.test(trimmed)) {
              // KataGo 发送 kata-analyze 后先回 `=<id>` 作为命令确认（ack），
              // 随后才持续输出 info move；ack 阶段绝不结束请求，继续等待分析行或 maxTimeMs 超时中断。
              return;
            }

            const body = trimmed.replace(analysisPrefixRe, '');
            if (!/info\s+move/i.test(body)) return;
            const parsed = parseKataAnalyzeLine(body, maxCandidates);
            if (parsed.length === 0) return;
            candidates = parsed;
            gotValid = true;
            interruptAndWait();
          };

          waitTimer = setTimeout(() => {
            if (!settled) interruptAndWait();
          }, maxTimeMs);
        });
      } finally {
        if (waitTimer) clearTimeout(waitTimer);
        if (interruptTimer) clearTimeout(interruptTimer);
        this._waiting = origWaiting;
      }
    };

    const next = (this._queue || Promise.resolve()).then(run, run);
    this._queue = next.catch(() => {});
    return next;
  }
}

class EnginePool extends BaseEnginePool {
  constructor(binaryPath, modelPath, size) {
    super({
      maxSize: size,
      name: 'KataGo',
      createEngine: () => new KataGoProcess(binaryPath, modelPath)
    });
    this.binaryPath = binaryPath;
    this.modelPath = modelPath;
  }

  async bestMove(board, color, moveHistory) {
    return this.run((engine) => engine.bestMove(board, color, moveHistory));
  }

  async analyzePosition(board, color, moveHistory, options) {
    return this.run((engine) => engine.analyzePosition(board, color, moveHistory, options));
  }
}

let _pool = null;
let _activeBinary = null;
let _activeModel = null;
let _disabled = process.env.KATAGO_ENABLED === '0';

function shutdown() {
  if (_pool) {
    try { _pool.shutdown(); } catch (_) {}
    _pool = null;
  }
  _activeBinary = null;
  _activeModel = null;
}

function isAvailable() {
  return getStatus().ok;
}

/**
 * @param {number[][]} board
 * @param {number} color 1=黑方，2=白方
 * @param {Array<{row:number, col:number, color:number}>} moveHistory
 * @returns {Promise<{row:number, col:number}|null>}
 */
async function findBestMove(board, color, moveHistory) {
  if (_disabled) return null;
  const candidates = listBinaryCandidates();
  if (!candidates.length) return null;

  const currentModel = getCurrentModel();
  if (!currentModel) {
    console.error('[KataGo] 没有可用的模型');
    return null;
  }

  const modelPath = path.join(ENGINE_DIR, currentModel);
  const startIdx = _activeBinary ? Math.max(0, candidates.indexOf(_activeBinary)) : 0;

  for (let i = startIdx; i < candidates.length; i++) {
    const bin = candidates[i];
    try {
      // 如果二进制或模型改变，重新创建池
      if (!_pool || _pool.binaryPath !== bin || _pool.modelPath !== modelPath) {
        console.log(`[KataGo] 创建新引擎池: ${path.basename(bin)} + ${currentModel}`);
        if (_pool) _pool.shutdown();
        _pool = new EnginePool(bin, modelPath, POOL_SIZE);
      }
      const move = await _pool.bestMove(board, color, moveHistory);
      if (_activeBinary !== bin || _activeModel !== currentModel) {
        console.log(`[KataGo] 使用引擎: ${path.basename(bin)} + 模型: ${currentModel}`);
        _activeBinary = bin;
        _activeModel = currentModel;
      }
      return move;
    } catch (e) {
      console.error(`[KataGo] ${path.basename(bin)} 失败:`, e.message);
      shutdown();
    }
  }
  console.log('[KataGo] 所有引擎都失败，返回 null');
  return null;
}

/**
 * 分析当前局面的候选点（仅返回 KataGo 真实分析结果，不可用时返回 null）
 * @param {number[][]} board
 * @param {number} color 1=黑方，2=白方
 * @param {Array<{row:number, col:number, color:number}>} moveHistory
 * @param {{maxCandidates?: number, maxTimeMs?: number}} [options]
 * @returns {Promise<Array<object>|null>}
 */
async function analyzePosition(board, color, moveHistory, options = {}) {
  if (_disabled) return null;
  const candidates = listBinaryCandidates();
  if (!candidates.length) return null;

  const currentModel = getCurrentModel();
  if (!currentModel) {
    console.error('[KataGo] 没有可用的模型');
    return null;
  }

  const modelPath = path.join(ENGINE_DIR, currentModel);
  const startIdx = _activeBinary ? Math.max(0, candidates.indexOf(_activeBinary)) : 0;

  for (let i = startIdx; i < candidates.length; i++) {
    const bin = candidates[i];
    try {
      if (!_pool || _pool.binaryPath !== bin || _pool.modelPath !== modelPath) {
        console.log(`[KataGo] 创建新引擎池: ${path.basename(bin)} + ${currentModel}`);
        if (_pool) _pool.shutdown();
        _pool = new EnginePool(bin, modelPath, POOL_SIZE);
      }
      const result = await _pool.analyzePosition(board, color, moveHistory, options);
      if (_activeBinary !== bin || _activeModel !== currentModel) {
        console.log(`[KataGo] 使用引擎: ${path.basename(bin)} + 模型: ${currentModel}`);
        _activeBinary = bin;
        _activeModel = currentModel;
      }
      return result;
    } catch (e) {
      console.error(`[KataGo] 分析失败 ${path.basename(bin)}:`, e.message);
      shutdown();
    }
  }
  console.log('[KataGo] 所有引擎都失败，分析返回 null');
  return null;
}

/**
 * 获取当前配置
 * @returns {object} 当前配置
 */
function getConfig() {
  return {
    timeoutSec: TIMEOUT_MS / 1000,
    maxVisits: MAX_VISITS,
    threads: THREADS,
    boardSize: BOARD_SIZE,
    poolSize: POOL_SIZE
  };
}

/**
 * 更新引擎配置（运行时）
 * @param {Object} config - 配置对象
 * @param {number} config.maxVisits - 搜索次数
 * @param {number} config.timeout - 思考时间（毫秒）
 * @param {number} config.threads - 线程数
 * @returns {boolean} 是否更新成功
 */
function updateConfig(config) {
  try {
    if (config.maxVisits !== undefined) {
      MAX_VISITS = Math.max(10, Math.min(2000, config.maxVisits));
    }
    if (config.timeoutSec !== undefined) {
      // 改为秒单位，转换为毫秒
      TIMEOUT_MS = Math.max(1000, Math.min(60000, config.timeoutSec * 1000));
      console.log(`[KataGo] 超时时间更新为: ${config.timeoutSec}秒`);
    }
    if (config.threads !== undefined) {
      THREADS = Math.max(1, Math.min(16, config.threads));
    }
    
    // 重启引擎池以应用新配置
    if (_pool) {
      console.log('[KataGo] 配置已更新，将在下次对局时生效');
      _pool.shutdown();
      _pool = null;
      _activeBinary = null;
      _activeModel = null;
    }
    
    return true;
  } catch (e) {
    console.error('[KataGo] 配置更新失败:', e.message);
    return false;
  }
}

/**
 * 启动时预热引擎池（异步初始化第一个 KataGo 进程）
 */
function init() {
  if (_disabled) {
    console.log('[KataGo] 引擎已禁用（KATAGO_ENABLED=0）');
    return;
  }
  const candidates = listBinaryCandidates();
  if (!candidates.length) {
    console.log('[KataGo] 未找到可执行文件，跳过初始化');
    return;
  }
  
  const currentModel = getCurrentModel();
  if (!currentModel) {
    console.log('[KataGo] 未找到模型文件，跳过初始化');
    return;
  }
  
  const modelPath = path.join(ENGINE_DIR, currentModel);
  const bin = candidates[0];
  
  console.log(`[KataGo] 正在预热引擎: ${path.basename(bin)} + ${currentModel}...`);
  
  _pool = new EnginePool(bin, modelPath, POOL_SIZE);
  // EnginePool 的 acquire() 会启动第一个进程
  // 不需要等待，只需要触发初始化即可
  _pool.acquire().then(engine => {
    console.log('[KataGo] 预热完成，引擎已就绪');
    _pool.release(engine);
  }).catch(e => {
    console.error('[KataGo] 预热失败:', e.message);
    _pool = null;
  });
}

function isReady() {
  return _pool !== null && _pool.created > 0;
}

const GO_ANALYZE_MAX_MOVES = 500;

/**
 * 校验 POST /api/go/analyze 入参（纯函数，供路由与单测复用）
 * @param {*} body
 * @returns {{ok:boolean,error?:string,moves?:Array<{row:number|null,col:number|null,color:number,pass:boolean}>,currentColor?:number}}
 */
function validateGoAnalyzeRequest(body) {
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
  if (moves.length > GO_ANALYZE_MAX_MOVES) {
    return { ok: false, error: `手数过多，最多 ${GO_ANALYZE_MAX_MOVES} 手` };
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
    if (m.pass !== undefined && typeof m.pass !== 'boolean') {
      return { ok: false, error: `第 ${i + 1} 手 pass 必须为布尔值` };
    }
    if (m.pass === true) {
      normalized.push({ row: null, col: null, color: m.color, pass: true });
      continue;
    }
    if (!Number.isInteger(m.row) || m.row < 0 || m.row >= BOARD_SIZE) {
      return { ok: false, error: `第 ${i + 1} 手 row 超出范围（0..${BOARD_SIZE - 1}）` };
    }
    if (!Number.isInteger(m.col) || m.col < 0 || m.col >= BOARD_SIZE) {
      return { ok: false, error: `第 ${i + 1} 手 col 超出范围（0..${BOARD_SIZE - 1}）` };
    }
    normalized.push({ row: m.row, col: m.col, color: m.color, pass: false });
  }
  return { ok: true, moves: normalized, currentColor };
}

module.exports = {
  init,
  shutdown,
  isAvailable,
  isReady,
  getStatus,
  getAvailableModels,
  getCurrentModel,
  setCurrentModel,
  getConfig,
  updateConfig,
  findBestMove,
  analyzePosition,
  parseKataAnalyzeLine,
  validateGoAnalyzeRequest,
  extractWinratePct,
  gtpToCoord,
  coordToGtp,
  KataGoProcess
};
