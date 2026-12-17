/**
 * 中国象棋 AI（内置 JS 算法）
 * 当 Pikafish 引擎不可用时使用
 */

const BOARD_ROWS = 10;
const BOARD_COLS = 9;

// 棋子编码
const PIECES = {
  RED_ROOK: 1, RED_KNIGHT: 2, RED_BISHOP: 3, RED_ADVISOR: 4, RED_KING: 5,
  RED_CANNON: 6, RED_PAWN: 7,
  BLACK_ROOK: 8, BLACK_KNIGHT: 9, BLACK_BISHOP: 10, BLACK_ADVISOR: 11, BLACK_KING: 12,
  BLACK_CANNON: 13, BLACK_PAWN: 14
};

// 棋子基础分值
const PIECE_VALUES = {
  [PIECES.RED_ROOK]: 900, [PIECES.RED_KNIGHT]: 400, [PIECES.RED_BISHOP]: 200,
  [PIECES.RED_ADVISOR]: 200, [PIECES.RED_KING]: 10000, [PIECES.RED_CANNON]: 450,
  [PIECES.RED_PAWN]: 100,
  [PIECES.BLACK_ROOK]: 900, [PIECES.BLACK_KNIGHT]: 400, [PIECES.BLACK_BISHOP]: 200,
  [PIECES.BLACK_ADVISOR]: 200, [PIECES.BLACK_KING]: 10000, [PIECES.BLACK_CANNON]: 450,
  [PIECES.BLACK_PAWN]: 100
};

/**
 * 创建初始棋盘
 */
function createInitialBoard() {
  return [
    [8, 9, 10, 11, 12, 11, 10, 9, 8],   // 0: 黑方底线
    [0, 0, 0, 0, 0, 0, 0, 0, 0],        // 1: 1路
    [0, 13, 0, 0, 0, 0, 0, 13, 0],      // 2: 炮位
    [14, 0, 14, 0, 14, 0, 14, 0, 14],  // 3: 5卒
    [0, 0, 0, 0, 0, 0, 0, 0, 0],        // 4: 4路
    [0, 0, 0, 0, 0, 0, 0, 0, 0],        // 5: 5路
    [7, 0, 7, 0, 7, 0, 7, 0, 7],        // 6: 6兵
    [0, 6, 0, 0, 0, 0, 0, 6, 0],        // 7: 炮位
    [0, 0, 0, 0, 0, 0, 0, 0, 0],        // 8: 3路
    [1, 2, 3, 4, 5, 4, 3, 2, 1]         // 9: 红方底线
  ];
}

/**
 * 判断棋子是否属于红方
 */
function isRed(piece) {
  return piece >= 1 && piece <= 7;
}

/**
 * 判断棋子是否属于黑方
 */
function isBlack(piece) {
  return piece >= 8 && piece <= 14;
}

/**
 * 判断某方棋子颜色
 */
function pieceColor(piece) {
  if (piece === 0) return 0;
  return isRed(piece) ? 1 : 2;
}

/**
 * 判断是否在九宫内（红方九宫：行 7-9，列 3-5；黑方九宫：行 0-2，列 3-5）
 */
function inPalace(row, col, color) {
  if (col < 3 || col > 5) return false;
  if (color === 1) { // 红方
    return row >= 7;
  } else { // 黑方
    return row <= 2;
  }
}

/**
 * 检查象眼是否被堵（象不能过河）
 */
function isElephantBlocked(board, fromRow, fromCol, toRow, toCol) {
  const eyeRow = (fromRow + toRow) / 2;
  const eyeCol = (fromCol + toCol) / 2;
  if (!Number.isInteger(eyeRow) || !Number.isInteger(eyeCol)) return true;
  if (eyeRow < 0 || eyeRow >= BOARD_ROWS || eyeCol < 0 || eyeCol >= BOARD_COLS) return true;
  return board[eyeRow][eyeCol] !== 0;
}

/**
 * 检查马腿是否被堵
 */
