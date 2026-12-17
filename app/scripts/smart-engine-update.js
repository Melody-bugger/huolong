/**
 * 智能引擎安装、更新与调优脚本
 * 支持新电脑 git clone 后一键下载并平铺部署 KataGo、Pikafish、Rapfi 引擎及权重模型，
 * 同时保留日常增量更新、显卡架构检测与 KataGo OpenCL 调优能力。
 *
 * 使用方法:
 *   node app/scripts/smart-engine-update.js                 # 一键检查：缺则安装、旧则更新、自动补齐权重
 *   node app/scripts/smart-engine-update.js --check         # 只读检查本地就绪状态与远端最新版本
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
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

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

// ========== 通用文件与版本辅助 ==========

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

// ========== 网络请求与多源下载 ==========

function httpGet(url, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      reject(new Error('HTTP 重定向次数过多'));
      return;
    }
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, {
      headers: {
        'User-Agent': 'huolong-engine-updater/2.0',
        Accept: 'application/json'
      }
    }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        const nextUrl = new URL(res.headers.location, url).toString();
        res.resume();
        httpGet(nextUrl, redirectCount + 1).then(resolve).catch(reject);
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

function buildDownloadCandidates(url) {
  if (!url.includes('github.com')) return [url];
  const customMirror = String(process.env.GITHUB_MIRROR || '').trim().replace(/\/+$/, '');
  const list = [];
  if (customMirror) {
    list.push({ name: '自定义镜像', url: `${customMirror}/${url}` });
  }
  // 优先直连官方地址，失败/超时后再切换备用镜像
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

function extractArchive(archivePath, destDir) {
  logInfo(`正在解压: ${path.basename(archivePath)}`);
  ensureDir(destDir);
  const low = archivePath.toLowerCase();
  const isZip = low.endsWith('.zip');

  if (process.platform === 'win32') {
    // 1. Windows 10/11 原生 bsdtar (tar.exe)，同时支持 .zip 与 .7z
    try {
      execSync(`tar -xf "${archivePath}" -C "${destDir}"`, { stdio: 'pipe', windowsHide: true });
      logInfo('使用系统内置 tar 解压成功');
      return;
    } catch (_) {}

    // 2. 7-Zip (PATH 或默认安装路径)
    const sevenZipCandidates = [
      '7z',
      'C:\\Program Files\\7-Zip\\7z.exe',
      'C:\\Program Files (x86)\\7-Zip\\7z.exe'
    ];
    for (const cmd of sevenZipCandidates) {
      if (cmd !== '7z' && !fs.existsSync(cmd)) continue;
      try {
        execSync(`"${cmd}" x "${archivePath}" -o"${destDir}" -y`, { stdio: 'pipe', windowsHide: true });
        logInfo('使用 7-Zip 解压成功');
        return;
      } catch (_) {}
    }

    // 3. Bandizip
    const bandiPaths = [
      'C:\\Program Files\\Bandizip\\bz.exe',
      'C:\\Program Files (x86)\\Bandizip\\bz.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Bandizip', 'bz.exe'),
      path.join(process.env.PROGRAMFILES || '', 'Bandizip', 'bz.exe')
    ];
    for (const bzPath of bandiPaths) {
      if (fs.existsSync(bzPath)) {
        try {
          execSync(`"${bzPath}" x -y "${archivePath}" "${destDir}"`, { stdio: 'pipe', windowsHide: true });
          logInfo('使用 BandiZip 解压成功');
          return;
        } catch (_) {}
      }
    }

    // 4. PowerShell Expand-Archive（仅限 .zip）
    if (isZip) {
      try {
        execSync(
          `powershell -NoProfile -Command "Expand-Archive -LiteralPath '${archivePath}' -DestinationPath '${destDir}' -Force"`,
          { stdio: 'pipe', windowsHide: true }
        );
        logInfo('使用 PowerShell Expand-Archive 解压成功');
        return;
      } catch (_) {}
    }

    throw new Error('解压失败：请确保使用 Windows 10/11 内置 tar，或安装 7-Zip / Bandizip');
  }

  // Linux / macOS
  if (isZip) {
    execSync(`unzip -o "${archivePath}" -d "${destDir}"`, { stdio: 'pipe' });
  } else {
    execSync(`7z x "${archivePath}" -o"${destDir}" -y`, { stdio: 'pipe' });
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
        // 多显卡（如核显+独显）优先按独显分类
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

// ========== KataGo 引擎与官方模型安装/更新 ==========

function selectKatagoAsset(assets, gpuInfo, opts) {
  const candidates = [];
  for (const asset of assets || []) {
    const name = asset.name.toLowerCase();
    if (!name.includes('windows') || !name.includes('x64') || !name.endsWith('.zip')) continue;
    // 优先标准 19 路包，排除 +bs50 大体积包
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

  if (opts.forceCpu) {
    return pool.find(c => c.isEigenAvx2) || pool.find(c => c.isEigen) || null;
  }
  if (opts.forceCuda) {
    return pool.find(c => c.isCuda) || pool.find(c => c.isOpenCL) || null;
  }
  if (opts.forceOpencl) {
    return pool.find(c => c.isOpenCL) || null;
  }

  // 默认优先 OpenCL（NVIDIA/AMD/Intel 均可开箱即用，无需 CUDA Toolkit，约 6MB）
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
    const data = await httpGet('https://api.github.com/repos/lightvector/KataGo/releases/latest');
    const release = JSON.parse(data);
    const latestVersion = release.tag_name || '';
    const latestNorm = normalizeSemver(latestVersion);
    logInfo(`官方最新版本: ${latestVersion}`);

    const katagoExe = findEngineExe(KATAGO_DIR, ['katago.exe', 'KataGo.exe']);
    let currentNorm = '';
    if (katagoExe && fs.existsSync(katagoExe)) {
      logInfo(`本地引擎: ${path.basename(katagoExe)}`);
      try {
        const versionOutput = execSync(`"${katagoExe}" version`, { encoding: 'utf8', timeout: 5000, windowsHide: true });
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
    try {
      await downloadFile(chosen.url, tmpArchive, needInstall ? '安装 KataGo' : '更新 KataGo');
      extractArchive(tmpArchive, tmpExtract);

      // 平铺部署：katago.exe、全部 *.dll，以及仅在缺失时补充 default_gtp.cfg
      const files = walkFiles(tmpExtract);
      let copiedExe = false;
      for (const file of files) {
        if (isNonWindowsPath(file)) continue;
        const base = path.basename(file);
        const low = base.toLowerCase();
        if (low === 'katago.exe') {
          fs.copyFileSync(file, path.join(KATAGO_DIR, 'katago.exe'));
          copiedExe = true;
        } else if (low.endsWith('.dll')) {
          fs.copyFileSync(file, path.join(KATAGO_DIR, base));
        } else if (low === 'default_gtp.cfg' && !fs.existsSync(path.join(KATAGO_DIR, 'default_gtp.cfg'))) {
          fs.copyFileSync(file, path.join(KATAGO_DIR, 'default_gtp.cfg'));
        }
      }
      if (!copiedExe) {
        throw new Error('压缩包中未找到 katago.exe');
      }
    } finally {
      try { if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive); } catch (_) {}
      cleanDirSafe(tmpExtract);
    }

    logSuccess(`KataGo 已部署完成 (${latestVersion})`);
    return { updated: true, installed: needInstall, version: latestVersion, gpuType: gpuInfo.type };
  } catch (e) {
    logError(`KataGo 处理失败: ${e.message}`);
    return { updated: false, error: e.message };
  }
}

async function ensureKatagoModels(opts = {}) {
  logInfo('\n检查 KataGo 权重模型...');
  const localModels = listKatagoModels();
  const hasAny = localModels.length > 0;

  if (hasAny && !opts.forceModels && !opts.strongModel && !opts.force) {
    logSuccess(`本地已有 KataGo 权重 (${localModels.length} 个): ${localModels.join(', ')}`);
    return { updated: false, models: localModels };
  }

  try {
    // 并行拉取轻量 b10c384/b10c512 列表与最新列表
    const [lightJson, latestJson] = await Promise.all([
      httpGet('https://katagotraining.org/api/networks/?format=json&network_size=b10c384nbt&limit=5').catch(() => '{}'),
      httpGet('https://katagotraining.org/api/networks/?format=json&limit=20')
    ]);
    const lightList = (JSON.parse(lightJson || '{}').results) || [];
    const latestList = (JSON.parse(latestJson || '{}').results) || [];

    const lightCandidate =
      lightList.find(n => n.model_file)
      || latestList.find(n => /b10c384/i.test(n.name || '') && n.model_file)
      || latestList.find(n => /b10c512/i.test(n.name || '') && n.model_file)
      || latestList.find(n => n.model_file);

    const strongCandidate = latestList.find(n => /b11c768|b18c384|b28c512/i.test(n.name || '') && n.model_file)
      || latestList.find(n => n.model_file);

    const toDownload = [];
    if ((!hasAny || opts.forceModels || opts.force) && lightCandidate) {
      toDownload.push({ label: '轻量快速模型', net: lightCandidate });
    }
    if (opts.strongModel && strongCandidate) {
      if (!toDownload.some(d => d.net.name === strongCandidate.name)) {
        toDownload.push({ label: '最强棋力大模型', net: strongCandidate });
      }
    }

    if (toDownload.length === 0) {
      logWarning('未能从 katagotraining.org 获取可用模型列表');
      return { updated: false, models: localModels };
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
      const partPath = `${destPath}.part`;
      try {
        await downloadFile(fileUrl, partPath, `下载 ${item.label}`);
        fs.renameSync(partPath, destPath);
        logSuccess(`已安装 KataGo 模型: ${fileName}`);
        downloaded.push(fileName);
      } finally {
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (_) {}
      }
    }

    return { updated: downloaded.length > 0, downloaded, models: listKatagoModels() };
  } catch (e) {
    logError(`获取 KataGo 权重失败: ${e.message}`);
    return { updated: false, error: e.message, models: localModels };
  }
}

// ========== Pikafish 安装与更新 ==========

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
    const data = await httpGet('https://api.github.com/repos/official-pikafish/Pikafish/releases/latest');
    const release = JSON.parse(data);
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
      if (name.endsWith('.7z') || name.endsWith('.zip')) {
        if (name.includes('windows') || name.includes('win')) {
          chosen = asset;
          break;
        }
      }
    }
    if (!chosen) {
      chosen = (release.assets || []).find(a => /\.(7z|zip)$/i.test(a.name));
    }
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
    try {
      await downloadFile(chosen.browser_download_url, tmpArchive, needRepairOrInstall ? '安装 Pikafish' : '更新 Pikafish');
      extractArchive(tmpArchive, tmpExtract);

      const files = walkFiles(tmpExtract);
      const exeFiles = files.filter(f => f.toLowerCase().endsWith('.exe') && !isNonWindowsPath(f));
      const nnueFiles = files.filter(f => f.toLowerCase().endsWith('.nnue'));

      if (exeFiles.length === 0) {
        throw new Error('压缩包中未找到 Windows pikafish.exe');
      }
      const bestExe = pickBestPikafishExe(exeFiles);
      fs.copyFileSync(bestExe, path.join(PIKAFISH_DIR, 'pikafish.exe'));
      logInfo(`已部署可执行文件: ${path.basename(bestExe)} -> pikafish.exe`);

      if (nnueFiles.length > 0) {
        fs.copyFileSync(nnueFiles[0], path.join(PIKAFISH_DIR, 'pikafish.nnue'));
        logInfo(`已部署权重文件: ${path.basename(nnueFiles[0])} -> pikafish.nnue`);
      } else if (!hasNnue) {
        logWarning('压缩包中未包含 .nnue 权重，请检查官方发布说明');
      }
    } finally {
      try { if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive); } catch (_) {}
      cleanDirSafe(tmpExtract);
    }

    logSuccess(`Pikafish 已部署完成 (${latestVersion})`);
    return { updated: true, installed: needRepairOrInstall, version: latestVersion };
  } catch (e) {
    logError(`Pikafish 处理失败: ${e.message}`);
    return { updated: false, error: e.message };
  }
}

// ========== Rapfi 安装与更新 ==========

async function fetchRapfiRelease() {
  try {
    const raw = await httpGet('https://api.github.com/repos/dotb1ue/rapfi/releases/latest');
    return JSON.parse(raw);
  } catch (_) {
    const rawList = await httpGet('https://api.github.com/repos/dotb1ue/rapfi/releases?per_page=3');
    const list = JSON.parse(rawList);
    if (Array.isArray(list) && list.length > 0) return list[0];
    throw new Error('未获取到 Rapfi Release 列表');
  }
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
    try {
      await downloadFile(chosen.browser_download_url, tmpArchive, needRepairOrInstall ? '安装 Rapfi' : '更新 Rapfi');
      extractArchive(tmpArchive, tmpExtract);

      const files = walkFiles(tmpExtract);
      let exeCopied = 0;
      let weightCopied = 0;
      for (const file of files) {
        if (isNonWindowsPath(file)) continue;
        const base = path.basename(file);
        const low = base.toLowerCase();
        if (low.endsWith('.exe') && low.includes('windows') && low.includes('rapfi')) {
          fs.copyFileSync(file, path.join(RAPFI_DIR, base));
          exeCopied++;
        } else if (low.endsWith('.bin.lz4') || low.endsWith('.bin')) {
          fs.copyFileSync(file, path.join(RAPFI_DIR, base));
          weightCopied++;
        } else if (low === 'config.toml' && !fs.existsSync(path.join(RAPFI_DIR, 'config.toml'))) {
          fs.copyFileSync(file, path.join(RAPFI_DIR, 'config.toml'));
        }
      }
      // 兜底：若 exe 文件名不含 windows 字样，复制所有 Windows pbrain exe
      if (exeCopied === 0) {
        for (const file of files) {
          if (isNonWindowsPath(file)) continue;
          const base = path.basename(file);
          if (base.toLowerCase().endsWith('.exe')) {
            fs.copyFileSync(file, path.join(RAPFI_DIR, base));
            exeCopied++;
          }
        }
      }
      if (exeCopied === 0) {
        throw new Error('压缩包中未找到 Rapfi Windows 可执行文件');
      }
      logInfo(`已平铺部署 Rapfi 可执行文件 ${exeCopied} 个、权重文件 ${weightCopied} 个`);
    } finally {
      try { if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive); } catch (_) {}
      cleanDirSafe(tmpExtract);
    }

    logSuccess(`Rapfi 已部署完成 (${latestVersion})`);
    return { updated: true, installed: needRepairOrInstall, version: latestVersion };
  } catch (e) {
    logError(`Rapfi 处理失败: ${e.message}`);
    return { updated: false, error: e.message };
  }
}

// ========== 主程序 ==========

async function main() {
  console.log('\n════════════════════════════════════════════');
  console.log('       🏁 智能引擎安装、更新与调优脚本');
  console.log('════════════════════════════════════════════\n');

  writeLog('========================================');
  writeLog('       智能引擎安装/更新开始');
  writeLog('========================================');

  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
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

  if (doKatago) {
    if (!forceModels && !strongModel || args.includes('--katago') || !hasEngineFilter) {
      results.katago = await checkKatagoUpdate(gpuInfo, { checkOnly, force, forceCuda, forceCpu, forceOpencl });
    }
    results.katagoModels = await ensureKatagoModels({ checkOnly, forceModels, strongModel, force });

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
  }

  if (doRapfi) {
    results.rapfi = await checkRapfiUpdate({ checkOnly, force });
  }

  const afterStatus = inspectEngineReadiness();

  console.log('\n════════════════════════════════════════════');
  console.log('            📊 引擎状态与更新汇总');
  console.log('════════════════════════════════════════════');
  console.log(`KataGo   (围棋)  : ${afterStatus.katago.ready ? '✅ 就绪' : '❌ 未就绪'}${results.katago?.updated ? ` (已部署 ${results.katago.version})` : ''}`);
  console.log(`Pikafish (象棋)  : ${afterStatus.pikafish.ready ? '✅ 就绪' : '❌ 未就绪'}${results.pikafish?.updated ? ` (已部署 ${results.pikafish.version})` : ''}`);
  console.log(`Rapfi    (五子棋): ${afterStatus.rapfi.ready ? '✅ 就绪' : '❌ 未就绪'}${results.rapfi?.updated ? ` (已部署 ${results.rapfi.version})` : ''}`);
  console.log('\n日志文件: ' + UPDATE_LOG);
  console.log('下次启动使用: start.bat');
  console.log('════════════════════════════════════════════\n');
}

main().catch((err) => {
  logError(`脚本执行异常: ${err && err.message ? err.message : err}`);
  process.exitCode = 1;
});
