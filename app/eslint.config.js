/**
 * ESLint 9+ 扁平配置（聚焦防 Bug 与代码质量检查，避免无意义风格噪音）
 * 运行方式：npm run lint
 */
const nodeGlobals = {
  require: 'readonly',
  module: 'readonly',
  exports: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  process: 'readonly',
  Buffer: 'readonly',
  console: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setImmediate: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  fetch: 'readonly',
  AbortController: 'readonly',
  global: 'readonly',
  globalThis: 'readonly'
};

const commonBugRules = {
  'no-const-assign': 'error',
  'no-dupe-args': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-func-assign': 'error',
  'no-debugger': 'error',
  'no-self-assign': 'error',
  'no-unreachable': 'error',
  'no-unsafe-negation': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'no-empty-pattern': 'error',
  'no-loss-of-precision': 'error'
};

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'data/**',
      'logs/**',
      'app/pokers/**',
      'app/engines/*/*.exe',
      'app/engines/*/*.dll'
    ]
  },
  // Node.js 后端与运维脚本
  {
    files: ['app/**/*.js'],
    ignores: ['app/public/**'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: nodeGlobals
    },
    rules: {
      ...commonBugRules,
      'no-undef': 'error',
      'no-redeclare': 'error'
    }
  },
  // 阶段 80 机检闸门：为游戏核心与运维脚本开启 no-unused-vars（下划线前缀视为故意忽略）
  {
    files: ['app/games/**/*.js', 'app/scripts/**/*.js'],
    rules: {
      'no-unused-vars': ['warn', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_'
      }]
    }
  },
  // 浏览器端公共与游戏脚本（多 <script> 共享全局，聚焦语法与逻辑隐患检查）
  {
    files: ['app/public/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script'
    },
    rules: {
      ...commonBugRules
    }
  }
];
