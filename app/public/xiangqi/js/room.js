// 中国象棋房间（复用公共棋类房间底座）
initBoardGameRoom({
  game: 'xiangqi',
  prefix: 'xq',
  cap: 'Xq',
  socketName: 'XiangqiSocket',
  seats: [
    { pos: 'black', label: '黑方' },
    { pos: 'red', label: '红方' }
  ]
});
