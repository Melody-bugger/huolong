/**
 * 智能引擎安装、更新与调优脚本
 * 支持新电脑 git clone 后一键下载并平铺部署 KataGo、Pikafish、Rapfi 引擎及权重模型；
 * 更新时先备份旧文件，新引擎/权重经真实进程测试无误后自动删除旧文件（失败自动回滚）；
 * 并在末尾自动临时启动项目验证所有引擎正常后关闭并汇报结果。
 *
 * 使用方法:
 *   node app/scripts/smart-engine-update.js                 # 一键安装/更新 + 冒烟测试删旧 + 启动项目验证并关闭
 *   node app/scripts/smart-engine-update.js --check         # 只读检查本地就绪状态与远端最新版本
 *   node app/scripts/smart-engine-update.js --verify-only   # 不下载，仅执行三引擎冒烟测试 + 启动项目自检并关闭
 *   node app/scripts/smart-engine-update.js --no-boot-verify # 跳过末尾启动项目自检
 *   node app/scripts/smart-engine-update.js --katago        # 仅处理 KataGo 引擎与权重
 *   node app/scripts/smart-engine-update.js --pikafish      # 仅处理 Pikafish 引擎与权重
 *   node app/scripts/smart-engine-update.js --rapfi         # 仅处理 Rapfi 引擎与权重
 *   node app/scripts/smart-engine-update.js --models        # 强制检查/补齐 KataGo 轻量模型
 *   node app/scripts/smart-engine-update.js --strong-model  # 额外下载 KataGo 最强棋力大模型 (~200MB)
 *   node app/scripts/smart-engine-update.js --tune          # 仅执行 KataGo OpenCL 调优
 *   node app/scripts/smart-engine-update.js --no-tune       # 跳过耗时的 KataGo OpenCL 调优
 *   node app/scripts/smart-engine-update.js --opencl        # KataGo 强制选择 OpenCL 版
 *   node app/scripts/smart-engine-update.js --cuda          # KataGo 强制选择 CUDA 版
 *   node app/scripts/smart-engine-update.js --cpu           # KataGo 强制选择 CPU (eigenavx2) 版
 *   node app/scripts/smart-engine-update.js --force         # 强制重新下载并覆盖当前选中引擎
 */

const https = require('https');
const http = require('http');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn, execSync, execFileSync } = require('child_process');

// 目录路径
const ROOT_DIR = path.join(__dirname, '..', '..');
const ENGINES_DIR = path.join(__dirname, '..', 'engines');
const KATAGO_DIR = path.join(ENGINES_DIR, 'katago');
const PIKAFISH_DIR = path.join(ENGINES_DIR, 'pikafish');
const RAPFI_DIR = path.join(ENGINES_DIR, 'rapfi');

// 日志路径
const LOGS_DIR = path.join(ROOT_DIR, 'logs');
const KATAGO_LOGS_DIR = path.join(LOGS_DIR, 'katago');
const UPDATE_LOG = path.join(LOGS_DIR, 'engine-update.log');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

ensureDir(LOGS_DIR);
ensureDir(KATAGO_LOGS_DIR);

function writeLog(message) {
  const timestamp = new Date().toISOString();
  try {
    fs.appendFileSync(UPDATE_LOG, `[${timestamp}] ${message}\n`);
  } catch (_) {}
  console.log(message);
}

const logInfo = (msg) => writeLog(`[INFO] ${msg}`);
const logSuccess = (msg) => writeLog(`[SUCCESS] ${msg}`);
const logWarning = (msg) => writeLog(`[WARNING] ${msg}`);
const logError = (msg) => writeLog(`[ERROR] ${msg}`);

function checkAria2Available() {
  try {
    execSync('aria2c --version', { stdio: 'ignore' });
    return true;
  } catch (_) {
    return false;
  }
}

const USE_ARIA2 = process.argv.includes('--use-aria2') || checkAria2Available();

// ========== 通用文件、备份与版本辅助 ==========

function walkFiles(dir, result = []) {
  if (!fs.existsSync(dir)) return result;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, result);
    } else if (entry.isFile()) {
      result.push(full);
    }
  }
  return result;
}

function cleanDirSafe(dir) {
  try {
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (_) {}
}

function backupFiles(dir, fileNames) {
  const existing = (fileNames || []).filter(name => fs.existsSync(path.join(dir, name)));
  if (existing.length === 0) return null;
  const backupDir = path.join(dir, `_backup_old_${Date.now()}`);
  ensureDir(backupDir);
  const moved = [];
  for (const name of existing) {
    const src = path.join(dir, name);
    const dst = path.join(backupDir, name);
    try {
      fs.renameSync(src, dst);
      moved.push(name);
    } catch (_) {
      fs.copyFileSync(src, dst);
      try { fs.unlinkSync(src); } catch (__) {}
      moved.push(name);
    }
  }
  return { backupDir, files: moved };
}

function restoreBackup(backup, dir, newCreatedFiles = []) {
  for (const f of newCreatedFiles) {
    try {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (_) {}
  }
  if (!backup || !fs.existsSync(backup.backupDir)) return;
  for (const name of backup.files) {
    const src = path.join(backup.backupDir, name);
    const dst = path.join(dir, name);
    if (fs.existsSync(src)) {
      try {
        if (fs.existsSync(dst)) fs.unlinkSync(dst);
        fs.renameSync(src, dst);
      } catch (_) {
        fs.copyFileSync(src, dst);
      }
    }
  }
  cleanDirSafe(backup.backupDir);
}

function cleanupBackup(backup) {
  if (!backup) return [];
  cleanDirSafe(backup.backupDir);
  return backup.files || [];
}

function normalizeSemver(v) {
  if (!v) return '';
  const m = String(v).trim().match(/v?(\d+\.\d+(?:\.\d+)?)/i);
  return m ? m[1] : String(v).trim().replace(/^v/i, '');
}

function normalizeDigits(v) {
  if (!v) return '';
  return String(v).replace(/[^\d]/g, '');
}

function isNonWindowsPath(filePath) {
  const low = String(filePath).toLowerCase();
  return low.includes('linux') || low.includes('android') || low.includes('macos') || low.includes('darwin');
}

function findEngineExe(dir, candidates) {
  if (!fs.existsSync(dir)) return null;
  function searchRecursive(currentDir, depth = 0) {
    if (depth > 2) return null;
    const files = fs.readdirSync(currentDir);
    for (const candidate of candidates) {
      const found = files.find(f => f.toLowerCase() === candidate.toLowerCase());
      if (found && found.toLowerCase().endsWith('.exe')) {
        return path.join(currentDir, found);
      }
    }
    for (const file of files) {
      const fullPath = path.join(currentDir, file);
      try {
        if (fs.statSync(fullPath).isDirectory() && !isNonWindowsPath(fullPath)) {
          const nested = searchRecursive(fullPath, depth + 1);
          if (nested) return nested;
        }
      } catch (_) {}
    }
    return null;
  }
  return searchRecursive(dir);
}

function listKatagoModels() {
  if (!fs.existsSync(KATAGO_DIR)) return [];
  return fs.readdirSync(KATAGO_DIR).filter(f => {
    const low = f.toLowerCase();
    return (low.endsWith('.bin') || low.endsWith('.bin.gz'))
      && !low.includes('tune')
      && !low.endsWith('.part');
  }).sort((a, b) => {
    try {
      return fs.statSync(path.join(KATAGO_DIR, a)).size - fs.statSync(path.join(KATAGO_DIR, b)).size;
    } catch (_) {
      return 0;
    }
  });
}

function listRapfiExes() {
  if (!fs.existsSync(RAPFI_DIR)) return [];
  return fs.readdirSync(RAPFI_DIR).filter(f => {
    const low = f.toLowerCase();
    return low.endsWith('.exe') && (low.includes('pbrain') || low.includes('rapfi'));
  });
}

function listRapfiWeights() {
  if (!fs.existsSync(RAPFI_DIR)) return [];
  return fs.readdirSync(RAPFI_DIR).filter(f => {
    const low = f.toLowerCase();
    return (low.endsWith('.bin.lz4') || low.endsWith('.bin')) && !low.endsWith('.part');
  });
}

function inspectEngineReadiness() {
  const katagoExe = findEngineExe(KATAGO_DIR, ['katago.exe', 'KataGo.exe']);
  const katagoModels = listKatagoModels();
  const katagoCfg = fs.existsSync(path.join(KATAGO_DIR, 'default_gtp.cfg'));

  const pikafishExe = findEngineExe(PIKAFISH_DIR, ['Pikafish.exe', 'pikafish.exe', 'Pikafish64.exe', 'pikafish64.exe']);
  const pikafishNnue = fs.existsSync(path.join(PIKAFISH_DIR, 'pikafish.nnue'));

  const rapfiExes = listRapfiExes();
  const rapfiWeights = listRapfiWeights();
  const rapfiCfg = fs.existsSync(path.join(RAPFI_DIR, 'config.toml'));

  return {
    katago: {
      exe: katagoExe,
      models: katagoModels,
      cfg: katagoCfg,
      ready: !!(katagoExe && katagoModels.length > 0 && katagoCfg)
    },
    pikafish: {
      exe: pikafishExe,
      nnue: pikafishNnue,
      ready: !!(pikafishExe && pikafishNnue)
    },
    rapfi: {
      exes: rapfiExes,
      weights: rapfiWeights,
      cfg: rapfiCfg,
      ready: !!(rapfiExes.length > 0 && rapfiWeights.length > 0 && rapfiCfg)
    }
  };
}

// ========== 三引擎真实进程冒烟测试 ==========

function smokeTestKatago(modelFileName = null, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const katagoExe = findEngineExe(KATAGO_DIR, ['katago.exe', 'KataGo.exe']);
    const cfgPath = path.join(KATAGO_DIR, 'default_gtp.cfg');
    const models = listKatagoModels();
    const chosenModel = modelFileName || models[0] || null;
    if (!katagoExe || !chosenModel || !fs.existsSync(cfgPath)) {
      resolve({ ok: false, reason: 'missing_files', stderr: '' });
      return;
    }

    const modelPath = path.join(KATAGO_DIR, chosenModel);
    let out = '';
    let errOut = '';
    let settled = false;
    const proc = spawn(katagoExe, ['gtp', '-model', modelPath, '-config', cfgPath], {
      cwd: KATAGO_DIR,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { proc.kill(); } catch (_) {}
      resolve({ ...res, stderr: errOut.slice(-500) });
    };

    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);

    proc.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (/=\s*KataGo/i.test(out)) {
        finish({ ok: true, model: chosenModel });
      }
    });
    proc.stderr.on('data', (chunk) => {
      errOut += chunk.toString();
      if (errOut.length > 4000) errOut = errOut.slice(-2000);
    });
    proc.on('error', (err) => finish({ ok: false, reason: err.message }));
    proc.on('exit', (code) => {
      if (!settled) {
        finish({ ok: false, reason: `exit_${code}` });
      }
    });

    try {
      proc.stdin.write('name\nversion\nquit\n');
    } catch (e) {
      finish({ ok: false, reason: e.message });
    }
  });
}

