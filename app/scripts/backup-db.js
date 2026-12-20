/**
 * SQLite WAL 安全热备份脚本（使用原生 VACUUM INTO，保证运行期一致性快照）
 * 用法：
 *   npm run backup
 *   node app/scripts/backup-db.js [目标备份目录] [保留天数，默认14]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { DEFAULT_DB_FILE } = require('../shared/db');

function formatTs(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function main() {
  const srcDb = process.env.DB_FILE || DEFAULT_DB_FILE;
  if (!fs.existsSync(srcDb)) {
    console.error(`[备份] 源数据库不存在: ${srcDb}`);
    process.exit(1);
  }

  const outDir = path.resolve(process.argv[2] || process.env.BACKUP_DIR || path.join(os.homedir(), '.huolong-data', 'backups'));
  const keepDays = Math.max(1, parseInt(process.argv[3], 10) || 14);
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const targetFile = path.join(outDir, `huolong-${formatTs(new Date())}.db`);
  const escaped = targetFile.replace(/'/g, "''");

  const db = new DatabaseSync(srcDb);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    db.close();
  }

  const sizeKB = Math.round(fs.statSync(targetFile).size / 1024);
  console.log(`[备份] 热备份成功: ${targetFile} (${sizeKB} KB)`);

  // 自动清理超过 keepDays 天的旧备份
  const cutoffMs = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of fs.readdirSync(outDir)) {
    if (!/^huolong-\d{8}-\d{6}\.db$/.test(name)) continue;
    const full = path.join(outDir, name);
    try {
      if (fs.statSync(full).mtimeMs < cutoffMs) {
        fs.unlinkSync(full);
        removed++;
      }
    } catch (_) {}
  }
  if (removed > 0) console.log(`[备份] 已清理 ${removed} 个超过 ${keepDays} 天的旧备份`);
}

main();
