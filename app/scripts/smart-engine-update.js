/**
 * 智能引擎更新与调优脚本
 * 自动检测并更新 KataGo、Pikafish、Rapfi 引擎
 * 根据显卡类型智能选择合适的版本，自动进行 KataGo 调优
 * 
 * 使用方法:
 *   node app/scripts/smart-engine-update.js          # 检查并更新所有引擎
 *   node app/scripts/smart-engine-update.js --katago   # 只更新 KataGo
 *   node app/scripts/smart-engine-update.js --pikafish # 只更新 Pikafish
 *   node app/scripts/smart-engine-update.js --rapfi   # 只更新 Rapfi
 *   node app/scripts/smart-engine-update.js --check    # 只检查，不下载
 *   node app/scripts/smart-engine-update.js --tune     # 只进行调优（不更新引擎）
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');
const os = require('os');

// 引擎目录
const ENGINES_DIR = path.join(__dirname, '..', 'engines');
const KATAGO_DIR = path.join(ENGINES_DIR, 'katago');
const PIKAFISH_DIR = path.join(ENGINES_DIR, 'pikafish');
const RAPFI_DIR = path.join(ENGINES_DIR, 'rapfi');

// 日志文件路径
const LOGS_DIR = path.join(__dirname, '..', '..', 'logs');
const KATAGO_LOGS_DIR = path.join(LOGS_DIR, 'katago');
const UPDATE_LOG = path.join(LOGS_DIR, 'engine-update.log');

// 确保日志目录存在
if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
if (!fs.existsSync(KATAGO_LOGS_DIR)) fs.mkdirSync(KATAGO_LOGS_DIR, { recursive: true });

// 日志写入函数
function writeLog(message) {
    const timestamp = new Date().toISOString();
    const logLine = `[${timestamp}] ${message}\n`;
    fs.appendFileSync(UPDATE_LOG, logLine);
    console.log(message);
}

function logInfo(message) {
    writeLog(`[INFO] ${message}`);
}

function logSuccess(message) {
    writeLog(`[SUCCESS] ${message}`);
}

function logWarning(message) {
    writeLog(`[WARNING] ${message}`);
}

function logError(message) {
    writeLog(`[ERROR] ${message}`);
}

// 是否使用 aria2
const USE_ARIA2 = process.argv.includes('--use-aria2') || checkAria2Available();

function checkAria2Available() {
    try {
        execSync('aria2c --version', { stdio: 'ignore' });
        return true;
    } catch (e) {
        return false;
    }
}

// 查找可执行文件
function findEngineExe(dir, candidates) {
    if (!fs.existsSync(dir)) return null;
    
    // 递归搜索函数
    function searchRecursive(currentDir, depth = 0) {
        if (depth > 2) return null; // 最多搜索 2 层
        
        const files = fs.readdirSync(currentDir);
        
        // 优先在当前目录查找
        for (const candidate of candidates) {
            const found = files.find(f => f.toLowerCase() === candidate.toLowerCase());
            if (found) {
                const fullPath = path.join(currentDir, found);
                // 确保是 Windows 可执行文件
                if (fullPath.endsWith('.exe')) {
                    return fullPath;
                }
            }
        }
        
        // 在子目录中查找（但跳过 Linux/Android/MacOS 目录）
        for (const file of files) {
            const fullPath = path.join(currentDir, file);
            try {
                const stat = fs.statSync(fullPath);
                if (stat.isDirectory()) {
                    const lowerName = file.toLowerCase();
                    // 跳过非 Windows 平台目录
                    if (lowerName.includes('linux') || lowerName.includes('android') || 
                        lowerName.includes('macos') || lowerName.includes('darwin')) {
                        continue;
                    }
                    const result = searchRecursive(fullPath, depth + 1);
                    if (result) return result;
                }
            } catch (e) {}
        }
        
        return null;
    }
    
    return searchRecursive(dir);
}

// 下载函数
function downloadWithAria2(url, destPath) {
    return new Promise((resolve, reject) => {
        logInfo(`使用 aria2 多线程下载: ${path.basename(destPath)}`);
        const args = [
            '-x', '16', '-s', '16', '-k', '1M',
            '--max-tries=5', '--retry-wait=3',
            '--continue=true', '--allow-overwrite=true',
            '--out=' + path.basename(destPath),
            '--dir=' + path.dirname(destPath),
            url
        ];
        const aria2 = spawn('aria2c', args, { stdio: 'inherit' });
        aria2.on('close', (code) => {
            if (code === 0) {
                logSuccess('下载完成！');
                resolve();
            } else {
                reject(new Error(`aria2 退出码: ${code}`));
            }
        });
        aria2.on('error', reject);
    });
}

function httpGet(url) {
    return new Promise((resolve, reject) => {
        const lib = url.startsWith('https') ? https : http;
        const req = lib.get(url, { headers: { 'User-Agent': 'Node.js Update Script' } }, (res) => {
            if (res.statusCode === 302 || res.statusCode === 301) {
                httpGet(res.headers.location).then(resolve).catch(reject);
                return;
            }
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => resolve(data));
        });
        req.on('error', reject);
        req.setTimeout(30000, () => { req.destroy(); reject(new Error('请求超时')); });
    });
}

function downloadFile(url, destPath, label = '下载', retryCount = 0) {
    if (USE_ARIA2 && retryCount === 0) {
        return downloadWithAria2(url, destPath).catch(err => {
            logWarning(`aria2 下载失败，切换到内置下载器...`);
            return downloadFileBuiltin(url, destPath, label, retryCount);
        });
    }
    return downloadFileBuiltin(url, destPath, label, retryCount);
}

function downloadFileBuiltin(url, destPath, label = '下载', retryCount = 0) {
    return new Promise((resolve, reject) => {
        let finalUrl = url;
        const mirrors = [
            url.replace('https://github.com', 'https://ghp.ci/https://github.com'),
            url.replace('https://github.com', 'https://gh-proxy.com/https://github.com'),
            url.replace('https://github.com', 'https://ghproxy.cc/https://github.com'),
            url.replace('https://github.com', 'https://gh.ddlc.top/https://github.com'),
            url.replace('https://github.com', 'https://github.moeyy.xyz/https://github.com'),
            url.replace('https://github.com', 'https://slink.ltd/https://github.com'),
            url,
        ];
        if (url.includes('github.com') && retryCount < mirrors.length) {
            finalUrl = mirrors[retryCount];
            const mirrorNames = ['ghp.ci', 'gh-proxy.com', 'ghproxy.cc', 'gh.ddlc.top', 'github.moeyy.xyz', 'slink.ltd', 'GitHub 原始'];
            if (retryCount > 0 || url.includes('github.com')) {
                logInfo(`使用镜像: ${mirrorNames[retryCount]}`);
            }
        }
        
        const lib = finalUrl.startsWith('https') ? https : http;
        const file = fs.createWriteStream(destPath);
        let downloaded = 0;
        let lastPrintTime = Date.now();
        let lastDownloaded = 0;
        
        logInfo(`${label}: ${path.basename(destPath)}`);
        
        const request = lib.get(finalUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept-Encoding': 'gzip, deflate, br',
                'Connection': 'keep-alive'
            },
            timeout: 30000
        }, (res) => {
            if (res.statusCode === 302 || res.statusCode === 301) {
                file.close();
                fs.unlinkSync(destPath);
                downloadFileBuiltin(res.headers.location, destPath, label, retryCount).then(resolve).catch(reject);
                return;
            }
            
            if (res.statusCode !== 200) {
                file.close();
                if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
                if (url.includes('github.com') && retryCount < mirrors.length - 1) {
                    logWarning(`HTTP ${res.statusCode}，尝试备用源...`);
                    downloadFileBuiltin(url, destPath, label, retryCount + 1).then(resolve).catch(reject);
                } else {
                    reject(new Error(`HTTP ${res.statusCode}: ${res.statusMessage}`));
                }
                return;
            }
            
            const total = parseInt(res.headers['content-length']) || 0;
            const totalMB = (total / 1024 / 1024).toFixed(2);
            res.setEncoding(null);
            
            res.on('data', chunk => {
                downloaded += chunk.length;
                file.write(chunk);
                
                const now = Date.now();
                if (now - lastPrintTime > 1000) {
                    const downloadedMB = (downloaded / 1024 / 1024).toFixed(2);
                    const speed = ((downloaded - lastDownloaded) / 1024 / (now - lastPrintTime)).toFixed(2);
                    
                    if (total > 0) {
                        const pct = Math.round(downloaded / total * 100);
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
                file.end();
                const downloadedMB = (downloaded / 1024 / 1024).toFixed(2);
                console.log(`\r  ✅ 下载完成！(${downloadedMB}MB)                              `);
                resolve();
            });
        });
        
        request.on('socket', (socket) => {
            socket.setKeepAlive(true);
            socket.setTimeout(30000);
        });
        
        request.on('error', (err) => {
            file.close();
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            if (url.includes('github.com') && retryCount < mirrors.length - 1) {
                console.log(`\r  连接失败 (${err.message})，尝试备用源...                    `);
                downloadFileBuiltin(url, destPath, label, retryCount + 1).then(resolve).catch(reject);
            } else {
                reject(err);
            }
        });
        
        request.on('timeout', () => {
            request.destroy();
            file.close();
            if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
            if (url.includes('github.com') && retryCount < mirrors.length - 1) {
                console.log(`\r  下载超时，尝试备用源...                              `);
                downloadFileBuiltin(url, destPath, label, retryCount + 1).then(resolve).catch(reject);
            } else {
                reject(new Error('下载超时'));
            }
        });
    });
}

function extractZip(zipPath, destDir) {
    return new Promise((resolve, reject) => {
        logInfo('正在解压...');
        const isSevenZ = zipPath.endsWith('.7z');
        
        if (process.platform === 'win32') {
            let extracted = false;
            
            // 尝试 1: 7-Zip
            if (!extracted) {
                try {
                    execSync(`7z x "${zipPath}" -o"${destDir}" -y`, { stdio: 'pipe' });
                    extracted = true;
                } catch (e) {}
            }
            
            // 尝试 2: BandiZip (支持 .zip 和 .7z)
            if (!extracted) {
                const bandiPaths = [
                    'C:\\Program Files\\Bandizip\\bz.exe',
                    'C:\\Program Files (x86)\\Bandizip\\bz.exe',
                    path.join(process.env.LOCALAPPDATA || '', 'Bandizip', 'bz.exe'),
                    path.join(process.env.PROGRAMFILES || '', 'Bandizip', 'bz.exe'),
                ];
                for (const bzPath of bandiPaths) {
                    if (fs.existsSync(bzPath)) {
                        try {
                            execSync(`"${bzPath}" x -y "${zipPath}" "${destDir}"`, { stdio: 'pipe' });
                            extracted = true;
                            logInfo('使用 BandiZip 解压');
                            break;
                        } catch (e) {}
                    }
                }
            }
            
            // 尝试 3: PowerShell (只支持 .zip)
            if (!extracted && !isSevenZ) {
                try {
                    execSync(`powershell -Command "Expand-Archive -Path '${zipPath}' -DestinationPath '${destDir}' -Force"`, { stdio: 'pipe' });
                    extracted = true;
                    logInfo('使用 PowerShell 解压');
                } catch (e) {}
            }
            
            // 尝试 4: 如果是 .7z，尝试重命名为 .zip 再用 PowerShell
            if (!extracted && isSevenZ) {
                try {
                    const tempZip = zipPath.replace('.7z', '.zip');
                    fs.renameSync(zipPath, tempZip);
                    execSync(`powershell -Command "Expand-Archive -Path '${tempZip}' -DestinationPath '${destDir}' -Force"`, { stdio: 'pipe' });
                    extracted = true;
                    logInfo('使用 PowerShell 解压 (兼容模式)');
                    if (fs.existsSync(tempZip)) fs.unlinkSync(tempZip);
                } catch (e) {
                    try {
                        if (fs.existsSync(zipPath.replace('.7z', '.zip'))) {
                            fs.renameSync(zipPath.replace('.7z', '.zip'), zipPath);
                        }
                    } catch (e2) {}
                }
            }
            
            if (!extracted) {
                reject(new Error('解压失败。请安装 7-Zip 或确保 BandiZip 已安装'));
                return;
            }
        } else {
            try {
                execSync(`unzip -o "${zipPath}" -d "${destDir}"`, { stdio: 'pipe' });
            } catch (e) {
                reject(new Error('请安装 unzip 来解压文件'));
                return;
            }
        }
        
        // 清理临时文件
        try {
            if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
            if (fs.existsSync(zipPath.replace('.7z', '.zip'))) fs.unlinkSync(zipPath.replace('.7z', '.zip'));
        } catch (e) {}
        
        resolve();
    });
}

// ========== 显卡检测 ==========

function detectGPU() {
    logInfo('检测显卡类型...');
    
    if (process.platform !== 'win32') {
        return { type: 'unknown', name: 'Unknown', arch: 'unknown' };
    }
    
    let gpuInfo = '';
    
    // 方法1：PowerShell
    try {
        const psPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe');
        if (fs.existsSync(psPath)) {
            const output = execSync(
                `"${psPath}" -NoProfile -Command "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"`,
                { encoding: 'utf8', timeout: 10000, windowsHide: true }
            );
            gpuInfo = output.toLowerCase().trim();
            if (gpuInfo && !gpuInfo.includes('exception') && !gpuInfo.includes('error') && gpuInfo.length > 0) {
                logInfo(`检测到的显卡: ${output.trim()}`);
                return classifyGPU(output.trim());
            }
        }
    } catch (e) {}
    
    // 方法2：systeminfo
    try {
        const output = execSync('systeminfo', { encoding: 'utf8', timeout: 15000 });
        const lines = output.split('\n');
        for (const line of lines) {
            const lower = line.toLowerCase();
            if (lower.includes('adapter') || lower.includes('显示') || lower.includes('video') || lower.includes('graphics')) {
                gpuInfo = lower;
                logInfo(`检测到的显卡信息: ${line.trim()}`);
                return classifyGPU(line.trim());
            }
        }
    } catch (e) {}
    
    logWarning('显卡检测失败，使用兼容性版本');
    return { type: 'unknown', name: 'Unknown', arch: 'unknown' };
}

function classifyGPU(gpuInfo) {
    const lower = gpuInfo.toLowerCase();
    let type = 'unknown';
    let arch = 'unknown';
    
    if (lower.includes('nvidia') || lower.includes('geforce') || lower.includes('rtx') || lower.includes('gtx') || lower.includes('quadro')) {
        type = 'nvidia';
        if (lower.includes('rtx 30')) arch = 'nvidia_ampere';
        else if (lower.includes('rtx 20')) arch = 'nvidia_turing';
        else if (lower.includes('rtx 40')) arch = 'nvidia_ada';
        else if (lower.includes('gtx 16')) arch = 'nvidia_turing';
    } else if (lower.includes('amd') || lower.includes('radeon')) {
        type = 'amd';
        if (lower.includes('rx 7900')) arch = 'gfx1100'; // RDNA3
        else if (lower.includes('rx 7800') || lower.includes('rx 7700')) arch = 'gfx1101'; // RDNA3
        else if (lower.includes('rx 6800') || lower.includes('rx 6700')) arch = 'gfx1030'; // RDNA2
        else if (lower.includes('vega')) arch = 'gfx900'; // Vega
        else if (lower.includes('rx 5700') || lower.includes('rx 5600')) arch = 'gfx1010'; // RDNA
    } else if (lower.includes('intel') || lower.includes('uhd') || lower.includes('iris') || lower.includes('hd graphics') || lower.includes('arc ')) {
        type = 'intel';
        if (lower.includes('arc')) arch = 'intel_arc';
    }
    
    return { type, name: gpuInfo.trim(), arch };
}

// ========== KataGo 调优检测 ==========

function checkKatagoTuning(gpuArch) {
    logInfo('检查 KataGo 调优状态...');
    
    const tuningDir = path.join(KATAGO_DIR, 'KataGoData', 'opencltuning');
    
    if (!fs.existsSync(tuningDir)) {
        logWarning(`调优目录不存在: ${tuningDir}`);
        return { needsTuning: true, reason: 'no_tuning_dir' };
    }
    
    const tuningFiles = fs.readdirSync(tuningDir).filter(f => f.endsWith('.txt'));
    
    if (tuningFiles.length === 0) {
        logWarning('未找到任何调优文件');
        return { needsTuning: true, reason: 'no_tuning_files' };
    }
    
    logInfo(`找到 ${tuningFiles.length} 个调优文件:`);
    tuningFiles.forEach(f => logInfo(`  - ${f}`));
    
    // 检查是否有针对当前 GPU 架构的调优文件
    if (gpuArch !== 'unknown') {
        const matchingFiles = tuningFiles.filter(f => f.includes(gpuArch));
        
        if (matchingFiles.length > 0) {
            logSuccess(`发现 ${matchingFiles.length} 个针对 ${gpuArch} 的调优文件`);
            matchingFiles.forEach(f => logInfo(`  ✓ ${f}`));
            return { needsTuning: false, reason: 'already_tuned', files: matchingFiles };
        } else {
            logWarning(`没有找到针对 ${gpuArch} 的调优文件`);
            return { needsTuning: true, reason: 'arch_mismatch', available: tuningFiles };
        }
    }
    
    // 如果无法检测 GPU 架构，检查是否有 OpenCL 调优文件
    const openclFiles = tuningFiles.filter(f => f.includes('opencl') || f.includes('tune'));
    if (openclFiles.length > 0) {
        logSuccess(`发现 ${openclFiles.length} 个 OpenCL 调优文件`);
        return { needsTuning: false, reason: 'has_opencl_tuning', files: openclFiles };
    }
    
    return { needsTuning: true, reason: 'no_matching_tuning' };
}

// 运行 KataGo 调优
async function runKatagoTuning(gpuInfo) {
    logInfo('开始 KataGo 调优...');
    
    const katagoExe = findEngineExe(KATAGO_DIR, ['katago.exe', 'katago']);
    if (!katagoExe) {
        logError('未找到 katago.exe');
        return { success: false, error: 'no_katago_exe' };
    }
    
    // 查找模型文件
    const models = fs.readdirSync(KATAGO_DIR)
        .filter(f => f.endsWith('.bin') || f.endsWith('.bin.gz'))
        .filter(f => !f.includes('tune') && !f.includes('KataGoData'));
    
    if (models.length === 0) {
        logError('未找到任何模型文件');
        return { success: false, error: 'no_models' };
    }
    
    logInfo(`找到 ${models.length} 个模型文件`);
    models.forEach(m => logInfo(`  - ${m}`));
    
    // 更新配置文件中的日志路径
    const defaultCfg = path.join(KATAGO_DIR, 'default_gtp.cfg');
    const tuneCfg = path.join(KATAGO_DIR, 'tune_device1.cfg');
    
    // 创建调优专用配置
    const tuneConfig = `
# KataGo 调优配置
logDir = ${KATAGO_LOGS_DIR.replace(/\\/g, '/')}
logAllGTPCommunication = true
logSearchInfo = true
${gpuInfo.arch === 'gfx1100' || gpuInfo.arch === 'gfx1101' ? 'openclDeviceToUse = 1' : ''}
numSearchThreads = 6
maxVisits = 500
`.trim();
    
    fs.writeFileSync(tuneCfg, tuneConfig);
    logInfo('已创建调优配置文件');
    
    let tunedCount = 0;
    const results = [];
    
    for (let i = 0; i < models.length; i++) {
        const model = models[i];
        logInfo(`\n调优模型 ${i + 1}/${models.length}: ${model}`);
        logInfo(`目标 GPU: ${gpuInfo.name} (${gpuInfo.arch})`);
        
        try {
            await new Promise((resolve, reject) => {
                const katago = spawn(katagoExe, ['benchmark', '-model', model, '-config', tuneCfg], {
                    stdio: 'inherit',
                    windowsHide: true
                });
                
                katago.on('close', (code) => {
                    if (code === 0) {
                        tunedCount++;
                        results.push({ model, success: true });
                        logSuccess(`模型 ${model} 调优完成`);
                        resolve();
                    } else {
                        results.push({ model, success: false, code });
                        logError(`模型 ${model} 调优失败 (退出码: ${code})`);
                        resolve(); // 继续下一个模型
                    }
                });
                
                katago.on('error', (err) => {
                    results.push({ model, success: false, error: err.message });
                    logError(`模型 ${model} 调优出错: ${err.message}`);
                    resolve();
                });
                
                // 设置超时 20 分钟
                setTimeout(() => {
                    katago.kill();
                    logWarning(`模型 ${model} 调优超时`);
                    resolve();
                }, 20 * 60 * 1000);
            });
        } catch (e) {
            logError(`调优出错: ${e.message}`);
        }
        
        // 等待 2 秒
        await new Promise(r => setTimeout(r, 2000));
    }
    
    // 清理临时配置
    if (fs.existsSync(tuneCfg)) fs.unlinkSync(tuneCfg);
    
    // 显示调优结果
    logInfo('\n========================================');
    logInfo('         KataGo 调优结果');
    logInfo('========================================');
    logInfo(`总计: ${models.length} 个模型`);
    logInfo(`成功: ${tunedCount} 个`);
    logInfo(`失败: ${models.length - tunedCount} 个`);
    
    if (tunedCount > 0) {
        logSuccess('\n调优成功！下次 KataGo 启动将自动加载优化参数');
    }
    
    // 显示生成的调优文件
    const tuningDir = path.join(KATAGO_DIR, 'KataGoData', 'opencltuning');
    if (fs.existsSync(tuningDir)) {
        const newFiles = fs.readdirSync(tuningDir).filter(f => f.endsWith('.txt'));
        if (newFiles.length > 0) {
            logInfo('\n生成的调优文件:');
            newFiles.forEach(f => {
                if (f.includes(gpuInfo.arch)) {
                    logSuccess(`  ✓ ${f}`);
                } else {
                    logInfo(`  - ${f}`);
                }
            });
        }
    }
    
    return { success: tunedCount > 0, tunedCount, totalModels: models.length, results };
}

// ========== KataGo 更新 ==========

async function checkKatagoUpdate(gpuInfo) {
    logInfo('\n========================================');
    logInfo('检查 KataGo 引擎更新...');
    logInfo('========================================');
    
    try {
        const apiUrl = 'https://api.github.com/repos/lightvector/KataGo/releases/latest';
        const data = await httpGet(apiUrl);
        const release = JSON.parse(data);
        
        const latestVersion = release.tag_name;
        logInfo(`最新版本: ${latestVersion}`);
        
        // 获取当前版本
        const katagoExe = findEngineExe(KATAGO_DIR, ['katago.exe', 'katago']);
        let currentVersion = null;
        
        if (katagoExe && fs.existsSync(katagoExe)) {
            logInfo(`找到引擎: ${path.basename(katagoExe)}`);
            try {
                const versionOutput = execSync(`"${katagoExe}" version`, { encoding: 'utf8', timeout: 5000 });
                const match = versionOutput.match(/(\d+\.\d+\.\d+)/);
                if (match) currentVersion = match[1];
            } catch (e) {
                const versionMatch = path.basename(katagoExe).match(/v?(\d+\.\d+\.\d+)/);
                if (versionMatch) currentVersion = versionMatch[1];
            }
        } else {
            logWarning('未找到 KataGo 引擎');
        }
        
        logInfo(`当前版本: ${currentVersion || '未知'}`);
        
        // 比较版本
        if (currentVersion && currentVersion === latestVersion) {
            logSuccess('KataGo 已是最新版本');
            return { updated: false, reason: 'already_latest' };
        }
        
        // 显卡兼容性检查
        logInfo(`当前显卡: ${gpuInfo.name} (${gpuInfo.type})`);
        
        // 查找合适的下载链接
        let assetName = null;
        let downloadUrl = null;
        const candidates = [];
        
        for (const asset of release.assets || []) {
            const name = asset.name.toLowerCase();
            if (!name.includes('windows') || !name.includes('x64') || !name.endsWith('.zip')) continue;
            
            candidates.push({
                name: asset.name,
                url: asset.browser_download_url,
                isCuda: name.includes('cuda'),
                isOpenCL: name.includes('opencl') || name.includes('open-cl') || name.includes('amd') || name.includes('opencl-amd')
            });
        }
        
        if (candidates.length === 0) {
            logWarning('未找到适合 Windows x64 的下载链接');
            return { updated: false, reason: 'no_windows_assets' };
        }
        
        logInfo(`找到 ${candidates.length} 个可用版本:`);
        candidates.forEach(c => {
            const types = [];
            if (c.isCuda) types.push('CUDA');
            if (c.isOpenCL) types.push('OpenCL');
            logInfo(`  - ${c.name} (${types.join(', ')})`);
        });
        
        // 根据显卡选择最佳版本
        if (gpuInfo.type === 'nvidia') {
            const cuda = candidates.find(c => c.isCuda);
            if (cuda) {
                assetName = cuda.name;
                downloadUrl = cuda.url;
                logInfo('选择 CUDA 版本（NVIDIA 显卡最佳性能）');
            }
        } else if (gpuInfo.type === 'amd') {
            const opencl = candidates.find(c => c.isOpenCL);
            if (opencl) {
                assetName = opencl.name;
                downloadUrl = opencl.url;
                logInfo(`选择 OpenCL 版本（${gpuInfo.name} 最佳）`);
            } else {
                logWarning(`⚠️ 最新版本 ${latestVersion} 没有适合 AMD 显卡的 OpenCL 版本！`);
                logWarning(`📌 保持当前版本 ${currentVersion || '未知'}（推荐）`);
                logWarning('💡 提示: CUDA 版本仅支持 NVIDIA 显卡');
                
                // 查找是否有其他版本支持 AMD
                const openclCandidates = candidates.filter(c => c.isOpenCL);
                if (openclCandidates.length > 0) {
                    logInfo('\n可用的 OpenCL 版本:');
                    openclCandidates.forEach(c => logInfo(`  - ${c.name}`));
                }
                
                return { updated: false, reason: 'no_amd_support', currentVersion, latestVersion };
            }
        } else if (gpuInfo.type === 'intel') {
            const opencl = candidates.find(c => c.isOpenCL);
            if (opencl) {
                assetName = opencl.name;
                downloadUrl = opencl.url;
                logInfo(`选择 OpenCL 版本（Intel 显卡）`);
            }
        }
        
        // 备选：优先 OpenCL（兼容性最好）
        if (!downloadUrl) {
            const opencl = candidates.find(c => c.isOpenCL);
            if (opencl) {
                assetName = opencl.name;
                downloadUrl = opencl.url;
                logInfo('选择 OpenCL 版本（通用兼容性最佳）');
            }
        }
        
        if (!downloadUrl) {
            const cuda = candidates.find(c => c.isCuda);
            if (cuda) {
                assetName = cuda.name;
                downloadUrl = cuda.url;
                logInfo('选择 CUDA 版本（需要 NVIDIA 显卡）');
            }
        }
        
        if (!downloadUrl) {
            logWarning('未找到适合您系统的下载链接');
            return { updated: false, reason: 'no_compatible_version' };
        }
        
        logInfo(`下载: ${assetName}`);
        
        // 下载
        const tempZip = path.join(KATAGO_DIR, `katago-update-${Date.now()}.zip`);
        await downloadFile(downloadUrl, tempZip, '下载引擎');
        
        // 解压
        await extractZip(tempZip, KATAGO_DIR);
        
        logSuccess(`KataGo 已更新到 ${latestVersion}`);
        
        return { updated: true, version: latestVersion, gpuType: gpuInfo.type };
        
    } catch (e) {
        logError(`检查失败: ${e.message}`);
        return { updated: false, error: e.message };
    }
}

// ========== Pikafish 更新 ==========

async function checkPikafishUpdate() {
    logInfo('\n========================================');
    logInfo('检查 Pikafish 引擎更新...');
    logInfo('========================================');
    
    try {
        const apiUrl = 'https://api.github.com/repos/official-pikafish/Pikafish/releases/latest';
        const data = await httpGet(apiUrl);
        const release = JSON.parse(data);
        
        const latestVersion = release.tag_name;
        logInfo(`最新版本: ${latestVersion}`);
        
        // 获取当前版本
        let currentVersion = null;
        const pikafishExe = findEngineExe(PIKAFISH_DIR, ['Pikafish.exe', 'pikafish.exe']);
        
        if (pikafishExe && fs.existsSync(pikafishExe)) {
            logInfo(`找到引擎: ${path.basename(pikafishExe)}`);
            try {
                const versionOutput = execSync(`"${pikafishExe}" bench 1 1 1 default depth`, { encoding: 'utf8', timeout: 10000, windowsHide: true });
                let match = versionOutput.match(/Pikafish[^\d]*(\d{4}[-_]?\d{2}[-_]?\d{2})/i);
                if (match) currentVersion = match[1].replace(/[-_]/g, '');
            } catch (e) {
                const baseName = path.basename(pikafishExe, '.exe');
                let versionMatch = baseName.match(/(\d{8}|\d{4}[-_]\d{2}[-_]\d{2})/);
                if (versionMatch) currentVersion = versionMatch[1].replace(/[-_]/g, '');
            }
        } else {
            logWarning('未找到 Pikafish 引擎');
        }
        
        logInfo(`当前版本: ${currentVersion || '未知'}`);
        
        // 比较版本
        const normalizeVersion = (v) => v ? v.replace(/[^\d]/g, '') : null;
        const currentNormalized = normalizeVersion(currentVersion);
        const latestNormalized = normalizeVersion(latestVersion);
        
        if (currentNormalized && latestNormalized) {
            // 比较数字大小（YYYYMMDD 格式）
            if (parseInt(currentNormalized) >= parseInt(latestNormalized)) {
                logSuccess(`Pikafish 已是最新版本 (当前: ${currentVersion}, 最新: ${latestVersion})`);
                return { updated: false };
            }
        }
        
        // 查找下载链接
        let assetName = null;
        let downloadUrl = null;
        
        for (const asset of release.assets || []) {
            const name = asset.name.toLowerCase();
            if (name.endsWith('.zip') || name.endsWith('.7z')) {
                if (name.includes('windows') || name.includes('win')) {
                    assetName = asset.name;
                    downloadUrl = asset.browser_download_url;
                    break;
                }
            }
        }
        
        if (!downloadUrl) {
            for (const asset of release.assets || []) {
                if (asset.name.endsWith('.zip') || asset.name.endsWith('.7z')) {
                    assetName = asset.name;
                    downloadUrl = asset.browser_download_url;
                    break;
                }
            }
        }
        
        if (!downloadUrl) {
            logWarning('未找到下载链接');
            return { updated: false };
        }
        
        logInfo(`下载: ${assetName}`);
        
        const tempZip = path.join(PIKAFISH_DIR, `pikafish-update-${Date.now()}.zip`);
        await downloadFile(downloadUrl, tempZip, '下载引擎');
        await extractZip(tempZip, PIKAFISH_DIR);
        
        logSuccess(`Pikafish 已更新到 ${latestVersion}`);
        return { updated: true, version: latestVersion };
        
    } catch (e) {
        logError(`检查失败: ${e.message}`);
        return { updated: false, error: e.message };
    }
}

// ========== Rapfi 更新 ==========

async function checkRapfiUpdate() {
    logInfo('\n========================================');
    logInfo('检查 Rapfi 引擎更新...');
    logInfo('========================================');
    
    try {
        const apiUrl = 'https://api.github.com/repos/dhbloo/rapfi/releases/latest';
        const data = await httpGet(apiUrl);
        const release = JSON.parse(data);
        
        const latestVersion = release.tag_name;
        logInfo(`最新版本: ${latestVersion}`);
        
        // 获取当前版本
        let currentVersion = null;
        let currentEngine = null;
        if (fs.existsSync(RAPFI_DIR)) {
            const rapfiFiles = fs.readdirSync(RAPFI_DIR).filter(f => f.endsWith('.exe') || f.includes('pbrain'));
            if (rapfiFiles.length > 0) {
                // 优先查找 Windows 版本 (.exe)
                const windowsFiles = rapfiFiles.filter(f => f.endsWith('.exe'));
                const filesToCheck = windowsFiles.length > 0 ? windowsFiles : rapfiFiles;
                
                // 优先查找文件名中的版本号
                for (const f of filesToCheck) {
                    const versionMatch = f.match(/(\d{6})/);
                    if (versionMatch) {
                        currentVersion = versionMatch[1];
                        currentEngine = f;
                        logInfo(`找到引擎: ${f}`);
                        break;
                    }
                }
                // 如果文件名没有版本号，尝试从文件修改时间推断
                if (!currentVersion && filesToCheck.length > 0) {
                    currentEngine = filesToCheck[0];
                    const filePath = path.join(RAPFI_DIR, currentEngine);
                    const stats = fs.statSync(filePath);
                    const fileDate = stats.mtime;
                    // 转换为 YYMMDD 格式
                    const yy = String(fileDate.getFullYear()).slice(-2);
                    const mm = String(fileDate.getMonth() + 1).padStart(2, '0');
                    const dd = String(fileDate.getDate()).padStart(2, '0');
                    currentVersion = yy + mm + dd;
                    logInfo(`找到引擎: ${currentEngine} (文件日期: 20${yy}-${mm}-${dd})`);
                }
            }
        }
        
        logInfo(`当前版本: ${currentVersion || '未知'}`);
        
        // 比较版本
        const normalizeVersion = (v) => v ? v.replace(/[^\d]/g, '') : null;
        const currentNormalized = normalizeVersion(currentVersion);
        const latestNormalized = normalizeVersion(latestVersion);
        
        if (currentNormalized && latestNormalized) {
            // 比较数字大小（YYMMDD 格式）
            if (parseInt(currentNormalized) >= parseInt(latestNormalized)) {
                logSuccess(`Rapfi 已是最新版本 (当前: ${currentVersion}, 最新: ${latestVersion})`);
                return { updated: false };
            }
        }
        
        // 查找下载链接
        let assetName = null;
        let downloadUrl = null;
        
        for (const asset of release.assets || []) {
            const name = asset.name.toLowerCase();
            if (name.includes('rapfi-engine') && (name.endsWith('.7z') || name.endsWith('.zip'))) {
                assetName = asset.name;
                downloadUrl = asset.browser_download_url;
                break;
            }
        }
        
        if (!downloadUrl) {
            logWarning('未找到下载链接');
            return { updated: false };
        }
        
        logInfo(`下载: ${assetName}`);
        
        const tempFile = path.join(RAPFI_DIR, `rapfi-update-${Date.now()}.7z`);
        await downloadFile(downloadUrl, tempFile, '下载引擎');
        
        // 解压 7z
        logInfo('正在解压...');
        let extracted = false;
        
        // 尝试 1: 7-Zip
        if (!extracted) {
            try {
                execSync(`7z x "${tempFile}" -o"${RAPFI_DIR}" -y`, { stdio: 'pipe' });
                extracted = true;
            } catch (e) {}
        }
        
        // 尝试 2: BandiZip (常见安装路径)
        if (!extracted) {
            const bandiPaths = [
                'C:\\Program Files\\Bandizip\\bz.exe',
                'C:\\Program Files (x86)\\Bandizip\\bz.exe',
                path.join(process.env.LOCALAPPDATA || '', 'Bandizip', 'bz.exe'),
                path.join(process.env.PROGRAMFILES || '', 'Bandizip', 'bz.exe'),
            ];
            for (const bzPath of bandiPaths) {
                if (fs.existsSync(bzPath)) {
                    try {
                        execSync(`"${bzPath}" x -y "${tempFile}" "${RAPFI_DIR}"`, { stdio: 'pipe' });
                        extracted = true;
                        logInfo('使用 BandiZip 解压成功');
                        break;
                    } catch (e) {}
                }
            }
        }
        
        // 尝试 3: PowerShell (不完美，但能用)
        if (!extracted) {
            try {
                // 将 .7z 重命名为 .zip 尝试用 PowerShell 解压
                const tempZip = tempFile.replace('.7z', '.zip');
                fs.renameSync(tempFile, tempZip);
                execSync(`powershell -Command "Expand-Archive -Path '${tempZip}' -DestinationPath '${RAPFI_DIR}' -Force"`, { stdio: 'pipe' });
                extracted = true;
                logInfo('使用 PowerShell 解压成功');
                // 清理重命名后的文件
                if (fs.existsSync(tempZip)) fs.unlinkSync(tempZip);
            } catch (e) {
                try {
                    if (fs.existsSync(tempFile.replace('.7z', '.zip'))) {
                        fs.renameSync(tempFile.replace('.7z', '.zip'), tempFile);
                    }
                } catch (e2) {}
            }
        }
        
        if (!extracted) {
            logError('解压失败。请安装 7-Zip 或确保 BandiZip 已安装');
            logError('下载的文件保存在: ' + tempFile);
            return { updated: false, error: 'extract_failed' };
        }
        
        // 清理临时文件
        try {
            if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
            if (fs.existsSync(tempFile.replace('.7z', '.zip'))) fs.unlinkSync(tempFile.replace('.7z', '.zip'));
        } catch (e) {
            // 忽略清理错误
        }
        
        logSuccess(`Rapfi 已更新到 ${latestVersion}`);
        return { updated: true, version: latestVersion };
        
    } catch (e) {
        logError(`检查失败: ${e.message}`);
        return { updated: false, error: e.message };
    }
}

// ========== 主程序 ==========

async function main() {
    console.log('\n═══════════════════════════════════════');
    console.log('       🏁 智能引擎更新与调优脚本');
    console.log('═══════════════════════════════════════\n');
    
    writeLog('========================================');
    writeLog('       智能引擎更新与调优开始');
    writeLog('========================================');
    
    const args = process.argv.slice(2);
    const checkOnly = args.includes('--check');
    const tuneOnly = args.includes('--tune');
    const updateAll = !args.some(a => a.startsWith('--'));
    
    // 确保引擎目录存在
    [KATAGO_DIR, PIKAFISH_DIR, RAPFI_DIR].forEach(dir => {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    });
    
    // 检测显卡
    const gpuInfo = detectGPU();
    console.log('');
    
    const results = {};
    
    // 只进行调优
    if (tuneOnly) {
        const tuningStatus = checkKatagoTuning(gpuInfo.arch);
        if (!tuningStatus.needsTuning) {
            logSuccess(`KataGo 已针对 ${gpuInfo.arch} 调优，跳过调优步骤`);
        } else {
            await runKatagoTuning(gpuInfo);
        }
        return;
    }
    
    // 更新引擎
    if (updateAll || args.includes('--katago')) {
        results.katago = await checkKatagoUpdate(gpuInfo);
        
        // 如果 KataGo 有更新，检查是否需要调优
        if (results.katago?.updated) {
            logInfo('\nKataGo 已更新，检查是否需要调优...');
            const tuningStatus = checkKatagoTuning(gpuInfo.arch);
            
            if (!tuningStatus.needsTuning) {
                logSuccess(`KataGo 已针对 ${gpuInfo.arch} 调优，跳过调优步骤`);
            } else {
                logInfo('需要进行 KataGo 调优...');
                await runKatagoTuning(gpuInfo);
            }
        } else if (results.katago?.reason === 'already_latest') {
            // KataGo 已是最新，检查调优状态
            logInfo('\nKataGo 已是最新，检查调优状态...');
            const tuningStatus = checkKatagoTuning(gpuInfo.arch);
            
            if (!tuningStatus.needsTuning) {
                logSuccess(`KataGo 已针对 ${gpuInfo.arch} 调优，无需额外操作`);
            } else {
                logInfo('发现调优缺失或架构不匹配，建议重新调优');
                if (!checkOnly) {
                    await runKatagoTuning(gpuInfo);
                }
            }
        } else if (results.katago?.reason === 'no_amd_support') {
            logWarning(`\nKataGo ${results.katago.latestVersion} 不支持 AMD 显卡！`);
            logWarning('保持当前版本，检查调优状态...');
            
            const tuningStatus = checkKatagoTuning(gpuInfo.arch);
            if (!tuningStatus.needsTuning) {
                logSuccess('当前 KataGo 已调优，可以正常使用');
            } else {
                logWarning('建议手动选择支持 AMD 的 KataGo 版本进行更新');
            }
        }
    }
    
    if (updateAll || args.includes('--pikafish')) {
        results.pikafish = await checkPikafishUpdate();
    }
    
    if (updateAll || args.includes('--rapfi')) {
        results.rapfi = await checkRapfiUpdate();
    }
    
    // 汇总结果
    console.log('\n═══════════════════════════════════════');
    console.log('            📊 更新结果汇总');
    console.log('═══════════════════════════════════════');
    
    writeLog('\n========================================');
    writeLog('            更新结果汇总');
    writeLog('========================================');
    
    let hasUpdate = false;
    
    if (results.katago?.updated) {
        console.log(`✅ KataGo 已更新到 ${results.katago.version}`);
        writeLog(`[RESULT] KataGo 更新成功: ${results.katago.version}`);
        hasUpdate = true;
    } else if (results.katago?.reason === 'already_latest') {
        console.log(`✓ KataGo 已是最新版本 (${results.katago.currentVersion || '未知'})`);
        writeLog(`[RESULT] KataGo 已是最新版本`);
    } else if (results.katago?.reason === 'no_amd_support') {
        console.log(`⚠ KataGo ${results.katago.latestVersion} 不支持 AMD 显卡，保持当前版本`);
        writeLog(`[RESULT] KataGo 不支持 AMD 显卡，保持当前版本`);
    }
    
    if (results.pikafish?.updated) {
        console.log(`✅ Pikafish 已更新到 ${results.pikafish.version}`);
        writeLog(`[RESULT] Pikafish 更新成功: ${results.pikafish.version}`);
        hasUpdate = true;
    } else if (results.pikafish?.reason === 'already_latest') {
        console.log(`✓ Pikafish 已是最新版本`);
        writeLog(`[RESULT] Pikafish 已是最新版本`);
    }
    
    if (results.rapfi?.updated) {
        console.log(`✅ Rapfi 已更新到 ${results.rapfi.version}`);
        writeLog(`[RESULT] Rapfi 更新成功: ${results.rapfi.version}`);
        hasUpdate = true;
    } else if (results.rapfi?.reason === 'already_latest') {
        console.log(`✓ Rapfi 已是最新版本`);
        writeLog(`[RESULT] Rapfi 已是最新版本`);
    }
    
    if (!hasUpdate && !checkOnly) {
        console.log('✨ 所有引擎已是最新版本');
        writeLog('[RESULT] 所有引擎已是最新版本');
    }
    
    console.log('\n日志文件: ' + UPDATE_LOG);
    console.log('KataGo 日志: ' + KATAGO_LOGS_DIR);
    console.log('\n下次启动使用: start.bat');
    console.log('═══════════════════════════════════════\n');
    
    writeLog('\n========================================');
    writeLog('       智能引擎更新与调优完成');
    writeLog('========================================\n');
}

main().catch(console.error);
