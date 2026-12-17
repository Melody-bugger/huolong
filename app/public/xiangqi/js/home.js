// 中国象棋大厅（复用公共棋类大厅底座 + 管理员 Pikafish 引擎配置）
initBoardGameHome({
  game: 'xiangqi',
  prefix: 'xq',
  cap: 'Xq',
  socketName: 'XiangqiSocket',
  selectErrorMsg: '请选择黑方或红方席位',
  seats: [
    { pos: 'black', char: '黑', fullText: '黑方席位已满', enterText: '点击进入 · 黑方' },
    { pos: 'red', char: '红', fullText: '红方席位已满', enterText: '点击进入 · 红方' }
  ],
  engineConfig: {
    apiPath: '/xiangqi/pikafish/config',
    fields: [
      { id: 'configDepth', key: 'depth', label: '搜索深度', min: 1, max: 30, fallback: 15 },
      { id: 'configTimeout', key: 'timeoutSec', label: '思考时间', min: 0, max: 60, fallback: 10 },
      { id: 'configThreads', key: 'threads', label: '线程数', min: 1, max: 16, fallback: 2 }
    ],
    presets: {
      fast: { depth: 12, timeoutSec: 5, threads: 2, label: '快速对局' },
      normal: { depth: 15, timeoutSec: 10, threads: 2, label: '正常对局' },
      strong: { depth: 20, timeoutSec: 20, threads: 4, label: '强力对局' }
    }
  }
});
