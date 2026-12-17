// 围棋房间（复用公共棋类房间底座）
initBoardGameRoom({
  game: 'go',
  prefix: 'go',
  cap: 'Go',
  socketName: 'GoSocket',
  seats: [
    { pos: 'black', label: '黑棋' },
    { pos: 'white', label: '白棋' }
  ]
});
