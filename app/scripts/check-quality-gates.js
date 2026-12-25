#!/usr/bin/env node
/**
 * 阶段 80 极简机检闸门（4 项，零依赖）
 * 用法: node app/scripts/check-quality-gates.js [--report-only]
 *   --report-only 只读扫描并打印清单，退出码恒 0；默认严格模式任一 RED 项退出码 1。
 *   RED=必须修；DEBT=历史缺口仅提示，不阻断（不要求一次补齐旧债）。
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const REPORT_ONLY = process.argv.includes('--report-only');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const results = [];
const add = (level, name, ok, detail) => results.push({ level, name, ok, detail });
// 1) hint-ai.js resolveAlgoVersion：必须有 throw new Error，且函数顶层不得静默 return 'v5'
(() => {
  const src = read('app/games/huolong/hint-ai.js');
  const start = src.indexOf('function resolveAlgoVersion');
  let body = '';
  if (start >= 0) {
    const open = src.indexOf('{', start);
    let depth = 0, i = open;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) break;
    }
    body = src.slice(open + 1, i);
  }
  const hasThrow = /throw\s+new\s+Error/.test(body);
  let depth = 0, topReturnV5 = false;
  for (const line of body.split(/\r?\n/)) {
    const code = line.replace(/\/\/.*$/, '');
    if (depth === 0 && /^\s*return\s+['"]v5['"]\s*;?\s*$/.test(code)) topReturnV5 = true;
    for (const ch of code) { if (ch === '{') depth++; else if (ch === '}') depth--; }
  }
  add('RED', 'hint-ai.resolveAlgoVersion 有 throw 且无顶层静默 return v5', start >= 0 && hasThrow && !topReturnV5, `hasThrow=${hasThrow} topReturnV5=${topReturnV5}`);
})();
// 2) benchmark-huolong-ai.js：不得有 quadrantLabel.*|| 静默兜底，不得硬编码 V5B_QUADRANT_ALGOS
(() => {
  const src = read('app/scripts/benchmark-huolong-ai.js');
  const fallback = /quadrantLabel[^\n]*\|\|/.test(src);
  const hardcoded = /\bV5B_QUADRANT_ALGOS\b/.test(src);
  add('RED', 'benchmark 无 quadrantLabel 静默兜底且无硬编码 V5B_QUADRANT_ALGOS', !fallback && !hardcoded, `fallback=${fallback} hardcoded=${hardcoded}`);
})();
// 3) 枚举 app/games/huolong/*.js，检查是否均被至少一个 test-*.js 或 tests/**/*.test.js 引用（历史缺口记 DEBT）
(() => {
  const dir = path.join(ROOT, 'app/games/huolong');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js'));
  const scriptsDir = path.join(ROOT, 'app/scripts');
  const collectTestFiles = (baseDir) => {
    const out = [];
    if (!fs.existsSync(baseDir)) return out;
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      const full = path.join(baseDir, entry.name);
      if (entry.isDirectory()) out.push(...collectTestFiles(full));
      else if (entry.isFile() && entry.name.endsWith('.test.js')) out.push(full);
    }
    return out;
  };
  const testFiles = [
    ...fs.readdirSync(scriptsDir).filter((f) => /^test-.*\.js$/.test(f)).map((f) => path.join(scriptsDir, f)),
    ...collectTestFiles(path.join(scriptsDir, 'tests'))
  ];
  const tests = testFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const gaps = files.filter((f) => !new RegExp('huolong/' + f.replace(/\.js$/, '') + '(\\.js)?[\'"]').test(tests));
  add('DEBT', 'app/games/huolong/*.js 均被 test-*.js 或 tests/**/*.test.js 引用', gaps.length === 0, gaps.length ? `未被引用的历史缺口: ${gaps.join(', ')}（${files.length - gaps.length}/${files.length} 已引用）` : `${files.length}/${files.length} 已引用`);
})();
// 4) eslint 为 app/games 与 app/scripts 开启 no-unused-vars
(() => {
  const cfg = read('app/eslint.config.js'); // 不能剥注释再查：glob 'app/**/*.js' 内的 /* 会被误当块注释
  const ruleOn = /['"]?no-unused-vars['"]?\s*:\s*(?:['"](?:warn|error)['"]|\[\s*['"](?:warn|error)['"])/.test(cfg);
  const covers = /app\/games\/\*\*\/\*\.js/.test(cfg) && /app\/scripts\/\*\*\/\*\.js/.test(cfg);
  add('RED', 'eslint 为 app/games 与 app/scripts 开启 no-unused-vars', ruleOn && covers, `ruleOn=${ruleOn} coversGamesScripts=${covers}`);
})();
let reds = 0;
console.log(`=== check-quality-gates（${REPORT_ONLY ? 'report-only 只读扫描' : '严格模式'}）===`);
for (const r of results) {
  if (!r.ok && r.level === 'RED') reds++;
  console.log(`${r.ok ? '✔' : (r.level === 'RED' ? '✘' : '⚠')} [${r.level}] ${r.name} — ${r.detail}`);
}
if (REPORT_ONLY) {
  console.log(`\n[report-only] 共 ${results.length} 项：通过 ${results.filter((r) => r.ok).length}，红项 ${reds}，历史缺口 ${results.filter((r) => !r.ok && r.level === 'DEBT').length}（只读扫描，退出码 0）`);
  process.exit(0);
}
if (reds > 0) {
  console.error(`\n[strict] 存在 ${reds} 项红项，退出码 1`);
  process.exit(1);
}
console.log('\n[strict] 全部红项通过。');
