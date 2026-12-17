/**
 * AI 引擎公共底座：可执行文件探测 + 进程池生命周期管理
 */
const fs = require('fs');
const path = require('path');

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch (_) {
    return false;
  }
}

function listBinaryCandidates(engineDir, names) {
  const out = [];
  for (const name of names || []) {
    const p = path.join(engineDir, name);
    if (!fs.existsSync(p)) continue;
    if (process.platform !== 'win32' && !isExecutable(p)) continue;
    out.push(p);
  }
  return out;
}

class BaseEnginePool {
  /**
   * @param {object} opts
   * @param {number} opts.maxSize
   * @param {() => object} opts.createEngine 返回具有 _boot / ready / dead / kill() 的进程包装对象
   * @param {string} [opts.name]
   */
  constructor({ maxSize, createEngine, name = 'Engine' }) {
    this.maxSize = Math.max(1, Number(maxSize) || 1);
    this.createEngine = createEngine;
    this.name = name;
    this.free = [];
    this.all = new Set();
    this.waiting = [];
    this.created = 0;
    this.closed = false;
  }

  async acquire() {
    if (this.closed) throw new Error(`${this.name} 引擎池已关闭`);

    while (this.free.length) {
      const eng = this.free.pop();
      if (eng && !eng.dead && eng.ready) return eng;
      this._discard(eng);
    }

    if (this.created < this.maxSize) {
      this.created++;
      let engine;
      try {
        engine = this.createEngine();
        this.all.add(engine);
        await engine._boot;
        if (this.closed) {
          this._discard(engine);
          throw new Error(`${this.name} 引擎池已关闭`);
        }
        if (!engine.ready || engine.dead) {
          throw new Error(`${this.name} 未就绪`);
        }
        return engine;
      } catch (e) {
        this._discard(engine);
        throw e;
      }
    }

    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject });
    });
  }

  _discard(engine) {
    if (!engine) return;
    const had = this.all.delete(engine);
    if (had) {
      this.created = Math.max(0, this.created - 1);
    }
    try { engine.kill(); } catch (_) {}
  }

  release(engine) {
    if (!engine) return;
    if (this.closed || engine.dead || !engine.ready) {
      this._discard(engine);
      return;
    }
    const next = this.waiting.shift();
    if (next) {
      next.resolve(engine);
    } else {
      this.free.push(engine);
    }
  }

  async run(taskFn) {
    const engine = await this.acquire();
    let failed = false;
    try {
      return await taskFn(engine);
    } catch (e) {
      failed = true;
      this._discard(engine);
      throw e;
    } finally {
      if (!failed) {
        this.release(engine);
      }
    }
  }

  shutdown() {
    this.closed = true;
    while (this.waiting.length) {
      const w = this.waiting.shift();
      try { w.reject(new Error(`${this.name} 引擎池已关闭`)); } catch (_) {}
    }
    for (const eng of Array.from(this.all)) {
      try { eng.kill(); } catch (_) {}
    }
    this.all.clear();
    this.free = [];
    this.created = 0;
  }
}

module.exports = {
  isExecutable,
  listBinaryCandidates,
  BaseEnginePool
};