function smokeTestPikafish() {
  return new Promise((resolve) => {
    const pikafishExe = findEngineExe(PIKAFISH_DIR, ['Pikafish.exe', 'pikafish.exe', 'Pikafish64.exe', 'pikafish64.exe']);
    const hasNnue = fs.existsSync(path.join(PIKAFISH_DIR, 'pikafish.nnue'));
    if (!pikafishExe || !hasNnue) {
      resolve({ ok: false, reason: 'missing_files' });
      return;
    }

    let out = '';
    let settled = false;
    const proc = spawn(pikafishExe, [], {
      cwd: PIKAFISH_DIR,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { proc.kill(); } catch (_) {}
      resolve(res);
    };

    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), 15000);

    proc.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (out.includes('uciok') && out.includes('readyok') && /bestmove\s+\S+/i.test(out)) {
        finish({ ok: true, exe: path.basename(pikafishExe) });
      }
    });
    proc.on('error', (err) => finish({ ok: false, reason: err.message }));
    proc.on('exit', (code) => {
      if (!settled) {
        finish({ ok: false, reason: `exit_${code}` });
      }
    });

    try {
      proc.stdin.write('uci\nisready\nposition startpos\ngo depth 1\nquit\n');
    } catch (e) {
      finish({ ok: false, reason: e.message });
    }
  });
}

function smokeTestRapfi() {
  return new Promise((resolve) => {
    const exes = listRapfiExes();
    const weights = listRapfiWeights();
    if (exes.length === 0 || weights.length === 0) {
      resolve({ ok: false, reason: 'missing_files' });
      return;
    }

    const priority = ['avx2', 'sse', 'avxvnni', 'avx512'];
    const sortedExes = [...exes].sort((a, b) => {
      const ia = priority.findIndex(k => a.toLowerCase().includes(k));
      const ib = priority.findIndex(k => b.toLowerCase().includes(k));
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const chosenExe = sortedExes[0];

    let out = '';
    let settled = false;
    const proc = spawn(path.join(RAPFI_DIR, chosenExe), [], {
      cwd: RAPFI_DIR,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { proc.kill(); } catch (_) {}
      resolve(res);
    };

    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), 15000);

    proc.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (/^OK\b/im.test(out) && /^\d+,\d+/m.test(out)) {
        finish({ ok: true, exe: chosenExe });
      }
    });
    proc.on('error', (err) => finish({ ok: false, reason: err.message }));
    proc.on('exit', (code) => {
      if (!settled) {
        finish({ ok: false, reason: `exit_${code}` });
      }
    });

    try {
      proc.stdin.write('START 15\nBEGIN\nEND\n');
    } catch (e) {
      finish({ ok: false, reason: e.message });
    }
  });
}

// ========== 网络请求与多源下载 ==========

