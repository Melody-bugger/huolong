/**
 * 围棋 AI（内置 JS 算法）
 * 当 KataGo 引擎不可用时使用
 */

const BOARD_SIZE = 19;

const EMPTY = 0;
const BLACK = 1;
const WHITE = 2;

/**
 * 创建空棋盘
 */
function createEmptyBoard(size = BOARD_SIZE) {
  return Array.from({ length: size }, () => Array(size).fill(EMPTY));
}

/**
 * 获取棋子颜色
 */
function pieceColor(piece) {
  if (piece === EMPTY) return 0;
  return piece;
}

/**
 * 判断是否在棋盘内
 */
function inBounds(board, row, col) {
  return row >= 0 && row < board.length && col >= 0 && col < board[0].length;
}

/**
 * 获取相邻四个方向
 */
function getNeighbors(row, col) {
  return [
    [row - 1, col],
    [row, col - 1],
    [row, col + 1],
    [row + 1, col]
  ];
}

/**
 * 获取一块棋的所有棋子位置
 */
function getGroup(board, row, col, visited = new Set()) {
  const color = board[row][col];
  if (color === EMPTY) return [];

  const group = [];
  const stack = [[row, col]];

  while (stack.length > 0) {
    const [r, c] = stack.pop();
    const key = `${r},${c}`;
    if (visited.has(key)) continue;
    if (board[r][c] !== color) continue;

    visited.add(key);
    group.push([r, c]);

    for (const [nr, nc] of getNeighbors(r, c)) {
      if (inBounds(board, nr, nc)) {
        const nkey = `${nr},${nc}`;
        if (!visited.has(nkey) && board[nr][nc] === color) {
          stack.push([nr, nc]);
        }
      }
    }
  }

  return group;
}

/**
 * 计算一块棋的气
 */
function getLiberties(board, group) {
  const liberties = new Set();
  for (const [r, c] of group) {
    for (const [nr, nc] of getNeighbors(r, c)) {
      if (inBounds(board, nr, nc) && board[nr][nc] === EMPTY) {
        liberties.add(`${nr},${nc}`);
      }
    }
  }
  return liberties.size;
}

/**
 * 提掉没有气的棋子
 * @returns 被提掉的棋子数
 */
function capture(board, row, col) {
  const color = board[row][col];
  if (color === EMPTY) return 0;

  const opponentColor = color === BLACK ? WHITE : BLACK;
  const captured = [];
  const visited = new Set();

  for (const [nr, nc] of getNeighbors(row, col)) {
    if (!inBounds(board, nr, nc)) continue;
    if (board[nr][nc] !== opponentColor) continue;

    const key = `${nr},${nc}`;
    if (visited.has(key)) continue;

    const group = getGroup(board, nr, nc);
    for (const [gr, gc] of group) {
      visited.add(`${gr},${gc}`);
    }

    if (getLiberties(board, group) === 0) {
      captured.push(...group);
    }
  }

  for (const [r, c] of captured) {
    board[r][c] = EMPTY;
  }

  return captured.length;
}

/**
 * 检查是否可以落子（排除自杀和打劫）
 */
function isLegalMove(board, row, col, color, lastMove, koPoint) {
  if (!inBounds(board, row, col)) return false;
  if (board[row][col] !== EMPTY) return false;

  // 禁着点（打劫）
  if (koPoint && koPoint.row === row && koPoint.col === col) {
    return false;
  }

  // 模拟落子
  const newBoard = board.map(r => [...r]);
  newBoard[row][col] = color;

  // 检查是否能提对方的子
  const opponentColor = color === BLACK ? WHITE : BLACK;
  let canCapture = false;

  for (const [nr, nc] of getNeighbors(row, col)) {
    if (!inBounds(newBoard, nr, nc)) continue;
    if (newBoard[nr][nc] !== opponentColor) continue;

    const group = getGroup(newBoard, nr, nc);
    if (getLiberties(newBoard, group) === 0) {
      canCapture = true;
      // 提掉对方子
      for (const [gr, gc] of group) {
        newBoard[gr][gc] = EMPTY;
      }
    }
  }

  // 检查自己是否有气（自杀检查）
  if (!canCapture) {
    const group = getGroup(newBoard, row, col);
    if (getLiberties(newBoard, group) === 0) {
      return false;
    }
  }

  return true;
}

/**
 * 获取所有合法落子点
 */
function getLegalMoves(board, color, koPoint = null) {
  const moves = [];
  for (let r = 0; r < board.length; r++) {
    for (let c = 0; c < board[0].length; c++) {
      if (isLegalMove(board, r, c, color, null, koPoint)) {
        moves.push({ row: r, col: c });
      }
    }
  }
  return moves;
}

/**
 * 执行落子（不验证合法性）
 * @returns { captured: Array, koPoint: {row, col}|null }
 */