function isKnightLegBlocked(board, fromRow, fromCol, toRow, toCol) {
  const dRow = toRow - fromRow;
  const dCol = toCol - fromCol;

  // 马走日，确定蹩腿位置
  let legRow, legCol;
  if (Math.abs(dRow) === 2 && Math.abs(dCol) === 1) { // 纵向走日
    legRow = fromRow + (dRow > 0 ? 1 : -1);
    legCol = fromCol;
  } else if (Math.abs(dRow) === 1 && Math.abs(dCol) === 2) { // 横向走日
    legRow = fromRow;
    legCol = fromCol + (dCol > 0 ? 1 : -1);
  } else {
    return true; // 不是合法的马走法
  }

  return board[legRow][legCol] !== 0;
}

/**
 * 获取所有合法走法
 */
function getLegalMoves(board, color) {
  const moves = [];

  for (let row = 0; row < BOARD_ROWS; row++) {
    for (let col = 0; col < BOARD_COLS; col++) {
      const piece = board[row][col];
      if (piece === 0 || pieceColor(piece) !== color) continue;

      const pieceMoves = getPieceMoves(board, row, col, piece, color);
      for (const m of pieceMoves) {
        // 模拟走棋，检查是否会导致自己被将军
        const newBoard = copyBoard(board);
        newBoard[m.toRow][m.toCol] = piece;
        newBoard[row][col] = 0;

        if (!isKingInCheck(newBoard, color)) {
          moves.push(m);
        }
      }
    }
  }

  return moves;
}

/**
 * 获取某个棋子的所有走法（不考虑将军）
 */
function getPieceMoves(board, row, col, piece, color) {
  const moves = [];
  const pType = piece <= 7 ? piece : piece - 7; // 归一化到 1-7

  switch (pType) {
    case 5: // 将/帅
      const deltas = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      for (const [dr, dc] of deltas) {
        const nr = row + dr, nc = col + dc;
        if (nr < 0 || nr >= BOARD_ROWS || nc < 0 || nc >= BOARD_COLS) continue;
        if (inPalace(nr, nc, color)) {
          const target = board[nr][nc];
          if (target === 0 || pieceColor(target) !== color) {
            moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
          }
        }
      }
      // 将帅对面（飞将）：红帅向上（r--）扫描黑将，黑将向下（r++）扫描红帅
      const enemyKing = color === 1 ? 12 : 5;
      const step = color === 1 ? -1 : 1;
      for (let r = row + step; r >= 0 && r < BOARD_ROWS; r += step) {
        if (board[r][col] === enemyKing) {
          moves.push({ fromRow: row, fromCol: col, toRow: r, toCol: col });
          break;
        }
        if (board[r][col] !== 0) break;
      }
      break;

    case 4: // 士/仕
      const advisorDeltas = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
      for (const [dr, dc] of advisorDeltas) {
        const nr = row + dr, nc = col + dc;
        if (nr < 0 || nr >= BOARD_ROWS || nc < 0 || nc >= BOARD_COLS) continue;
        if (inPalace(nr, nc, color)) {
          const target = board[nr][nc];
          if (target === 0 || pieceColor(target) !== color) {
            moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
          }
        }
      }
      break;

    case 3: // 象/相
      const bishopDeltas = [[-2, -2], [-2, 2], [2, -2], [2, 2]];
      for (const [dr, dc] of bishopDeltas) {
        const nr = row + dr, nc = col + dc;
        // 不能过河
        if (color === 1 && nr < 5) continue;
        if (color === 2 && nr > 4) continue;
        if (nr < 0 || nr >= BOARD_ROWS || nc < 0 || nc >= BOARD_COLS) continue;
        if (isElephantBlocked(board, row, col, nr, nc)) continue;
        const target = board[nr][nc];
        if (target === 0 || pieceColor(target) !== color) {
          moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
        }
      }
      break;

    case 2: // 马
      const knightDeltas = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
      for (const [dr, dc] of knightDeltas) {
        const nr = row + dr, nc = col + dc;
        if (nr < 0 || nr >= BOARD_ROWS || nc < 0 || nc >= BOARD_COLS) continue;
        if (isKnightLegBlocked(board, row, col, nr, nc)) continue;
        const target = board[nr][nc];
        if (target === 0 || pieceColor(target) !== color) {
          moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
        }
      }
      break;

    case 1: // 车
      const straightDeltas = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      for (const [dr, dc] of straightDeltas) {
        let nr = row + dr, nc = col + dc;
        while (nr >= 0 && nr < BOARD_ROWS && nc >= 0 && nc < BOARD_COLS) {
          const target = board[nr][nc];
          if (target === 0) {
            moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
          } else {
            if (pieceColor(target) !== color) {
              moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
            }
            break;
          }
          nr += dr;
          nc += dc;
        }
      }
      break;

    case 6: // 炮
      const cannonDeltas = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      for (const [dr, dc] of cannonDeltas) {
        let nr = row + dr, nc = col + dc;
        let jumped = false;
        while (nr >= 0 && nr < BOARD_ROWS && nc >= 0 && nc < BOARD_COLS) {
          const target = board[nr][nc];
          if (!jumped) {
            if (target === 0) {
              moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
            } else {
              jumped = true;
            }
          } else {
            if (target !== 0) {
              if (pieceColor(target) !== color) {
                moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
              }
              break;
            }
          }
          nr += dr;
          nc += dc;
        }
      }
      break;

    case 7: // 兵/卒
      if (color === 1) { // 红兵
        // 没过河只能前进
        if (row > 4) {
          const nr = row - 1;
          if (nr >= 0) {
            const target = board[nr][col];
            if (target === 0 || pieceColor(target) !== color) {
              moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: col });
            }
          }
        } else {
          // 过河后可左右
          const deltas = [[-1, 0], [0, -1], [0, 1]];
          for (const [dr, dc] of deltas) {
            const nr = row + dr, nc = col + dc;
            if (nr < 0 || nr >= BOARD_ROWS || nc < 0 || nc >= BOARD_COLS) continue;
            const target = board[nr][nc];
            if (target === 0 || pieceColor(target) !== color) {
              moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
            }
          }
        }
      } else { // 黑卒
        if (row < 5) {
          const nr = row + 1;
          if (nr < BOARD_ROWS) {
            const target = board[nr][col];
            if (target === 0 || pieceColor(target) !== color) {
              moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: col });
            }
          }
        } else {
          const deltas = [[1, 0], [0, -1], [0, 1]];
          for (const [dr, dc] of deltas) {
            const nr = row + dr, nc = col + dc;
            if (nr < 0 || nr >= BOARD_ROWS || nc < 0 || nc >= BOARD_COLS) continue;
            const target = board[nr][nc];
            if (target === 0 || pieceColor(target) !== color) {
              moves.push({ fromRow: row, fromCol: col, toRow: nr, toCol: nc });
            }
          }
        }
      }
      break;
  }

  return moves;
}

