// 五子棋房间（复用公共棋类房间底座）
initBoardGameRoom({
  game: 'gomoku',
  prefix: 'gk',
  cap: 'Gk',
  socketName: 'GomokuSocket',
  seats: [
    { pos: 'black', label: '黑棋' },
    { pos: 'white', label: '白棋' }
  ]
});