function httpGet(url, redirectCount = 0, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      reject(new Error('HTTP 重定向次数过多'));
      return;
    }
    const headers = {
      'User-Agent': 'huolong-engine-updater/2.0',
      Accept: 'application/json',
      ...extraHeaders
    };
    const ghToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (url.includes('api.github.com') && ghToken && !headers.Authorization) {
      headers.Authorization = `Bearer ${ghToken.trim()}`;
    }
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { headers }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        const nextUrl = new URL(res.headers.location, url).toString();
        res.resume();
        httpGet(nextUrl, redirectCount + 1, extraHeaders).then(resolve).catch(reject);
        return;
      }
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode}: ${data.slice(0, 160)}`));
          return;
        }
        resolve(data);
      });
    });
    req.on('error', reject);
    req.setTimeout(25000, () => {
      req.destroy();
      reject(new Error('请求超时'));
    });
  });
}

function httpGetRedirectLocation(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html'
      }
    }, (res) => {
      res.resume();
      resolve({
        statusCode: res.statusCode,
        location: res.headers.location ? new URL(res.headers.location, url).toString() : ''
      });
    });
    req.on('error', reject);
    req.setTimeout(20000, () => {
      req.destroy();
      reject(new Error('请求重定向超时'));
    });
  });
}

async function fetchGithubLatestRelease(owner, repo, opts = {}) {
  const latestApi = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  let apiErr = null;
  try {
    const raw = await httpGet(latestApi);
    return JSON.parse(raw);
  } catch (err) {
    apiErr = err;
    if (opts.allowPrereleaseFallback && String(err.message || '').includes('HTTP 404')) {
      try {
        const listRaw = await httpGet(`https://api.github.com/repos/${owner}/${repo}/releases?per_page=3`);
        const list = JSON.parse(listRaw);
        if (Array.isArray(list) && list.length > 0) return list[0];
      } catch (listErr) {
        apiErr = listErr;
      }
    }
  }

  logWarning(`GitHub API 获取 ${owner}/${repo} 失败 (${apiErr.message})，切换免 API 网页解析降级...`);

  let tag = '';
  try {
    const redir = await httpGetRedirectLocation(`https://github.com/${owner}/${repo}/releases/latest`);
    const m = (redir.location || '').match(/\/releases\/tag\/([^/?#]+)/);
    if (m) tag = decodeURIComponent(m[1]);
  } catch (_) {}

  if (!tag) {
    const releasesHtml = await httpGet(`https://github.com/${owner}/${repo}/releases`, 0, { Accept: 'text/html' });
    const m = releasesHtml.match(/\/releases\/tag\/([^"/?#]+)/);
    if (m) tag = decodeURIComponent(m[1]);
  }

  if (!tag) {
    throw new Error(`无法解析 ${owner}/${repo} 最新版本标签 (API 错误: ${apiErr.message})`);
  }

  const expandedUrl = `https://github.com/${owner}/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`;
  const assetsHtml = await httpGet(expandedUrl, 0, { Accept: 'text/html' });
  const seen = new Set();
  const assets = [];
  const re = /href="([^"]*\/releases\/download\/[^"]+)"/g;
  let match;
  while ((match = re.exec(assetsHtml)) !== null) {
    const href = match[1];
    if (seen.has(href)) continue;
    seen.add(href);
    const cleanPath = href.split('?')[0];
    assets.push({
      name: decodeURIComponent(path.basename(cleanPath)),
      browser_download_url: href.startsWith('http') ? href : `https://github.com${href}`
    });
  }

  if (assets.length === 0) {
    throw new Error(`网页解析未找到 ${owner}/${repo} (${tag}) 的资产列表 (API 错误: ${apiErr.message})`);
  }
  return { tag_name: tag, assets };
}

function buildDownloadCandidates(url) {
  if (!url.includes('github.com')) return [url];
  const customMirror = String(process.env.GITHUB_MIRROR || '').trim().replace(/\/+$/, '');
  const list = [];
  if (customMirror) {
    list.push({ name: '自定义镜像', url: `${customMirror}/${url}` });
  }
  list.push({ name: 'GitHub 直连', url });
  list.push({ name: 'ghfast.top', url: url.replace('https://github.com', 'https://ghfast.top/https://github.com') });
  list.push({ name: 'gh-proxy.com', url: url.replace('https://github.com', 'https://gh-proxy.com/https://github.com') });
  list.push({ name: 'ghproxy.net', url: url.replace('https://github.com', 'https://ghproxy.net/https://github.com') });
  return list;
}

function downloadWithAria2(url, destPath) {
  return new Promise((resolve, reject) => {
    logInfo(`使用 aria2 多线程下载: ${path.basename(destPath)}`);
    const args = [
      '-x', '8', '-s', '8', '-k', '1M',
      '--max-tries=4', '--retry-wait=2',
      '--continue=true', '--allow-overwrite=true',
      '--out=' + path.basename(destPath),
      '--dir=' + path.dirname(destPath),
      url
    ];
    const aria2 = spawn('aria2c', args, { stdio: 'inherit' });
    aria2.on('close', (code) => {
      if (code === 0) {
        logSuccess('aria2 下载完成！');
        resolve();
      } else {
        reject(new Error(`aria2 退出码: ${code}`));
      }
    });
    aria2.on('error', reject);
  });
}

function downloadSingleAttempt(finalUrl, destPath, label) {
  return new Promise((resolve, reject) => {
    const attempt = (targetUrl, redirectCount) => {
      if (redirectCount > 6) {
        reject(new Error('下载重定向次数过多'));
        return;
      }
      const lib = targetUrl.startsWith('https') ? https : http;
      let settled = false;
      let file = null;
      let lastPrintTime = Date.now();
      let lastDownloaded = 0;
      let downloaded = 0;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        if (file) {
          try { file.destroy(); } catch (_) {}
        }
        try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (_) {}
        reject(err);
      };

      const req = lib.get(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          Connection: 'keep-alive'
        },
        timeout: 30000
      }, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          attempt(nextUrl, redirectCount + 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          fail(new Error(`HTTP ${res.statusCode}: ${res.statusMessage || ''}`));
          return;
        }

        const total = parseInt(res.headers['content-length'], 10) || 0;
        const totalMB = (total / 1024 / 1024).toFixed(2);
        file = fs.createWriteStream(destPath);
        file.on('error', fail);
        file.on('finish', () => {
          if (settled) return;
          settled = true;
          const mb = (downloaded / 1024 / 1024).toFixed(2);
          console.log(`\r  ✅ ${label}完成 (${mb}MB)                              `);
          resolve();
        });

        res.on('data', (chunk) => {
          downloaded += chunk.length;
          if (!file.write(chunk)) {
            res.pause();
            file.once('drain', () => res.resume());
          }
          const now = Date.now();
          if (now - lastPrintTime > 900) {
            const downloadedMB = (downloaded / 1024 / 1024).toFixed(2);
            const speed = ((downloaded - lastDownloaded) / 1024 / Math.max(0.1, (now - lastPrintTime) / 1000)).toFixed(1);
            if (total > 0) {
              const pct = Math.min(100, Math.round((downloaded / total) * 100));
              const bar = '█'.repeat(Math.floor(pct / 5)) + '░'.repeat(20 - Math.floor(pct / 5));
              process.stdout.write(`\r  [${bar}] ${pct}% (${downloadedMB}/${totalMB}MB) ${speed}KB/s  `);
            } else {
              process.stdout.write(`\r  已下载: ${downloadedMB}MB @ ${speed}KB/s  `);
            }
            lastPrintTime = now;
            lastDownloaded = downloaded;
          }
        });

        res.on('end', () => {
          if (file && !settled) file.end();
        });
        res.on('error', fail);
      });

      req.on('socket', (socket) => {
        socket.setKeepAlive(true);
        socket.setTimeout(30000);
      });
      req.on('error', fail);
      req.on('timeout', () => {
        req.destroy();
        fail(new Error('下载超时'));
      });
    };

    attempt(finalUrl, 0);
  });
}

async function downloadFile(url, destPath, label = '下载') {
  ensureDir(path.dirname(destPath));
  if (USE_ARIA2) {
    try {
      await downloadWithAria2(url, destPath);
      return;
    } catch (_) {
      logWarning('aria2 下载失败，切换到内置下载器...');
    }
  }

  const candidates = buildDownloadCandidates(url);
  let lastErr = null;
  for (let i = 0; i < candidates.length; i++) {
    const item = typeof candidates[i] === 'string'
      ? { name: '直接下载', url: candidates[i] }
      : candidates[i];
    logInfo(`${label}: ${path.basename(destPath)} (${item.name})`);
    try {
      await downloadSingleAttempt(item.url, destPath, label);
      return;
    } catch (err) {
      lastErr = err;
      logWarning(`下载失败 (${item.name}): ${err.message}`);
    }
  }
  throw lastErr || new Error('所有下载源均失败');
}

// ========== 通用归档解压（支持 .zip 与 .7z） ==========

function discoverArchiversFromWindowsRegistry() {
  const result = { bandizip: [], sevenZip: [] };
  if (process.platform !== 'win32') return result;

  try {
    const psPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    if (!fs.existsSync(psPath)) return result;
    const psScript = [
      "$ErrorActionPreference='SilentlyContinue'",
      "$paths=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
      "Get-ItemProperty $paths | Where-Object { $_.DisplayName -match 'Bandizip|7-Zip' } | ForEach-Object { \"$($_.DisplayName)|$($_.InstallLocation)|$($_.DisplayIcon)\" }",
      "foreach($k in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Bandizip.exe','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Bandizip.exe')){ $v=(Get-ItemProperty $k).'(default)'; if($v){ \"Bandizip||$v\" } }",
      "foreach($k in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\7zFM.exe','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\7zFM.exe')){ $v=(Get-ItemProperty $k).'(default)'; if($v){ \"7-Zip||$v\" } }"
    ].join('; ');
    const out = execFileSync(psPath, ['-NoProfile', '-Command', psScript], {
      encoding: 'utf8',
      timeout: 8000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    const addDir = (list, dirPath, exeName) => {
      if (!dirPath) return;
      const cleaned = dirPath.trim().replace(/^"|"$/g, '').split(',')[0].trim();
      if (!cleaned) return;
      const baseDir = cleaned.toLowerCase().endsWith('.exe') ? path.dirname(cleaned) : cleaned;
      const exePath = path.join(baseDir, exeName);
      if (fs.existsSync(exePath)) list.push(exePath);
    };

    for (const line of String(out || '').split(/\r?\n/)) {
      const parts = line.split('|');
      if (parts.length < 3) continue;
      const [name, loc, icon] = parts;
      if (/bandizip/i.test(name)) {
        addDir(result.bandizip, loc, 'bz.exe');
        addDir(result.bandizip, icon, 'bz.exe');
      } else if (/7-zip/i.test(name)) {
        addDir(result.sevenZip, loc, '7z.exe');
        addDir(result.sevenZip, icon, '7z.exe');
      }
    }
  } catch (_) {}

  return result;
}

function extractArchive(archivePath, destDir) {
  logInfo(`正在解压: ${path.basename(archivePath)}`);
  ensureDir(destDir);
  const low = archivePath.toLowerCase();
  const isZip = low.endsWith('.zip');

  if (process.platform === 'win32') {
    const errors = [];
    const discovered = discoverArchiversFromWindowsRegistry();

    try {
      execFileSync('tar', ['-xf', archivePath, '-C', destDir], { stdio: 'pipe', windowsHide: true });
      logInfo('使用系统内置 tar 解压成功');
      return;
    } catch (err) {
      errors.push(`tar: ${(err.stderr ? err.stderr.toString().trim() : err.message).slice(0, 100)}`);
    }

    const sevenZipCandidates = Array.from(new Set([
      process.env.SEVENZIP_PATH || '',
      '7z',
      'C:\\Program Files\\7-Zip\\7z.exe',
      'C:\\Program Files (x86)\\7-Zip\\7z.exe',
      ...discovered.sevenZip
    ].filter(Boolean)));
    for (const cmd of sevenZipCandidates) {
      if (cmd !== '7z' && !fs.existsSync(cmd)) continue;
      try {
        execFileSync(cmd, ['x', archivePath, `-o${destDir}`, '-y'], { stdio: 'pipe', windowsHide: true });
        logInfo(`使用 7-Zip 解压成功: ${cmd}`);
        return;
      } catch (err) {
        errors.push(`7z(${cmd}): ${(err.stderr ? err.stderr.toString().trim() : err.message).slice(0, 100)}`);
      }
    }

    const bandiCandidates = Array.from(new Set([
      process.env.BANDIZIP_PATH || '',
      'bz',
      'C:\\Program Files\\Bandizip\\bz.exe',
      'C:\\Program Files (x86)\\Bandizip\\bz.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Bandizip', 'bz.exe'),
      path.join(process.env.PROGRAMFILES || '', 'Bandizip', 'bz.exe'),
      ...discovered.bandizip
    ].filter(Boolean)));
    for (const bzPath of bandiCandidates) {
      if (bzPath !== 'bz' && !fs.existsSync(bzPath)) continue;
      try {
        execFileSync(bzPath, ['x', '-y', '-aoa', `-o:${destDir}`, archivePath], { stdio: 'pipe', windowsHide: true });
        logInfo(`使用 Bandizip 解压成功: ${bzPath}`);
        return;
      } catch (err) {
        errors.push(`Bandizip(${bzPath}): ${(err.stderr ? err.stderr.toString().trim() : err.message).slice(0, 100)}`);
      }
    }

    if (isZip) {
      try {
        const psPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
        const safeSrc = archivePath.replace(/'/g, "''");
        const safeDst = destDir.replace(/'/g, "''");
        execFileSync(psPath, ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${safeSrc}' -DestinationPath '${safeDst}' -Force`], {
          stdio: 'pipe',
          windowsHide: true
        });
        logInfo('使用 PowerShell Expand-Archive 解压成功');
        return;
      } catch (err) {
        errors.push(`Expand-Archive: ${(err.stderr ? err.stderr.toString().trim() : err.message).slice(0, 100)}`);
      }
    }

    throw new Error(`解压失败（可设置环境变量 BANDIZIP_PATH 或 SEVENZIP_PATH 指定路径）: ${errors.join(' | ')}`);
  }

  if (isZip) {
    execFileSync('unzip', ['-o', archivePath, '-d', destDir], { stdio: 'pipe' });
  } else {
    execFileSync('7z', ['x', archivePath, `-o${destDir}`, '-y'], { stdio: 'pipe' });
  }
}

// ========== 显卡检测 ==========

function classifyGPU(gpuInfo) {
  const lower = String(gpuInfo || '').toLowerCase();
  let type = 'unknown';
  let arch = 'unknown';

  if (lower.includes('nvidia') || lower.includes('geforce') || lower.includes('rtx') || lower.includes('gtx') || lower.includes('quadro')) {
    type = 'nvidia';
    if (lower.includes('rtx 40')) arch = 'nvidia_ada';
    else if (lower.includes('rtx 30')) arch = 'nvidia_ampere';
    else if (lower.includes('rtx 20') || lower.includes('gtx 16')) arch = 'nvidia_turing';
  } else if (lower.includes('amd') || lower.includes('radeon')) {
    type = 'amd';
    if (lower.includes('rx 7900')) arch = 'gfx1100';
    else if (lower.includes('rx 7800') || lower.includes('rx 7700')) arch = 'gfx1101';
    else if (lower.includes('rx 6800') || lower.includes('rx 6700')) arch = 'gfx1030';
    else if (lower.includes('vega')) arch = 'gfx900';
    else if (lower.includes('rx 5700') || lower.includes('rx 5600')) arch = 'gfx1010';
  } else if (lower.includes('intel') || lower.includes('uhd') || lower.includes('iris') || lower.includes('hd graphics') || lower.includes('arc ')) {
    type = 'intel';
    if (lower.includes('arc')) arch = 'intel_arc';
  }

  return { type, name: String(gpuInfo || '').trim(), arch };
}

function detectGPU() {
  logInfo('检测显卡类型...');
  if (process.platform !== 'win32') {
    return { type: 'unknown', name: 'Unknown', arch: 'unknown' };
  }

  try {
    const psPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    if (fs.existsSync(psPath)) {
      const output = execSync(
        `"${psPath}" -NoProfile -Command "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"`,
        { encoding: 'utf8', timeout: 10000, windowsHide: true }
      ).trim();
      if (output && !output.toLowerCase().includes('exception')) {
        const lines = output.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        logInfo(`检测到的显卡: ${lines.join(' | ')}`);
        const best = lines.find(l => /nvidia|geforce|rtx|gtx|radeon|rx\s*\d/i.test(l)) || lines[0];
        return classifyGPU(best);
      }
    }
  } catch (_) {}

  logWarning('显卡检测失败，将使用通用兼容版本');
  return { type: 'unknown', name: 'Unknown', arch: 'unknown' };
}

// ========== KataGo 调优检测与执行 ==========

function checkKatagoTuning(gpuArch) {
  logInfo('检查 KataGo 调优状态...');
  const tuningDir = path.join(KATAGO_DIR, 'KataGoData', 'opencltuning');
  if (!fs.existsSync(tuningDir)) {
    return { needsTuning: true, reason: 'no_tuning_dir' };
  }
  const tuningFiles = fs.readdirSync(tuningDir).filter(f => f.endsWith('.txt'));
  if (tuningFiles.length === 0) {
    return { needsTuning: true, reason: 'no_tuning_files' };
  }

  if (gpuArch !== 'unknown') {
    const matchingFiles = tuningFiles.filter(f => f.includes(gpuArch));
    if (matchingFiles.length > 0) {
      logSuccess(`发现 ${matchingFiles.length} 个针对 ${gpuArch} 的调优文件`);
      return { needsTuning: false, reason: 'already_tuned', files: matchingFiles };
    }
  }

  const openclFiles = tuningFiles.filter(f => f.includes('opencl') || f.includes('tune'));
  if (openclFiles.length > 0) {
    logSuccess(`发现 ${openclFiles.length} 个 OpenCL 调优文件`);
    return { needsTuning: false, reason: 'has_opencl_tuning', files: openclFiles };
  }
  return { needsTuning: true, reason: 'no_matching_tuning' };
}

async function runKatagoTuning(gpuInfo) {
  logInfo('开始 KataGo OpenCL 调优...');
  const katagoExe = findEngineExe(KATAGO_DIR, ['katago.exe', 'KataGo.exe']);
  if (!katagoExe) {
    logError('未找到 katago.exe，跳过调优');
    return { success: false, error: 'no_katago_exe' };
  }

  const models = listKatagoModels();
  if (models.length === 0) {
    logError('未找到 KataGo 模型文件，跳过调优');
    return { success: false, error: 'no_models' };
  }

  const tuneCfg = path.join(KATAGO_DIR, 'tune_device1.cfg');
  const tuneConfig = [
    '# KataGo 调优配置',
    `logDir = ${KATAGO_LOGS_DIR.replace(/\\/g, '/')}`,
    'logAllGTPCommunication = false',
    'logSearchInfo = false',
    (gpuInfo.arch === 'gfx1100' || gpuInfo.arch === 'gfx1101') ? 'openclDeviceToUse = 1' : '',
    'numSearchThreads = 6',
    'maxVisits = 500'
  ].filter(Boolean).join('\n');
  fs.writeFileSync(tuneCfg, tuneConfig);

  let tunedCount = 0;
  for (let i = 0; i < models.length; i++) {
    const modelName = models[i];
    const modelPath = path.join(KATAGO_DIR, modelName);
    logInfo(`调优模型 ${i + 1}/${models.length}: ${modelName}`);
    try {
      await new Promise((resolve) => {
        const katago = spawn(katagoExe, ['benchmark', '-model', modelPath, '-config', tuneCfg], {
          cwd: KATAGO_DIR,
          stdio: 'inherit',
          windowsHide: true
        });
        const timer = setTimeout(() => {
          try { katago.kill(); } catch (_) {}
          logWarning(`模型 ${modelName} 调优超时`);
          resolve();
        }, 20 * 60 * 1000);
        katago.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) {
            tunedCount++;
            logSuccess(`模型 ${modelName} 调优完成`);
          } else {
            logWarning(`模型 ${modelName} 调优退出码: ${code}（可忽略，首次运行仍会自动调优）`);
          }
          resolve();
        });
        katago.on('error', (err) => {
          clearTimeout(timer);
          logWarning(`模型 ${modelName} 调优出错: ${err.message}`);
          resolve();
        });
      });
    } catch (e) {
      logWarning(`调优异常: ${e.message}`);
    }
  }

  try { if (fs.existsSync(tuneCfg)) fs.unlinkSync(tuneCfg); } catch (_) {}
  return { success: tunedCount > 0, tunedCount, totalModels: models.length };
}