function playMove(board, row, col, color) {
  board[row][col] = color;

  const opponentColor = color === BLACK ? WHITE : BLACK;
  const captured = [];
  let koPoint = null;

  // 提子
  for (const [nr, nc] of getNeighbors(row, col)) {
    if (!inBounds(board, nr, nc)) continue;
    if (board[nr][nc] !== opponentColor) continue;

    const group = getGroup(board, nr, nc);
    if (getLiberties(board, group) === 0) {
      captured.push(...group);
      for (const [gr, gc] of group) {
        board[gr][gc] = EMPTY;
      }
    }
  }

  // 检查是否是打劫
  if (captured.length === 1) {
    const group = getGroup(board, row, col);
    if (getLiberties(board, group) === 1) {
      // 可能是打劫
      koPoint = { row: captured[0][0], col: captured[0][1] };
    }
  }

  return { captured, koPoint };
}

/**
 * 计算棋盘上的棋子数
 */
function countStones(board) {
  let black = 0, white = 0;
  for (let r = 0; r < board.length; r++) {
    for (let c = 0; c < board[0].length; c++) {
      if (board[r][c] === BLACK) black++;
      else if (board[r][c] === WHITE) white++;
    }
  }
  return { black, white };
}

/**
 * 计算围住的空点（简化版）
 */
function countTerritory(board) {
  const visited = new Set();
  let blackTerritory = 0;
  let whiteTerritory = 0;

  for (let r = 0; r < board.length; r++) {
    for (let c = 0; c < board[0].length; c++) {
      if (board[r][c] !== EMPTY) continue;

      const key = `${r},${c}`;
      if (visited.has(key)) continue;

      const region = [];
      const stack = [[r, c]];
      let touchesBlack = false;
      let touchesWhite = false;

      while (stack.length > 0) {
        const [cr, cc] = stack.pop();
        const ckey = `${cr},${cc}`;
        if (visited.has(ckey)) continue;
        if (board[cr][cc] === BLACK) {
          touchesBlack = true;
          continue;
        }
        if (board[cr][cc] === WHITE) {
          touchesWhite = true;
          continue;
        }

        visited.add(ckey);
        region.push([cr, cc]);

        for (const [nr, nc] of getNeighbors(cr, cc)) {
          if (inBounds(board, nr, nc)) {
            const nkey = `${nr},${nc}`;
            if (!visited.has(nkey)) {
              stack.push([nr, nc]);
            }
          }
        }
      }

      if (touchesBlack && !touchesWhite) {
        blackTerritory += region.length;
      } else if (touchesWhite && !touchesBlack) {
        whiteTerritory += region.length;
      }
    }
  }

  return { blackTerritory, whiteTerritory };
}

/**
 * 计算最终得分（中国规则：数子法）
 */
function calculateScore(board) {
  const stones = countStones(board);
  const territory = countTerritory(board);

  const blackTotal = stones.black + territory.blackTerritory;
  const whiteTotal = stones.white + territory.whiteTerritory;

  // 黑贴 3.75 子
  const komi = 3.75;
  const adjustedBlack = blackTotal - komi;

  return {
    black: adjustedBlack,
    white: whiteTotal,
    blackStones: stones.black,
    whiteStones: stones.white,
    blackTerritory: territory.blackTerritory,
    whiteTerritory: territory.whiteTerritory,
    komi
  };
}

/**
 * 评估局面（简化版）
 */
function evaluateBoard(board, color) {
  const score = calculateScore(board);
  return color === BLACK ? score.black - score.white : score.white - score.black;
}

/**
 * 寻找最佳走法（简单启发式）
 */
function findBestMove(board, color, moveHistory, koPoint = null, options = {}) {
  const legalMoves = getLegalMoves(board, color, koPoint);
  if (legalMoves.length === 0) return null;

  const opponentColor = color === BLACK ? WHITE : BLACK;
  let bestMove = null;
  let bestScore = -Infinity;

  // 评估每个落子点
  for (const move of legalMoves) {
    const newBoard = board.map(r => [...r]);
    const { captured, koPoint: newKo } = playMove(newBoard, move.row, move.col, color);

    let score = 0;

    // 提子价值
    score += captured.length * 10;

    // 自身气数
    const group = getGroup(newBoard, move.row, move.col);
    score += getLiberties(newBoard, group) * 2;

    // 连接己方棋子
    for (const [nr, nc] of getNeighbors(move.row, move.col)) {
      if (inBounds(newBoard, nr, nc) && newBoard[nr][nc] === color) {
        score += 5;
      }
    }

    // 切断对方棋子
    for (const [nr, nc] of getNeighbors(move.row, move.col)) {
      if (inBounds(newBoard, nr, nc) && newBoard[nr][nc] === opponentColor) {
        const oppGroup = getGroup(newBoard, nr, nc);
        if (getLiberties(newBoard, oppGroup) === 1) {
          score += 15; // 紧气
        }
        if (getLiberties(newBoard, oppGroup) === 2) {
          score += 5; // 威胁
        }
      }
    }

    // 位置加成（中心和星位更有价值）
    const center = Math.floor(board.length / 2);
    const distFromCenter = Math.abs(move.row - center) + Math.abs(move.col - center);
    score += (board.length - distFromCenter);

    // 打劫位置价值降低（避免立即打劫）
    if (newKo && newKo.row === move.row && newKo.col === move.col) {
      score -= 20;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
  }

  return bestMove;
}

module.exports = {
  createEmptyBoard,
  isLegalMove,
  getLegalMoves,
  playMove,
  capture,
  calculateScore,
  evaluateBoard,
  findBestMove,
  getGroup,
  getLiberties,
  EMPTY, BLACK, WHITE
};