/**
 * 复制棋盘
 */
function copyBoard(board) {
  return board.map(row => [...row]);
}

/**
 * 检查将/帅是否被将军
 */
function isKingInCheck(board, color) {
  // 找到己方将/帅位置
  const king = color === 1 ? PIECES.RED_KING : PIECES.BLACK_KING;
  let kingRow = -1, kingCol = -1;

  for (let r = 0; r < BOARD_ROWS; r++) {
    for (let c = 0; c < BOARD_COLS; c++) {
      if (board[r][c] === king) {
        kingRow = r;
        kingCol = c;
        break;
      }
    }
    if (kingRow >= 0) break;
  }

  if (kingRow < 0) return true; // 将不在棋盘，算被将军（将死）

  const enemyColor = color === 1 ? 2 : 1;

  // 检查所有敌方棋子是否能吃到将
  for (let r = 0; r < BOARD_ROWS; r++) {
    for (let c = 0; c < BOARD_COLS; c++) {
      const piece = board[r][c];
      if (piece === 0 || pieceColor(piece) !== enemyColor) continue;

      const moves = getPieceMovesRaw(board, r, c, piece, enemyColor);
      for (const m of moves) {
        if (m.toRow === kingRow && m.toCol === kingCol) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * 获取棋子的原始走法（不考虑将军）
 */
function getPieceMovesRaw(board, row, col, piece, color) {
  return getPieceMoves(board, row, col, piece, color);
}

/**
 * 评估局面
 */
function evaluateBoard(board, color) {
  let score = 0;

  // 棋子价值
  for (let r = 0; r < BOARD_ROWS; r++) {
    for (let c = 0; c < BOARD_COLS; c++) {
      const piece = board[r][c];
      if (piece === 0) continue;

      const value = PIECE_VALUES[piece] || 0;
      if (pieceColor(piece) === color) {
        score += value;
      } else {
        score -= value;
      }
    }
  }

  // 位置加成
  for (let r = 0; r < BOARD_ROWS; r++) {
    for (let c = 0; c < BOARD_COLS; c++) {
      const piece = board[r][c];
      if (piece === 0) continue;

      const posBonus = getPositionBonus(piece, r, c);
      if (pieceColor(piece) === color) {
        score += posBonus;
      } else {
        score -= posBonus;
      }
    }
  }

  return score;
}

/**
 * 位置加成
 */
function getPositionBonus(piece, row, col) {
  // 简单的位置加成表
  const isRed = piece <= 7;

  // 兵的位置加成
  if ((isRed && piece === 7) || (!isRed && piece === 14)) {
    if (isRed) {
      const rank = 9 - row; // 红方过河程度
      if (row < 5) return 20; // 已过河
      return rank * 3;
    } else {
      const rank = row + 1; // 黑方过河程度
      if (row > 4) return 20; // 已过河
      return rank * 3;
    }
  }

  return 0;
}

/**
 * 简单的 Alpha-Beta 搜索
 */
function searchBestMove(board, color, options = {}) {
  const maxDepth = options.maxDepth || 3;
  const timeLimitMs = options.timeLimitMs || 3000;
  const startTime = Date.now();

  let bestMove = null;
  let bestScore = -Infinity;

  function alphaBeta(b, depth, alpha, beta, maximizing) {
    if (Date.now() - startTime > timeLimitMs) {
      throw new Error('Time out');
    }

    if (depth === 0) {
      return evaluateBoard(b, color);
    }

    const moves = getLegalMoves(b, maximizing ? color : (color === 1 ? 2 : 1));

    if (moves.length === 0) {
      // 无法走棋，检查是否被将军
      if (isKingInCheck(b, maximizing ? color : (color === 1 ? 2 : 1))) {
        return maximizing ? -100000 : 100000;
      }
      return 0; // 和棋
    }

    if (maximizing) {
      let value = -Infinity;
      for (const m of moves) {
        const newBoard = copyBoard(b);
        newBoard[m.toRow][m.toCol] = newBoard[m.fromRow][m.fromCol];
        newBoard[m.fromRow][m.fromCol] = 0;

        value = Math.max(value, alphaBeta(newBoard, depth - 1, alpha, beta, false));
        alpha = Math.max(alpha, value);
        if (beta <= alpha) break;
      }
      return value;
    } else {
      let value = Infinity;
      for (const m of moves) {
        const newBoard = copyBoard(b);
        newBoard[m.toRow][m.toCol] = newBoard[m.fromRow][m.fromCol];
        newBoard[m.fromRow][m.fromCol] = 0;

        value = Math.min(value, alphaBeta(newBoard, depth - 1, alpha, beta, true));
        beta = Math.min(beta, value);
        if (beta <= alpha) break;
      }
      return value;
    }
  }

  const currentColor = color;
  const moves = getLegalMoves(board, currentColor);

  // 优先吃子走法
  moves.sort((a, b) => {
    const captureA = board[a.toRow][a.toCol] !== 0;
    const captureB = board[b.toRow][b.toCol] !== 0;
    return captureB - captureA;
  });

  for (const m of moves) {
    try {
      const newBoard = copyBoard(board);
      newBoard[m.toRow][m.toCol] = newBoard[m.fromRow][m.fromCol];
      newBoard[m.fromRow][m.fromCol] = 0;

      const score = alphaBeta(newBoard, maxDepth - 1, -Infinity, Infinity, false);

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    } catch (e) {
      if (e.message === 'Time out') break;
    }
  }

  return bestMove || (moves.length > 0 ? moves[0] : null);
}

/**
 * 寻找最佳走法（主入口）
 */
function findBestMove(board, color, options = {}) {
  try {
    return searchBestMove(board, color, options);
  } catch (e) {
    // 超时或其他错误，返回随机合法走法
    const moves = getLegalMoves(board, color);
    if (moves.length > 0) {
      return moves[Math.floor(Math.random() * moves.length)];
    }
    return null;
  }
}

module.exports = {
  createInitialBoard,
  getLegalMoves,
  isKingInCheck,
  evaluateBoard,
  findBestMove,
  PIECES,
  pieceColor
};