// ========== KataGo 引擎与官方模型安装/更新（测试无误后删旧） ==========

function selectKatagoAsset(assets, gpuInfo, opts) {
  const candidates = [];
  for (const asset of assets || []) {
    const name = asset.name.toLowerCase();
    if (!name.includes('windows') || !name.includes('x64') || !name.endsWith('.zip')) continue;
    const isBs50 = name.includes('+bs50');
    candidates.push({
      name: asset.name,
      url: asset.browser_download_url,
      isBs50,
      isCuda: name.includes('cuda'),
      isOpenCL: name.includes('opencl') || name.includes('open-cl'),
      isEigenAvx2: name.includes('eigenavx2'),
      isEigen: name.includes('eigen') && !name.includes('eigenavx2')
    });
  }

  const std = candidates.filter(c => !c.isBs50);
  const pool = std.length > 0 ? std : candidates;
  if (pool.length === 0) return null;

  if (opts.forceCpu) return pool.find(c => c.isEigenAvx2) || pool.find(c => c.isEigen) || null;
  if (opts.forceCuda) return pool.find(c => c.isCuda) || pool.find(c => c.isOpenCL) || null;
  if (opts.forceOpencl) return pool.find(c => c.isOpenCL) || null;

  if (gpuInfo.type === 'nvidia' || gpuInfo.type === 'amd' || gpuInfo.type === 'intel') {
    return pool.find(c => c.isOpenCL) || pool.find(c => c.isEigenAvx2) || pool[0];
  }
  return pool.find(c => c.isOpenCL) || pool.find(c => c.isEigenAvx2) || pool.find(c => c.isEigen) || pool[0];
}

