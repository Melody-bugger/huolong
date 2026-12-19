'use strict';

/**
 * Orca 双模型流水线实时日志与心跳监控包装器
 * 用法：
 *   ORCA_PROMPT="..." node app/scripts/orca-stream.js --tool agy|qwen --label "阶段名" [--log logs/orca.log] [--heartbeat 15]
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function parseArgs(argv) {
  const opts = {
    tool: '',
    label: '执行阶段',
    logFile: '',
    heartbeatSec: 15
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tool' && argv[i + 1]) {
      opts.tool = String(argv[++i]).trim().toLowerCase();
    } else if (arg === '--label' && argv[i + 1]) {
      opts.label = String(argv[++i]);
    } else if (arg === '--log' && argv[i + 1]) {
      opts.logFile = String(argv[++i]);
    } else if (arg === '--heartbeat' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 5) opts.heartbeatSec = Math.floor(n);
    }
  }
  return opts;
}

function nowTime() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function summarize(text, maxLen = 140) {
  if (text == null) return '';
  const single = String(text).replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, maxLen)}...`;
}

function summarizeToolInput(input) {
  if (!input || typeof input !== 'object') return summarize(input, 100);
  const pickKeys = ['command', 'CommandLine', 'file_path', 'path', 'Path', 'pattern', 'query', 'description', 'toolSummary'];
  for (const k of pickKeys) {
    if (input[k] != null && String(input[k]).trim()) {
      return `${k}=${summarize(input[k], 110)}`;
    }
  }
  try {
    return summarize(JSON.stringify(input), 120);
  } catch {
    return '';
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const prompt = process.env.ORCA_PROMPT || '';

  if (opts.tool !== 'agy' && opts.tool !== 'qwen') {
    console.error('[错误] --tool 必须为 agy 或 qwen');
    process.exit(2);
  }
  if (!prompt.trim()) {
    console.error('[错误] 环境变量 ORCA_PROMPT 为空');
    process.exit(2);
  }

  let logStream = null;
  if (opts.logFile) {
    const absLog = path.resolve(opts.logFile);
    fs.mkdirSync(path.dirname(absLog), { recursive: true });
    logStream = fs.createWriteStream(absLog, { flags: 'a', encoding: 'utf8' });
  }

  let inDeltaLine = false;
  let lastActivityAt = Date.now();
  const startedAt = Date.now();

  function writeRaw(str) {
    process.stdout.write(str);
    if (logStream) logStream.write(str);
  }

  function flushDeltaLine() {
    if (inDeltaLine) {
      writeRaw('\n');
      inDeltaLine = false;
    }
  }

  function logLine(tag, msg, isHeartbeat = false) {
    flushDeltaLine();
    if (!isHeartbeat) lastActivityAt = Date.now();
    const line = `[${nowTime()}] [${tag}] ${msg}\n`;
    writeRaw(line);
  }

  function writeDelta(delta) {
    if (!delta) return;
    lastActivityAt = Date.now();
    if (!inDeltaLine) {
      writeRaw(`[${nowTime()}] [输出] `);
      inDeltaLine = true;
    }
    const normalized = String(delta).replace(/\r\n/g, '\n');
    writeRaw(normalized);
    if (normalized.endsWith('\n')) {
      inDeltaLine = false;
    }
  }

  logLine('启动', `${opts.label}（工具: ${opts.tool}）`);
  if (opts.logFile) {
    logLine('日志', `完整输出实时写入: ${opts.logFile}`);
  }

  let child;
  const isWin = process.platform === 'win32';
  if (opts.tool === 'agy') {
    const args = ['--dangerously-skip-permissions', '--output-format', 'stream-json', '-p', prompt];
    child = spawn('agy', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: false
    });
  } else {
    const childEnv = { ...process.env, QWEN_CODE_SUPPRESS_YOLO_WARNING: '1' };
    if (isWin) {
      // Windows 下通过 cmd.exe /d /s /c 调用 qwen.cmd，避免 Node DEP0190 警告
      const safePrompt = prompt.replace(/"/g, '\\"');
      const cmdLine = `qwen.cmd -y --output-format stream-json -p "${safePrompt}"`;
      child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        windowsVerbatimArguments: true,
        windowsHide: false,
        env: childEnv
      });
    } else {
      child = spawn('qwen', ['-y', '--output-format', 'stream-json', '-p', prompt], {
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        env: childEnv
      });
    }
  }

  logLine('进程', `子进程已启动 (PID=${child.pid || '未知'})，每 ${opts.heartbeatSec}s 自动输出存活心跳`);

  const seenAgySteps = new Map();

  function handleAgyEvent(obj) {
    if (obj.event === 'init') {
      const cid = obj.conversation_id || obj.init?.conversation_id || '-';
      logLine('会话', `Antigravity 已连接 (conversation_id=${cid})`);
      return;
    }
    if (obj.event === 'step_update' && obj.step_update) {
      const s = obj.step_update;
      const idx = s.step_index ?? '?';
      const stype = s.step_type || 'unknown';
      const state = s.state || '';

      if (stype === 'agent_response') {
        if (s.text_delta) writeDelta(s.text_delta);
        if (state === 'DONE') {
          flushDeltaLine();
          const dur = typeof s.duration_seconds === 'number' ? `${s.duration_seconds.toFixed(1)}s` : '-';
          const tok = s.usage?.total_tokens ? ` | tokens=${s.usage.total_tokens}` : '';
          logLine('步骤', `#${idx} agent_response 完成 (${dur}${tok})`);
        }
        return;
      }

      if (stype === 'user_input') return;

      const key = `${idx}:${stype}`;
      const prevState = seenAgySteps.get(key);
      if (prevState === state && !s.text_delta) return;
      seenAgySteps.set(key, state);

      const detailParts = [];
      if (s.tool_name) detailParts.push(`工具=${s.tool_name}`);
      if (s.command) detailParts.push(`命令=${summarize(s.command, 90)}`);
      if (s.path) detailParts.push(`路径=${s.path}`);
      if (s.summary) detailParts.push(summarize(s.summary, 100));
      if (s.error) detailParts.push(`错误=${summarize(s.error, 120)}`);
      if (typeof s.duration_seconds === 'number' && state === 'DONE') {
        detailParts.push(`耗时=${s.duration_seconds.toFixed(1)}s`);
      }
      const extra = detailParts.length ? ` | ${detailParts.join(' | ')}` : '';
      logLine('步骤', `#${idx} ${stype} [${state}]${extra}`);
      return;
    }
    if (obj.event === 'result' && obj.result) {
      const r = obj.result;
      const dur = typeof r.duration_seconds === 'number' ? `${r.duration_seconds.toFixed(1)}s` : formatDuration(Date.now() - startedAt);
      const turns = r.num_turns ?? '-';
      const tok = r.usage ? ` | tokens=${r.usage.total_tokens ?? '-'}` : '';
      logLine('完成', `Antigravity 状态=${r.status || 'DONE'} | 轮次=${turns} | 耗时=${dur}${tok}`);
      return;
    }
    if (obj.event) {
      logLine('事件', `${obj.event}: ${summarize(JSON.stringify(obj), 120)}`);
    }
  }

  function handleQwenEvent(obj) {
    if (obj.type === 'system' && obj.subtype === 'init') {
      logLine('会话', `Qwen 已连接 (model=${obj.model || 'default'}, session=${obj.session_id || '-'})`);
      return;
    }
    if (obj.type === 'assistant' && obj.message && Array.isArray(obj.message.content)) {
      for (const block of obj.message.content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'thinking' && block.thinking) {
          logLine('思考', summarize(block.thinking, 130));
        } else if (block.type === 'tool_use') {
          const argSummary = summarizeToolInput(block.input);
          logLine('工具', `${block.name || 'unknown'}${argSummary ? ` (${argSummary})` : ''}`);
        } else if (block.type === 'text' && block.text) {
          logLine('输出', summarize(block.text, 220));
        }
      }
      return;
    }
    if (obj.type === 'user' && obj.message && Array.isArray(obj.message.content)) {
      for (const block of obj.message.content) {
        if (block && block.type === 'tool_result') {
          const status = block.is_error ? '失败' : '成功';
          const text = typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map((c) => c.text || '').join(' ')
              : '';
          logLine('结果', `工具返回[${status}]${text ? `: ${summarize(text, 110)}` : ''}`);
        }
      }
      return;
    }
    if (obj.type === 'result') {
      const dur = typeof obj.duration_ms === 'number' ? `${(obj.duration_ms / 1000).toFixed(1)}s` : formatDuration(Date.now() - startedAt);
      const turns = obj.num_turns ?? '-';
      const tok = obj.usage ? ` | tokens=${obj.usage.total_tokens ?? '-'}` : '';
      logLine('完成', `Qwen 状态=${obj.subtype || (obj.is_error ? 'error' : 'success')} | 轮次=${turns} | 耗时=${dur}${tok}`);
      return;
    }
  }

  function processLine(line, isStderr) {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!isStderr && trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const obj = JSON.parse(trimmed);
        if (opts.tool === 'agy') {
          handleAgyEvent(obj);
        } else {
          handleQwenEvent(obj);
        }
        return;
      } catch {
        // 非合法 JSON，按普通文本输出
      }
    }
    logLine(isStderr ? 'stderr' : '输出', trimmed);
  }

  function attachLineReader(stream, isStderr) {
    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        processLine(line, isStderr);
      }
    });
    stream.on('end', () => {
      if (buf.trim()) processLine(buf, isStderr);
    });
  }

  attachLineReader(child.stdout, false);
  attachLineReader(child.stderr, true);

  const heartbeatTimer = setInterval(() => {
    const idleSec = Math.floor((Date.now() - lastActivityAt) / 1000);
    if (idleSec >= opts.heartbeatSec) {
      const elapsed = formatDuration(Date.now() - startedAt);
      const hint = idleSec >= 120 ? '（等待长命令或模型深度思考中，进程正常存活）' : '';
      logLine('心跳', `${opts.label} 仍在运行中 | PID=${child.pid || '-'} | 已耗时 ${elapsed} | 距上次输出 ${idleSec}s${hint}`, true);
    }
  }, Math.max(5000, opts.heartbeatSec * 1000));

  const onSigInt = () => {
    logLine('中断', '收到 Ctrl+C，正在终止子进程...');
    try {
      child.kill('SIGINT');
    } catch {
      // ignore
    }
  };
  process.on('SIGINT', onSigInt);

  child.on('error', (err) => {
    clearInterval(heartbeatTimer);
    logLine('错误', `启动 ${opts.tool} 失败: ${err.message}`);
    if (logStream) logStream.end();
    process.exit(1);
  });

  child.on('close', (code, signal) => {
    clearInterval(heartbeatTimer);
    process.removeListener('SIGINT', onSigInt);
    const total = formatDuration(Date.now() - startedAt);
    const exitCode = typeof code === 'number' ? code : 1;
    logLine(exitCode === 0 ? '结束' : '异常', `${opts.label} 已结束 | 退出码=${exitCode}${signal ? ` (signal=${signal})` : ''} | 本阶段总耗时 ${total}`);
    if (logStream) {
      logStream.end(() => process.exit(exitCode));
    } else {
      process.exit(exitCode);
    }
  });
}

main();
