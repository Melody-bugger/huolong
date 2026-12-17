// 五子棋大厅（复用公共棋类大厅底座 + 管理员 Rapfi 引擎配置）
initBoardGameHome({
  game: 'gomoku',
  prefix: 'gk',
  cap: 'Gk',
  socketName: 'GomokuSocket',
  selectErrorMsg: '请选择黑棋或白棋席位',
  seats: [
    { pos: 'black', char: '黑', fullText: '黑席已满', enterText: '点击进入 · 执黑' },
    { pos: 'white', char: '白', fullText: '白席已满', enterText: '点击进入 · 执白' }
  ],
  engineConfig: {
    apiPath: '/gomoku/rapfi/config',
    fields: [
      { id: 'configTimeout', key: 'timeoutSec', label: '思考时间', min: 1, max: 60, fallback: 10 },
      { id: 'configPoolSize', key: 'poolSize', label: '引擎池大小', min: 1, max: 8, fallback: 2 }
    ],
    presets: {
      fast: { timeoutSec: 5, poolSize: 2, label: '快速对局' },
      normal: { timeoutSec: 10, poolSize: 2, label: '正常对局' },
      strong: { timeoutSec: 20, poolSize: 4, label: '强力对局' }
    }
  }
});