async function checkKatagoUpdate(gpuInfo, opts = {}) {
  logInfo('\n========================================');
  logInfo('检查 KataGo 引擎...');
  logInfo('========================================');

  try {
    const release = await fetchGithubLatestRelease('lightvector', 'KataGo');
    const latestVersion = release.tag_name || '';
    const latestNorm = normalizeSemver(latestVersion);
    logInfo(`官方最新版本: ${latestVersion}`);

    const katagoExe = findEngineExe(KATAGO_DIR, ['katago.exe', 'KataGo.exe']);
    let currentNorm = '';
    if (katagoExe && fs.existsSync(katagoExe)) {
      logInfo(`本地引擎: ${path.basename(katagoExe)}`);
      try {
        const versionOutput = execSync(`"${katagoExe}" version`, {
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
        const m = versionOutput.match(/(\d+\.\d+\.\d+)/);
        if (m) currentNorm = m[1];
      } catch (_) {
        const vm = path.basename(katagoExe).match(/v?(\d+\.\d+\.\d+)/);
        if (vm) currentNorm = vm[1];
      }
    } else {
      logWarning('本地未找到 katago.exe，需要全新安装');
    }

    logInfo(`当前版本: ${currentNorm || '未安装'}`);
    const needInstall = !katagoExe || !fs.existsSync(katagoExe);
    const isLatest = !needInstall && currentNorm && latestNorm && currentNorm === latestNorm;

    if (isLatest && !opts.force) {
      logSuccess(`KataGo 已是最新版本 (${currentNorm})`);
      return { updated: false, reason: 'already_latest', currentVersion: currentNorm };
    }

    const chosen = selectKatagoAsset(release.assets, gpuInfo, opts);
    if (!chosen) {
      logWarning('未找到适合 Windows x64 的 KataGo 资源');
      return { updated: false, reason: 'no_windows_assets' };
    }

    if (opts.checkOnly) {
      logInfo(`[只读检查] 待${needInstall ? '安装' : '更新'} KataGo -> ${chosen.name}`);
      return { updated: false, pending: true, reason: needInstall ? 'missing' : 'update_available', target: chosen.name };
    }

    const tmpArchive = path.join(KATAGO_DIR, `_tmp_katago_${Date.now()}.zip`);
    const tmpExtract = path.join(KATAGO_DIR, `_tmp_extract_${Date.now()}`);
    const oldExeAndDlls = fs.readdirSync(KATAGO_DIR).filter(f => {
      const low = f.toLowerCase();
      return low === 'katago.exe' || low.endsWith('.dll');
    });
    let backup = null;
    const createdFiles = [];
    let pendingBackupToClean = null;

    try {
      await downloadFile(chosen.url, tmpArchive, needInstall ? '安装 KataGo' : '更新 KataGo');
      extractArchive(tmpArchive, tmpExtract);

      backup = backupFiles(KATAGO_DIR, oldExeAndDlls);

      const files = walkFiles(tmpExtract);
      let copiedExe = false;
      for (const file of files) {
        if (isNonWindowsPath(file)) continue;
        const base = path.basename(file);
        const low = base.toLowerCase();
        if (low === 'katago.exe') {
          fs.copyFileSync(file, path.join(KATAGO_DIR, 'katago.exe'));
          createdFiles.push('katago.exe');
          copiedExe = true;
        } else if (low.endsWith('.dll')) {
          fs.copyFileSync(file, path.join(KATAGO_DIR, base));
          createdFiles.push(base);
        } else if (low === 'default_gtp.cfg' && !fs.existsSync(path.join(KATAGO_DIR, 'default_gtp.cfg'))) {
          fs.copyFileSync(file, path.join(KATAGO_DIR, 'default_gtp.cfg'));
        }
      }
      if (!copiedExe) {
        throw new Error('压缩包中未找到 katago.exe');
      }

      // 若已有本地模型，立即做真实 GTP 冒烟测试，通过才删除旧版 exe/dll
      if (listKatagoModels().length > 0 && fs.existsSync(path.join(KATAGO_DIR, 'default_gtp.cfg'))) {
        logInfo('正在测试新版 KataGo 引擎...');
        const smoke = await smokeTestKatago();
        if (!smoke.ok) {
          restoreBackup(backup, KATAGO_DIR, createdFiles);
          throw new Error(`新版 KataGo 测试未通过 (${smoke.reason})，已自动回滚旧版本`);
        }
        const deletedOldFiles = cleanupBackup(backup);
        if (deletedOldFiles.length > 0) {
          logSuccess(`新版 KataGo 测试通过，已自动删除旧文件 ${deletedOldFiles.length} 个`);
        }
        backup = null;
        return { updated: true, installed: needInstall, version: latestVersion, gpuType: gpuInfo.type, deletedOldFiles };
      }

      // 新机尚未下载模型：暂保留 backup 待模型就绪测试后再清理
      pendingBackupToClean = backup;
      backup = null;
      logSuccess(`KataGo 二进制已部署完成 (${latestVersion})，待权重就绪后完成验证`);
      return {
        updated: true,
        installed: needInstall,
        version: latestVersion,
        gpuType: gpuInfo.type,
        pendingBackup: pendingBackupToClean,
        createdFiles
      };
    } catch (err) {
      if (backup) restoreBackup(backup, KATAGO_DIR, createdFiles);
      throw err;
    } finally {
      try { if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive); } catch (_) {}
      cleanDirSafe(tmpExtract);
    }
  } catch (e) {
    logError(`KataGo 处理失败: ${e.message}`);
    return { updated: false, error: e.message };
  }
}

function verifyGzipFile(filePath, minBytes = 1024 * 1024, isGzip = true) {
  return new Promise((resolve, reject) => {
    try {
      const stat = fs.statSync(filePath);
      if (stat.size < minBytes) {
        reject(new Error(`文件体积过小 (${stat.size} 字节)，可能下载不完整或被拦截`));
        return;
      }
    } catch (err) {
      reject(err);
      return;
    }

    if (!isGzip) {
      resolve();
      return;
    }

    let outBytes = 0;
    let settled = false;
    const rs = fs.createReadStream(filePath);
    const gunzip = zlib.createGunzip();

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { rs.destroy(); } catch (_) {}
      try { gunzip.destroy(); } catch (_) {}
      reject(new Error(`gzip 完整性校验失败: ${err.message}`));
    };

    rs.on('error', fail);
    gunzip.on('error', fail);
    gunzip.on('data', (chunk) => { outBytes += chunk.length; });
    gunzip.on('end', () => {
      if (settled) return;
      settled = true;
      if (outBytes <= 0) {
        reject(new Error('gzip 解压内容为空'));
        return;
      }
      resolve();
    });

    rs.pipe(gunzip);
  });
}

