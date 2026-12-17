/**
 * 轻量日志分级工具（零依赖）
 * 通过环境变量 LOG_LEVEL 控制输出级别：debug | info | warn | error（默认 info）
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function getThreshold() {
  const raw = String(process.env.LOG_LEVEL || 'info').trim().toLowerCase();
  return LEVELS[raw] || LEVELS.info;
}

function createLogger(tag) {
  const prefix = tag ? `[${tag}]` : '';
  return {
    debug(...args) {
      if (getThreshold() <= LEVELS.debug) console.log(prefix, ...args);
    },
    info(...args) {
      if (getThreshold() <= LEVELS.info) console.log(prefix, ...args);
    },
    warn(...args) {
      if (getThreshold() <= LEVELS.warn) console.warn(prefix, ...args);
    },
    error(...args) {
      if (getThreshold() <= LEVELS.error) console.error(prefix, ...args);
    }
  };
}

module.exports = { createLogger, LEVELS };