async function ensureKatagoModels(opts = {}) {
  logInfo('\n检查 KataGo 权重模型...');
  const localModels = listKatagoModels();
  const hasAny = localModels.length > 0;
  const deletedOldFiles = [];

  if (hasAny && !opts.forceModels && !opts.strongModel && !opts.force) {
    logSuccess(`本地已有 KataGo 权重 (${localModels.length} 个): ${localModels.join(', ')}`);
    return { updated: false, models: localModels, deletedOldFiles };
  }

  try {
    const [lightJson, latestJson] = await Promise.all([
      httpGet('https://katagotraining.org/api/networks/?format=json&network_size=b10c384nbt&limit=5').catch(() => '{}'),
      httpGet('https://katagotraining.org/api/networks/?format=json&limit=50')
    ]);
    const lightList = (JSON.parse(lightJson || '{}').results) || [];
    const latestList = (JSON.parse(latestJson || '{}').results) || [];

    const seenNames = new Set();
    const allList = [];
    for (const item of [...latestList, ...lightList]) {
      if (!item || !item.model_file) continue;
      const key = item.name || item.model_file;
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      allList.push(item);
    }

    const lightCandidate =
      allList.find(n => /b10c384nbt/i.test(n.name || ''))
      || allList.find(n => /b10c384/i.test(n.name || ''))
      || allList.find(n => /b10c512/i.test(n.name || ''))
      || allList.find(n => /b18c384/i.test(n.name || ''))
      || allList.find(n => n.model_file);

    const strongCandidate = allList.find(n => /b11c768|b18c384|b28c512/i.test(n.name || '') && n.model_file)
      || allList.find(n => n.model_file);

    const toDownload = [];
    if ((!hasAny || opts.forceModels || opts.force) && lightCandidate) {
      toDownload.push({ label: '轻量快速模型', tier: 'light', net: lightCandidate });
    }
    if (opts.strongModel && strongCandidate) {
      if (!toDownload.some(d => d.net.name === strongCandidate.name)) {
        toDownload.push({ label: '最强棋力大模型', tier: 'strong', net: strongCandidate });
      }
    }

    if (toDownload.length === 0) {
      logWarning('未能从 katagotraining.org 获取可用模型列表');
      return { updated: false, models: localModels, deletedOldFiles };
    }

    const downloaded = [];
    for (const item of toDownload) {
      const fileUrl = item.net.model_file;
      const fileName = path.basename(new URL(fileUrl).pathname);
      const destPath = path.join(KATAGO_DIR, fileName);
      if (fs.existsSync(destPath) && !opts.force) {
        logSuccess(`${item.label} 已存在: ${fileName}`);
        continue;
      }
      if (opts.checkOnly) {
        logInfo(`[只读检查] 待下载 KataGo ${item.label}: ${fileName}`);
        continue;
      }

      const oldSameTierModels = listKatagoModels().filter((m) => {
        if (m === fileName) return false;
        const isLightModel = /b10c384|b10c512|b18c384/i.test(m);
        return item.tier === 'light' ? isLightModel : !isLightModel;
      });

      const partPath = `${destPath}.part`;
      try {
        await downloadFile(fileUrl, partPath, `下载 ${item.label}`);
        await verifyGzipFile(partPath, 1024 * 1024, fileName.toLowerCase().endsWith('.gz'));
        fs.renameSync(partPath, destPath);

        // 用真实 KataGo 进程测试新下载模型是否能正常加载响应
        let canDeleteOld = true;
        if (findEngineExe(KATAGO_DIR, ['katago.exe', 'KataGo.exe'])) {
          logInfo(`正在测试新下载权重: ${fileName} ...`);
          const smoke = await smokeTestKatago(fileName);
          if (smoke.ok) {
            logSuccess(`新模型 ${fileName} 测试通过！`);
          } else if (smoke.reason === 'timeout') {
            canDeleteOld = false;
            logWarning(`新模型 ${fileName} 已通过 gzip 完整性校验并保留，但首次 GTP 启动超时（常见于新机首次 OpenCL 编译/未调优），请稍后运行 --verify-only 或 --tune 验证`);
          } else {
            const stderrText = smoke.stderr || '';
            if (/corrupt|invalid|failed to (load|parse)|unsupported.*model|incompatible.*model/i.test(stderrText)) {
              try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch (_) {}
              throw new Error(`新模型 ${fileName} 测试失败 (${smoke.reason})，已删除损坏文件并保留旧模型`);
            }
            canDeleteOld = false;
            logWarning(`新模型 ${fileName} 已通过 gzip 完整性校验并保留，但 KataGo 进程测试异常 (${smoke.reason}${stderrText ? `: ${stderrText.slice(-160)}` : ''})；若当前显卡 OpenCL 不兼容，可运行 update-engines.bat --cpu 切换 CPU 版`);
          }
        }

        // 测试通过后自动删除同级别旧权重文件
        if (canDeleteOld) {
          for (const oldM of oldSameTierModels) {
            try {
              fs.unlinkSync(path.join(KATAGO_DIR, oldM));
              deletedOldFiles.push(oldM);
              logSuccess(`已自动删除旧权重: ${oldM}`);
            } catch (_) {}
          }
        }
        downloaded.push(fileName);
      } finally {
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
      }
    }

    return { updated: downloaded.length > 0, downloaded, models: listKatagoModels(), deletedOldFiles };
  } catch (e) {
    logError(`获取 KataGo 权重失败: ${e.message}`);
    return { updated: false, error: e.message, models: localModels, deletedOldFiles };
  }
}

// ========== Pikafish 安装与更新（测试无误后删旧） ==========

function pickBestPikafishExe(exeFiles) {
  const rank = (filePath) => {
    const low = path.basename(filePath).toLowerCase();
    if (low.includes('avx2')) return 1;
    if (low.includes('bmi2')) return 2;
    if (low.includes('sse41') || low.includes('sse')) return 3;
    if (low.includes('popcnt')) return 4;
    if (low.includes('vnni') || low.includes('avx512')) return 5;
    return 6;
  };
  return [...exeFiles].sort((a, b) => rank(a) - rank(b))[0];
}

async function checkPikafishUpdate(opts = {}) {
  logInfo('\n========================================');
  logInfo('检查 Pikafish 引擎与 NNUE 权重...');
  logInfo('========================================');

  try {
    const release = await fetchGithubLatestRelease('official-pikafish', 'Pikafish');
    const latestVersion = release.tag_name || '';
    logInfo(`官方最新版本: ${latestVersion}`);

    const pikafishExe = findEngineExe(PIKAFISH_DIR, ['Pikafish.exe', 'pikafish.exe', 'Pikafish64.exe', 'pikafish64.exe']);
    const hasNnue = fs.existsSync(path.join(PIKAFISH_DIR, 'pikafish.nnue'));
    let currentVersion = '';

    if (pikafishExe && fs.existsSync(pikafishExe)) {
      logInfo(`本地引擎: ${path.basename(pikafishExe)} (NNUE权重: ${hasNnue ? '已就绪' : '缺失'})`);
      try {
        const versionOutput = execSync(`"${pikafishExe}" bench 1 1 1 default depth`, {
          encoding: 'utf8',
          timeout: 10000,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
        const match = versionOutput.match(/Pikafish[^\d]*(\d{4}[-_]?\d{2}[-_]?\d{2})/i);
        if (match) currentVersion = match[1].replace(/[-_]/g, '');
      } catch (_) {
        const baseMatch = path.basename(pikafishExe, '.exe').match(/(\d{8}|\d{4}[-_]\d{2}[-_]\d{2})/);
        if (baseMatch) currentVersion = baseMatch[1].replace(/[-_]/g, '');
      }
    } else {
      logWarning('本地未找到 pikafish.exe，需要全新安装');
    }

    logInfo(`当前版本: ${currentVersion || '未安装'}`);
    const needRepairOrInstall = !pikafishExe || !hasNnue;
    const currentNum = normalizeDigits(currentVersion);
    const latestNum = normalizeDigits(latestVersion);
    const isLatest = !needRepairOrInstall && currentNum && latestNum && parseInt(currentNum, 10) >= parseInt(latestNum, 10);

    if (isLatest && !opts.force) {
      logSuccess(`Pikafish 已是最新版本 (${currentVersion})`);
      return { updated: false, reason: 'already_latest' };
    }

    let chosen = null;
    for (const asset of release.assets || []) {
      const name = asset.name.toLowerCase();
      if ((name.endsWith('.7z') || name.endsWith('.zip')) && (name.includes('windows') || name.includes('win'))) {
        chosen = asset;
        break;
      }
    }
    if (!chosen) chosen = (release.assets || []).find(a => /\.(7z|zip)$/i.test(a.name));
    if (!chosen) {
      logWarning('未找到 Pikafish 下载资源');
      return { updated: false, reason: 'no_assets' };
    }

    if (opts.checkOnly) {
      logInfo(`[只读检查] 待${needRepairOrInstall ? '安装/补齐' : '更新'} Pikafish -> ${chosen.name}`);
      return { updated: false, pending: true, reason: needRepairOrInstall ? 'missing' : 'update_available', target: chosen.name };
    }

    const ext = chosen.name.toLowerCase().endsWith('.7z') ? '.7z' : '.zip';
    const tmpArchive = path.join(PIKAFISH_DIR, `_tmp_pikafish_${Date.now()}${ext}`);
    const tmpExtract = path.join(PIKAFISH_DIR, `_tmp_extract_${Date.now()}`);
    const oldFiles = fs.readdirSync(PIKAFISH_DIR).filter(f => /\.(exe|nnue)$/i.test(f));
    let backup = null;
    const createdFiles = [];

    try {
      await downloadFile(chosen.browser_download_url, tmpArchive, needRepairOrInstall ? '安装 Pikafish' : '更新 Pikafish');
      extractArchive(tmpArchive, tmpExtract);

      const files = walkFiles(tmpExtract);
      const exeFiles = files.filter(f => f.toLowerCase().endsWith('.exe') && !isNonWindowsPath(f));
      const nnueFiles = files.filter(f => f.toLowerCase().endsWith('.nnue'));
      if (exeFiles.length === 0) throw new Error('压缩包中未找到 Windows pikafish.exe');

      backup = backupFiles(PIKAFISH_DIR, oldFiles);

      const bestExe = pickBestPikafishExe(exeFiles);
      fs.copyFileSync(bestExe, path.join(PIKAFISH_DIR, 'pikafish.exe'));
      createdFiles.push('pikafish.exe');
      logInfo(`已部署可执行文件: ${path.basename(bestExe)} -> pikafish.exe`);

      if (nnueFiles.length > 0) {
        fs.copyFileSync(nnueFiles[0], path.join(PIKAFISH_DIR, 'pikafish.nnue'));
        createdFiles.push('pikafish.nnue');
        logInfo(`已部署权重文件: ${path.basename(nnueFiles[0])} -> pikafish.nnue`);
      }

      logInfo('正在测试新版 Pikafish 引擎与 NNUE 权重...');
      const smoke = await smokeTestPikafish();
      if (!smoke.ok) {
        restoreBackup(backup, PIKAFISH_DIR, createdFiles);
        throw new Error(`新版 Pikafish 测试未通过 (${smoke.reason})，已自动回滚旧版本`);
      }
      const deletedOldFiles = cleanupBackup(backup);
      if (deletedOldFiles.length > 0) {
        logSuccess(`新版 Pikafish 测试通过，已自动删除旧文件: ${deletedOldFiles.join(', ')}`);
      }
      backup = null;
      return { updated: true, installed: needRepairOrInstall, version: latestVersion, deletedOldFiles };
    } catch (err) {
      if (backup) restoreBackup(backup, PIKAFISH_DIR, createdFiles);
      throw err;
    } finally {
      try { if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive); } catch (_) {}
      cleanDirSafe(tmpExtract);
    }
  } catch (e) {
    logError(`Pikafish 处理失败: ${e.message}`);
    return { updated: false, error: e.message };
  }
}

// ========== Rapfi 安装与更新（测试无误后删旧） ==========

async function fetchRapfiRelease() {
  return fetchGithubLatestRelease('dotb1ue', 'rapfi', { allowPrereleaseFallback: true });
}

async function checkRapfiUpdate(opts = {}) {
  logInfo('\n========================================');
  logInfo('检查 Rapfi 引擎与五子棋权重...');
  logInfo('========================================');

  try {
    const release = await fetchRapfiRelease();
    const latestVersion = release.tag_name || '';
    logInfo(`官方最新版本: ${latestVersion}`);

    const exes = listRapfiExes();
    const weights = listRapfiWeights();
    let currentVersion = '';

    if (exes.length > 0) {
      logInfo(`本地引擎: ${exes.join(', ')} (权重数: ${weights.length})`);
      for (const f of exes) {
        const vm = f.match(/(\d{6})/);
        if (vm) { currentVersion = vm[1]; break; }
      }
      if (!currentVersion) {
        const stats = fs.statSync(path.join(RAPFI_DIR, exes[0]));
        const d = stats.mtime;
        currentVersion = String(d.getFullYear()).slice(-2)
          + String(d.getMonth() + 1).padStart(2, '0')
          + String(d.getDate()).padStart(2, '0');
      }
    } else {
      logWarning('本地未找到 pbrain-rapfi-windows-*.exe，需要全新安装');
    }

    logInfo(`当前版本: ${currentVersion || '未安装'}`);
    const needRepairOrInstall = exes.length === 0 || weights.length === 0;
    const currentNum = normalizeDigits(currentVersion);
    const latestNum = normalizeDigits(latestVersion);
    const isLatest = !needRepairOrInstall && currentNum && latestNum && parseInt(currentNum, 10) >= parseInt(latestNum, 10);

    if (isLatest && !opts.force) {
      logSuccess(`Rapfi 已是最新版本 (${currentVersion})`);
      return { updated: false, reason: 'already_latest' };
    }

    const chosen = (release.assets || []).find(a => {
      const n = a.name.toLowerCase();
      return (n.includes('rapfi-engine') || n.includes('windows')) && /\.(7z|zip)$/i.test(n);
    });
    if (!chosen) {
      logWarning('未找到 Rapfi 下载资源');
      return { updated: false, reason: 'no_assets' };
    }

    if (opts.checkOnly) {
      logInfo(`[只读检查] 待${needRepairOrInstall ? '安装/补齐' : '更新'} Rapfi -> ${chosen.name}`);
      return { updated: false, pending: true, reason: needRepairOrInstall ? 'missing' : 'update_available', target: chosen.name };
    }

    const ext = chosen.name.toLowerCase().endsWith('.7z') ? '.7z' : '.zip';
    const tmpArchive = path.join(RAPFI_DIR, `_tmp_rapfi_${Date.now()}${ext}`);
    const tmpExtract = path.join(RAPFI_DIR, `_tmp_extract_${Date.now()}`);
    const oldFiles = fs.readdirSync(RAPFI_DIR).filter(f => /\.(exe|bin|lz4)$/i.test(f));
    let backup = null;
    const createdFiles = [];

    try {
      await downloadFile(chosen.browser_download_url, tmpArchive, needRepairOrInstall ? '安装 Rapfi' : '更新 Rapfi');
      extractArchive(tmpArchive, tmpExtract);

      backup = backupFiles(RAPFI_DIR, oldFiles);

      const files = walkFiles(tmpExtract);
      let exeCopied = 0;
      let weightCopied = 0;
      for (const file of files) {
        if (isNonWindowsPath(file)) continue;
        const base = path.basename(file);
        const low = base.toLowerCase();
        if (low.endsWith('.exe') && low.includes('windows') && low.includes('rapfi')) {
          fs.copyFileSync(file, path.join(RAPFI_DIR, base));
          createdFiles.push(base);
          exeCopied++;
        } else if (low.endsWith('.bin.lz4') || low.endsWith('.bin')) {
          fs.copyFileSync(file, path.join(RAPFI_DIR, base));
          createdFiles.push(base);
          weightCopied++;
        } else if (low === 'config.toml' && !fs.existsSync(path.join(RAPFI_DIR, 'config.toml'))) {
          fs.copyFileSync(file, path.join(RAPFI_DIR, 'config.toml'));
        }
      }
      if (exeCopied === 0) {
        for (const file of files) {
          if (isNonWindowsPath(file)) continue;
          const base = path.basename(file);
          if (base.toLowerCase().endsWith('.exe')) {
            fs.copyFileSync(file, path.join(RAPFI_DIR, base));
            createdFiles.push(base);
            exeCopied++;
          }
        }
      }
      if (exeCopied === 0) {
        throw new Error('压缩包中未找到 Rapfi Windows 可执行文件');
      }
      logInfo(`已平铺部署 Rapfi 可执行文件 ${exeCopied} 个、权重文件 ${weightCopied} 个`);

      logInfo('正在测试新版 Rapfi 引擎与权重...');
      const smoke = await smokeTestRapfi();
      if (!smoke.ok) {
        restoreBackup(backup, RAPFI_DIR, createdFiles);
        throw new Error(`新版 Rapfi 测试未通过 (${smoke.reason})，已自动回滚旧版本`);
      }
      const deletedOldFiles = cleanupBackup(backup);
      if (deletedOldFiles.length > 0) {
        logSuccess(`新版 Rapfi 测试通过，已自动删除旧文件 ${deletedOldFiles.length} 个`);
      }
      backup = null;
      return { updated: true, installed: needRepairOrInstall, version: latestVersion, deletedOldFiles };
    } catch (err) {
      if (backup) restoreBackup(backup, RAPFI_DIR, createdFiles);
      throw err;
    } finally {
      try { if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive); } catch (_) {}
      cleanDirSafe(tmpExtract);
    }
  } catch (e) {
    logError(`Rapfi 处理失败: ${e.message}`);
    return { updated: false, error: e.message };
  }
}

// ========== 自动启动项目验证全引擎，正常后自动关闭 ==========

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function verifyProjectBoot() {
  logInfo('\n========================================');
  logInfo('启动项目验证所有引擎就绪状态...');
  logInfo('========================================');

  const port = await findFreePort();
  const tempDb = path.join(os.tmpdir(), `huolong-engine-verify-${Date.now()}.db`);
  const serverEntry = path.join(ROOT_DIR, 'app', 'server.js');
  let child = null;
  let logs = '';

  const stopChild = async () => {
    if (!child || child.killed || child.exitCode !== null) return;
    await new Promise((resolve) => {
      const forceTimer = setTimeout(() => {
        try { child.kill(); } catch (_) {}
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(forceTimer);
        resolve();
      });
      try { child.kill('SIGTERM'); } catch (_) {}
    });
  };

  try {
    child = spawn(process.execPath, [serverEntry], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(port),
        DB_FILE: tempDb,
        ENABLED_GAMES: 'huolong,gomoku,xiangqi,go',
        KATAGO_ENABLED: '1',
        PIKAFISH_ENABLED: '1',
        RAPFI_ENABLED: '1',
        LOG_LEVEL: 'warn'
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    child.stdout.on('data', d => { logs += d.toString(); });
    child.stderr.on('data', d => { logs += d.toString(); });

    const deadline = Date.now() + 18000;
    let health = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`项目进程意外退出 (code=${child.exitCode}): ${logs.slice(-300)}`);
      }
      try {
        const raw = await httpGet(`http://127.0.0.1:${port}/health`);
        const parsed = JSON.parse(raw);
        if (parsed && parsed.ok) {
          health = parsed;
          break;
        }
      } catch (_) {}
      await new Promise(r => setTimeout(r, 350));
    }

    if (!health) {
      throw new Error(`项目启动超时 (18s): ${logs.slice(-300)}`);
    }

    const eng = health.engines || {};
    const katagoOk = !!(eng.katago && eng.katago.ok);
    const pikafishOk = !!(eng.pikafish && eng.pikafish.ok);
    const rapfiOk = !!(eng.rapfi && eng.rapfi.ok);
    const allOk = katagoOk && pikafishOk && rapfiOk;

    logInfo(`项目已启动于临时端口 ${port}，健康检查结果:`);
    logInfo(`  - KataGo   : ${katagoOk ? `✅ 正常 (模型: ${eng.katago.model || '已加载'})` : `❌ 异常 (${eng.katago?.reason || 'unknown'})`}`);
    logInfo(`  - Pikafish : ${pikafishOk ? '✅ 正常' : `❌ 异常 (${eng.pikafish?.reason || 'unknown'})`}`);
    logInfo(`  - Rapfi    : ${rapfiOk ? '✅ 正常' : `❌ 异常 (${eng.rapfi?.reason || 'unknown'})`}`);

    await stopChild();
    logInfo('验证完成，已自动关闭临时项目进程');
    return { ok: allOk, katagoOk, pikafishOk, rapfiOk, health };
  } catch (err) {
    await stopChild();
    return { ok: false, error: err.message };
  } finally {
    await new Promise(r => setTimeout(r, 300));
    [tempDb, `${tempDb}-wal`, `${tempDb}-shm`].forEach((f) => {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
    });
  }
}

// ========== 主程序 ==========

async function main() {
  console.log('\n════════════════════════════════════════════');
  console.log('       🏁 智能引擎安装、更新与验证脚本');
  console.log('════════════════════════════════════════════\n');

  writeLog('========================================');
  writeLog('       智能引擎安装/更新开始');
  writeLog('========================================');

  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const verifyOnly = args.includes('--verify-only');
  const noBootVerify = args.includes('--no-boot-verify');
  const tuneOnly = args.includes('--tune');
  const noTune = args.includes('--no-tune');
  const force = args.includes('--force');
  const forceModels = args.includes('--models');
  const strongModel = args.includes('--strong-model');
  const forceCuda = args.includes('--cuda');
  const forceCpu = args.includes('--cpu');
  const forceOpencl = args.includes('--opencl');

  const hasEngineFilter = args.some(a => ['--katago', '--pikafish', '--rapfi', '--models', '--strong-model'].includes(a));
  const doKatago = !hasEngineFilter || args.includes('--katago') || forceModels || strongModel;
  const doPikafish = !hasEngineFilter || args.includes('--pikafish');
  const doRapfi = !hasEngineFilter || args.includes('--rapfi');

  [KATAGO_DIR, PIKAFISH_DIR, RAPFI_DIR].forEach(ensureDir);

  const beforeStatus = inspectEngineReadiness();
  logInfo('当前本地引擎就绪检查:');
  logInfo(`  - KataGo   (围棋):   ${beforeStatus.katago.ready ? '✅ 就绪' : '⚠ 缺失'} [exe:${beforeStatus.katago.exe ? '有' : '缺'}, 模型:${beforeStatus.katago.models.length}个, 配置:${beforeStatus.katago.cfg ? '有' : '缺'}]`);
  logInfo(`  - Pikafish (象棋):   ${beforeStatus.pikafish.ready ? '✅ 就绪' : '⚠ 缺失'} [exe:${beforeStatus.pikafish.exe ? '有' : '缺'}, NNUE:${beforeStatus.pikafish.nnue ? '有' : '缺'}]`);
  logInfo(`  - Rapfi    (五子棋): ${beforeStatus.rapfi.ready ? '✅ 就绪' : '⚠ 缺失'} [exe:${beforeStatus.rapfi.exes.length}个, 权重:${beforeStatus.rapfi.weights.length}个, 配置:${beforeStatus.rapfi.cfg ? '有' : '缺'}]`);

  const gpuInfo = detectGPU();
  console.log('');

  if (tuneOnly) {
    const tuningStatus = checkKatagoTuning(gpuInfo.arch);
    if (!tuningStatus.needsTuning && !force) {
      logSuccess(`KataGo 已针对 ${gpuInfo.arch} 调优，跳过`);
    } else {
      await runKatagoTuning(gpuInfo);
    }
    return;
  }

  const results = {};
  const allDeletedOldFiles = [];

  if (!verifyOnly) {
    if (doKatago) {
      if ((!forceModels && !strongModel) || args.includes('--katago') || !hasEngineFilter) {
        results.katago = await checkKatagoUpdate(gpuInfo, { checkOnly, force, forceCuda, forceCpu, forceOpencl });
        if (results.katago?.deletedOldFiles) allDeletedOldFiles.push(...results.katago.deletedOldFiles);
      }
      results.katagoModels = await ensureKatagoModels({ checkOnly, forceModels, strongModel, force });
      if (results.katagoModels?.deletedOldFiles) allDeletedOldFiles.push(...results.katagoModels.deletedOldFiles);

      // 若之前刚安装 KataGo 二进制并暂存了旧文件，此时权重已落盘，立即执行测试与清理
      if (results.katago?.pendingBackup) {
        if (listKatagoModels().length > 0 && fs.existsSync(path.join(KATAGO_DIR, 'default_gtp.cfg'))) {
          logInfo('正在测试新安装的 KataGo 引擎...');
          const smoke = await smokeTestKatago();
          if (smoke.ok) {
            const cleaned = cleanupBackup(results.katago.pendingBackup);
            allDeletedOldFiles.push(...cleaned);
            logSuccess(`新 KataGo 测试通过，已清理旧文件 ${cleaned.length} 个`);
          } else {
            restoreBackup(results.katago.pendingBackup, KATAGO_DIR, results.katago.createdFiles || []);
            results.katago.updated = false;
            results.katago.error = `KataGo 测试未通过 (${smoke.reason})，已回滚旧版本`;
            logError(results.katago.error);
          }
        }
      }

      if (!checkOnly && !noTune && !forceCpu) {
        const tuningStatus = checkKatagoTuning(gpuInfo.arch);
        if (!tuningStatus.needsTuning) {
          logSuccess(`KataGo 已针对 ${gpuInfo.arch} 调优，无需重复调优`);
        } else if (findEngineExe(KATAGO_DIR, ['katago.exe', 'KataGo.exe']) && listKatagoModels().length > 0) {
          await runKatagoTuning(gpuInfo);
        }
      }
    }

    if (doPikafish) {
      results.pikafish = await checkPikafishUpdate({ checkOnly, force });
      if (results.pikafish?.deletedOldFiles) allDeletedOldFiles.push(...results.pikafish.deletedOldFiles);
    }

    if (doRapfi) {
      results.rapfi = await checkRapfiUpdate({ checkOnly, force });
      if (results.rapfi?.deletedOldFiles) allDeletedOldFiles.push(...results.rapfi.deletedOldFiles);
    }
  } else {
    logInfo('执行三引擎独立进程冒烟测试...');
    const [kSmoke, pSmoke, rSmoke] = await Promise.all([
      smokeTestKatago(),
      smokeTestPikafish(),
      smokeTestRapfi()
    ]);
    logInfo(`  - KataGo   冒烟测试: ${kSmoke.ok ? `✅ 通过 (${kSmoke.model})` : `❌ 失败 (${kSmoke.reason})`}`);
    logInfo(`  - Pikafish 冒烟测试: ${pSmoke.ok ? `✅ 通过 (${pSmoke.exe})` : `❌ 失败 (${pSmoke.reason})`}`);
    logInfo(`  - Rapfi    冒烟测试: ${rSmoke.ok ? `✅ 通过 (${rSmoke.exe})` : `❌ 失败 (${rSmoke.reason})`}`);
    if (!kSmoke.ok || !pSmoke.ok || !rSmoke.ok) {
      process.exitCode = 1;
    }
  }

  let bootVerify = null;
  if (!checkOnly && !noBootVerify) {
    bootVerify = await verifyProjectBoot();
    if (!bootVerify.ok) {
      process.exitCode = 1;
    }
  }

  const afterStatus = inspectEngineReadiness();

  console.log('\n════════════════════════════════════════════');
  console.log('            📊 引擎结果与项目验证汇总');
  console.log('════════════════════════════════════════════');
  const formatAction = (res, modelsRes) => {
    if (res?.updated) return res.installed ? `⬇ 已全新安装 ${res.version}` : `⬆ 已更新至 ${res.version}`;
    if (modelsRes?.updated) return `⬇ 已下载权重 (${modelsRes.downloaded.join(', ')})`;
    if (res?.pending) return `⏳ 可更新 (${res.target})`;
    if (res?.error) return `❌ 失败 (${res.error})`;
    return '✓ 已是最新';
  };
  console.log(`KataGo   (围棋)  : ${afterStatus.katago.ready ? '✅ 就绪' : '❌ 未就绪'} | ${verifyOnly ? '冒烟已测' : formatAction(results.katago, results.katagoModels)}`);
  console.log(`Pikafish (象棋)  : ${afterStatus.pikafish.ready ? '✅ 就绪' : '❌ 未就绪'} | ${verifyOnly ? '冒烟已测' : formatAction(results.pikafish)}`);
  console.log(`Rapfi    (五子棋): ${afterStatus.rapfi.ready ? '✅ 就绪' : '❌ 未就绪'} | ${verifyOnly ? '冒烟已测' : formatAction(results.rapfi)}`);
  if (allDeletedOldFiles.length > 0) {
    console.log(`旧文件清理       : 🗑 测试通过后已自动删除 ${allDeletedOldFiles.length} 个旧文件 (${allDeletedOldFiles.join(', ')})`);
  }
  if (bootVerify) {
    console.log(`项目启停验证     : ${bootVerify.ok ? '✅ 项目启动正常、三引擎全绿，已自动关闭测试服务' : `❌ 未通过 (${bootVerify.error || '部分引擎异常'})`}`);
  }
  console.log('\n日志文件: ' + UPDATE_LOG);
  console.log('正式启动项目请运行: start.bat');
  console.log('════════════════════════════════════════════\n');
}

main().catch((err) => {
  logError(`脚本执行异常: ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
});
