/**
 * Stage 93 Task 3.3: Chinese move hints for three chess games (Go / Gomoku / Xiangqi)
 * Pure rules + real engine eval difference; strictly NO fabricated winrate or percentages.
 * Works both in browser (<script>) and Node.js (require).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.describeMoveHint = api.describeMoveHint;
    root.BoardHintsCN = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const GO_LABELS = {
    TIAN_YUAN: '天元',
    XING_WEI: '星位',
    XIAO_MU: '小目',
    ZHAN_JIAO: '占角',
    TI_ZI: '提子',
    DA_CHI: '打吃',
    QI_SHOU: '弃手(Pass)'
  };

  const GOMOKU_LABELS = {
    FIVE: '成五连胜',
    ACTIVE_FOUR: '活四',
    BLOCKED_FOUR: '冲四',
    DOUBLE_ACTIVE_THREE: '双活三',
    BLOCKED_FOUR_ACTIVE_THREE: '冲四活三',
    ACTIVE_THREE: '活三',
    BLOCK_OPPONENT: '阻塞对手'
  };

  const XIANGQI_LABELS = {
    JIANG_JUN: '将军',
    JUE_SHA: '绝杀',
    CHE_ZI: '吃子',
    ZHONG_PAO: '中炮',
    PING_FENG_MA: '屏风马',
    FEI_XIANG: '飞相',
    TING_BING: '挺兵'
  };

  const XIANGQI_NUM_TO_TYPE = {
    1: 'king', 2: 'advisor', 3: 'elephant', 4: 'horse', 5: 'chariot', 6: 'cannon', 7: 'soldier',
    8: 'king', 9: 'advisor', 10: 'elephant', 11: 'horse', 12: 'chariot', 13: 'cannon', 14: 'soldier'
  };

  const XIANGQI_PIECE_NAMES = {
    king: '将/帅',
    advisor: '士',
    elephant: '象/相',
    horse: '马',
    chariot: '车',
    cannon: '炮',
    soldier: '兵/卒'
  };

  const DIRS_4 = [[0, 1], [1, 0], [1, 1], [1, -1]];
  const ORTH_4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function hasRealEvalPair(prevEval, currEval) {
    return isFiniteNum(prevEval) && isFiniteNum(currEval);
  }

  function normalizeColor(raw) {
    if (raw === 1 || raw === 'black' || raw === 'red') return 1;
    if (raw === 2 || raw === 'white') return 2;
    return 0;
  }

  function describeMoveHint(args) {
    const { gameType, boardBefore, boardAfter, move, prevEval, currEval, pv } = args || {};
    if (!gameType || !move) return null;

    let res = null;
    switch (gameType) {
      case 'go':
        res = analyzeGoMove(boardBefore, boardAfter, move, prevEval, currEval, pv);
        break;
      case 'gomoku':
        res = analyzeGomokuMove(boardBefore, boardAfter, move, prevEval, currEval, pv);
        break;
      case 'xiangqi':
        res = analyzeXiangqiMove(boardBefore, boardAfter, move, prevEval, currEval, pv);
        break;
      default:
        return null;
    }

    if (!res || !res.label) return null;
    return {
      label: res.label,
      detail: res.detail || '',
      severity: res.severity || 'normal'
    };
  }

  // ===================== Go =====================
  function countGoStones(board) {
    let count = 0;
    for (let r = 0; r < board.length; r++) {
      const row = board[r];
      if (!Array.isArray(row)) continue;
      for (let c = 0; c < row.length; c++) {
        if (row[c]) count++;
      }
    }
    return count;
  }

  function getGoGroupInfo(board, sr, sc) {
    const size = board.length;
    const color = board[sr][sc];
    if (!color) return { stones: [], liberties: 0 };
    const visited = new Set();
    const liberties = new Set();
    const stack = [[sr, sc]];
    const stones = [];
    while (stack.length) {
      const [r, c] = stack.pop();
      const key = r + ',' + c;
      if (visited.has(key)) continue;
      visited.add(key);
      stones.push([r, c]);
      for (let i = 0; i < ORTH_4.length; i++) {
        const nr = r + ORTH_4[i][0];
        const nc = c + ORTH_4[i][1];
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
        const v = board[nr][nc];
        if (!v) liberties.add(nr + ',' + nc);
        else if (v === color && !visited.has(nr + ',' + nc)) stack.push([nr, nc]);
      }
    }
    return { stones, liberties: liberties.size };
  }

  function isGoAtari(board, row, col) {
    if (!Array.isArray(board) || !board.length) return false;
    const size = board.length;
    const myColor = (row >= 0 && row < size && col >= 0 && col < size) ? board[row][col] : 0;
    if (!myColor) return false;
    const seen = new Set();
    for (let i = 0; i < ORTH_4.length; i++) {
      const nr = row + ORTH_4[i][0];
      const nc = col + ORTH_4[i][1];
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
      const v = board[nr][nc];
      if (v && v !== myColor && !seen.has(nr + ',' + nc)) {
        const g = getGoGroupInfo(board, nr, nc);
        g.stones.forEach(([sr, sc]) => seen.add(sr + ',' + sc));
        if (g.liberties === 1) return true;
      }
    }
    return false;
  }

  function analyzeGoMove(boardBefore, boardAfter, move, prevEval, currEval) {
    let label = '';
    let detail = '';
    let severity = 'normal';

    if (move.pass) {
      label = GO_LABELS.QI_SHOU;
    } else {
      const r = Number(move.row);
      const c = Number(move.col);

      // 优先检测提子
      let captured = 0;
      if (isFiniteNum(move.capturedCount) && move.capturedCount > 0) {
        captured = Math.round(move.capturedCount);
      } else if (Array.isArray(boardBefore) && Array.isArray(boardAfter)) {
        const before = countGoStones(boardBefore);
        const after = countGoStones(boardAfter);
        // 下一手正常会多 1 子；提子数 = before + 1 - after
        if (before + 1 - after > 0) captured = before + 1 - after;
      }
      if (captured > 0) {
        label = GO_LABELS.TI_ZI;
        detail = '吃' + captured + '子';
      } else if (Array.isArray(boardAfter) && isFiniteNum(r) && isFiniteNum(c) && isGoAtari(boardAfter, r, c)) {
        label = GO_LABELS.DA_CHI;
      } else if (r === 9 && c === 9) {
        label = GO_LABELS.TIAN_YUAN;
      } else if ((r === 3 || r === 9 || r === 15) && (c === 3 || c === 9 || c === 15)) {
        label = GO_LABELS.XING_WEI;
      } else if (
        ((r === 2 || r === 16) && (c === 3 || c === 15)) ||
        ((r === 3 || r === 15) && (c === 2 || c === 16))
      ) {
        label = GO_LABELS.XIAO_MU;
      } else if ((r <= 3 || r >= 15) && (c <= 3 || c >= 15)) {
        label = GO_LABELS.ZHAN_JIAO;
      }
    }

    // 仅在双方真实 KataGo eval 均非空时计算胜率差
    if (hasRealEvalPair(prevEval, currEval)) {
      const diff = currEval - prevEval;
      if (diff <= -15) {
        severity = 'blunder';
        const tip = '恶手(胜率跌' + Math.abs(Math.round(diff)) + '%)';
        detail = detail ? detail + ' / ' + tip : tip;
      } else if (diff <= -7) {
        severity = 'doubtful';
        detail = detail ? detail + ' / 疑问手' : '疑问手';
      }
    }

    if (!label) label = '落子';
    return { label, detail, severity };
  }

  // ===================== Gomoku =====================
  function analyzeLine(board, row, col, color, dr, dc) {
    const size = board.length;
    let count = 1;

    let r = row + dr;
    let c = col + dc;
    while (r >= 0 && r < size && c >= 0 && c < size && board[r][c] === color) {
      count++;
      r += dr;
      c += dc;
    }
    const openEnd1 = (r >= 0 && r < size && c >= 0 && c < size && !board[r][c]);

    r = row - dr;
    c = col - dc;
    while (r >= 0 && r < size && c >= 0 && c < size && board[r][c] === color) {
      count++;
      r -= dr;
      c -= dc;
    }
    const openEnd2 = (r >= 0 && r < size && c >= 0 && c < size && !board[r][c]);

    return { count, openEnds: (openEnd1 ? 1 : 0) + (openEnd2 ? 1 : 0) };
  }

  function evaluateGomokuPatternsAt(board, row, col, color) {
    let hasFive = false;
    let activeFours = 0;
    let blockedFours = 0;
    let activeThrees = 0;

    for (let i = 0; i < DIRS_4.length; i++) {
      const [dr, dc] = DIRS_4[i];
      const info = analyzeLine(board, row, col, color, dr, dc);
      if (info.count >= 5) hasFive = true;
      else if (info.count === 4 && info.openEnds === 2) activeFours++;
      else if (info.count === 4 && info.openEnds === 1) blockedFours++;
      else if (info.count === 3 && info.openEnds === 2) activeThrees++;
    }

    return { hasFive, activeFours, blockedFours, activeThrees };
  }

  function detectGomokuPattern(boardBefore, boardAfter, move) {
    const row = Number(move.row);
    const col = Number(move.col);
    if (!Array.isArray(boardAfter) || !isFiniteNum(row) || !isFiniteNum(col)) return null;
    if (row < 0 || row >= boardAfter.length || col < 0 || col >= boardAfter[row].length) return null;

    const color = boardAfter[row][col] || normalizeColor(move.color);
    if (!color) return null;

    const mine = evaluateGomokuPatternsAt(boardAfter, row, col, color);
    if (mine.hasFive) return { label: GOMOKU_LABELS.FIVE, severity: 'critical' };
    if (mine.activeFours >= 1) return { label: GOMOKU_LABELS.ACTIVE_FOUR, severity: 'good' };
    if (mine.blockedFours >= 1 && mine.activeThrees >= 1) {
      return { label: GOMOKU_LABELS.BLOCKED_FOUR_ACTIVE_THREE, severity: 'good' };
    }
    if (mine.activeThrees >= 2) return { label: GOMOKU_LABELS.DOUBLE_ACTIVE_THREE, severity: 'good' };
    if (mine.blockedFours >= 1) return { label: GOMOKU_LABELS.BLOCKED_FOUR, severity: 'normal' };

    // 检测是否阻塞对手冲四/活四/活三
    const opp = color === 1 ? 2 : 1;
    if (Array.isArray(boardBefore) && boardBefore[row] && !boardBefore[row][col]) {
      const oppInfo = evaluateGomokuPatternsAt(boardBefore, row, col, opp);
      if (oppInfo.hasFive || oppInfo.activeFours >= 1 || oppInfo.blockedFours >= 1 || oppInfo.activeThrees >= 1) {
        const sub = oppInfo.hasFive ? '防成五' : (oppInfo.activeFours || oppInfo.blockedFours ? '防冲四' : '防活三');
        return { label: GOMOKU_LABELS.BLOCK_OPPONENT, detail: sub, severity: 'normal' };
      }
    }

    if (mine.activeThrees >= 1) return { label: GOMOKU_LABELS.ACTIVE_THREE, severity: 'normal' };
    return null;
  }

  function analyzeGomokuMove(boardBefore, boardAfter, move, prevEval, currEval) {
    let label = '';
    let detail = '';
    let severity = 'normal';

    if (Array.isArray(boardAfter)) {
      const pattern = detectGomokuPattern(boardBefore, boardAfter, move);
      if (pattern) {
        label = pattern.label;
        detail = pattern.detail || '';
        severity = pattern.severity || 'normal';
      }
    }

    // 仅在真实 Rapfi eval 均非空时叠加评估变化
    if (hasRealEvalPair(prevEval, currEval)) {
      const diff = currEval - prevEval;
      if (diff <= -15) {
        severity = 'blunder';
        const tip = '恶手(胜率跌' + Math.abs(Math.round(diff)) + '%)';
        detail = detail ? detail + ' / ' + tip : tip;
      } else if (diff <= -7) {
        severity = 'doubtful';
        detail = detail ? detail + ' / 疑问手' : '疑问手';
      } else if (Math.abs(diff) > 20) {
        severity = 'critical';
        detail = detail ? detail + ' / 局势剧变' : '局势剧变';
      }
    }

    if (!label) label = '落子';
    return { label, detail, severity };
  }

  // ===================== Xiangqi =====================
  function normalizePiece(raw) {
    if (!raw) return null;
    if (typeof raw === 'number') {
      const type = XIANGQI_NUM_TO_TYPE[raw];
      if (!type) return null;
      return { color: raw <= 7 ? 'red' : 'black', type };
    }
    if (typeof raw === 'object' && raw.type && raw.color) {
      return { color: raw.color, type: raw.type };
    }
    return null;
  }

  function getPieceAt(board, row, col) {
    if (!Array.isArray(board) || row < 0 || row >= board.length) return null;
    if (!Array.isArray(board[row]) || col < 0 || col >= board[row].length) return null;
    return normalizePiece(board[row][col]);
  }

  function findKing(board, color) {
    for (let r = 0; r < board.length; r++) {
      for (let c = 0; c < (board[r] ? board[r].length : 0); c++) {
        const p = getPieceAt(board, r, c);
        if (p && p.color === color && p.type === 'king') return { r, c };
      }
    }
    return null;
  }

  function countPiecesBetween(board, r1, c1, r2, c2) {
    let cnt = 0;
    if (r1 === r2) {
      const minC = Math.min(c1, c2) + 1;
      const maxC = Math.max(c1, c2);
      for (let c = minC; c < maxC; c++) {
        if (getPieceAt(board, r1, c)) cnt++;
      }
    } else if (c1 === c2) {
      const minR = Math.min(r1, r2) + 1;
      const maxR = Math.max(r1, r2);
      for (let r = minR; r < maxR; r++) {
        if (getPieceAt(board, r, c1)) cnt++;
      }
    }
    return cnt;
  }

  function isKingInCheck(board, targetColor) {
    const king = findKing(board, targetColor);
    if (!king) return false;
    const opp = targetColor === 'red' ? 'black' : 'red';
    for (let r = 0; r < board.length; r++) {
      for (let c = 0; c < (board[r] ? board[r].length : 0); c++) {
        const p = getPieceAt(board, r, c);
        if (!p || p.color !== opp) continue;
        const dr = king.r - r;
        const dc = king.c - c;
        const adr = Math.abs(dr);
        const adc = Math.abs(dc);
        if (p.type === 'chariot') {
          if ((r === king.r || c === king.c) && countPiecesBetween(board, r, c, king.r, king.c) === 0) return true;
        } else if (p.type === 'cannon') {
          if ((r === king.r || c === king.c) && countPiecesBetween(board, r, c, king.r, king.c) === 1) return true;
        } else if (p.type === 'horse') {
          if (adr === 2 && adc === 1) {
            if (!getPieceAt(board, r + (dr > 0 ? 1 : -1), c)) return true;
          } else if (adr === 1 && adc === 2) {
            if (!getPieceAt(board, r, c + (dc > 0 ? 1 : -1))) return true;
          }
        } else if (p.type === 'soldier') {
          if (opp === 'red') {
            if ((dr === -1 && dc === 0) || (r <= 4 && dr === 0 && adc === 1)) return true;
          } else {
            if ((dr === 1 && dc === 0) || (r >= 5 && dr === 0 && adc === 1)) return true;
          }
        } else if (p.type === 'king') {
          if (c === king.c && countPiecesBetween(board, r, c, king.r, king.c) === 0) return true;
        }
      }
    }
    return false;
  }

  function analyzeXiangqiMove(boardBefore, boardAfter, move, prevEval, currEval) {
    let label = '';
    let detail = '';
    let severity = 'normal';

    const fromRow = Number(move.fromRow);
    const fromCol = Number(move.fromCol);
    const toRow = Number(move.toRow);
    const toCol = Number(move.toCol);

    const movedPiece =
      normalizePiece(move.piece) ||
      (Array.isArray(boardAfter) ? getPieceAt(boardAfter, toRow, toCol) : null) ||
      (Array.isArray(boardBefore) ? getPieceAt(boardBefore, fromRow, fromCol) : null);
    const pieceColor = movedPiece ? movedPiece.color : (move.pieceColor || move.toColor || null);
    const pieceType = movedPiece ? movedPiece.type : (move.pieceType || null);

    // 吃子
    let capturedPiece = normalizePiece(move.captured);
    if (!capturedPiece && Array.isArray(boardBefore) && isFiniteNum(toRow) && isFiniteNum(toCol)) {
      const targetBefore = getPieceAt(boardBefore, toRow, toCol);
      if (targetBefore && (!pieceColor || targetBefore.color !== pieceColor)) {
        capturedPiece = targetBefore;
      }
    }
    if (capturedPiece) {
      label = XIANGQI_LABELS.CHE_ZI;
      detail = '吃' + (XIANGQI_PIECE_NAMES[capturedPiece.type] || '子');
    }

    // 将军 / 绝杀
    if (Array.isArray(boardAfter) && pieceColor) {
      const oppColor = pieceColor === 'red' ? 'black' : 'red';
      if (isKingInCheck(boardAfter, oppColor)) {
        label = XIANGQI_LABELS.JIANG_JUN;
        severity = 'good';
        if (move.isCheckmate) {
          label = XIANGQI_LABELS.JUE_SHA;
          severity = 'critical';
        }
      } else if (!findKing(boardAfter, oppColor)) {
        label = XIANGQI_LABELS.JUE_SHA;
        severity = 'critical';
      }
    }

    // 开局/常见招法
    if (!label && pieceType) {
      if (pieceType === 'cannon' && toCol === 4 && (fromRow === 7 || fromRow === 2)) {
        label = XIANGQI_LABELS.ZHONG_PAO;
      } else if (pieceType === 'horse' && (toCol === 2 || toCol === 6) && ((pieceColor === 'red' && fromRow === 9 && toRow === 7) || (pieceColor === 'black' && fromRow === 0 && toRow === 2))) {
        label = XIANGQI_LABELS.PING_FENG_MA;
      } else if (pieceType === 'elephant' && Math.abs(toRow - fromRow) === 2) {
        label = XIANGQI_LABELS.FEI_XIANG;
      } else if (pieceType === 'soldier' && fromRow !== toRow) {
        label = XIANGQI_LABELS.TING_BING;
      }
    }

    // 仅在真实 Pikafish eval 均非空时叠加评分剧变/恶手提示（0-100 胜率百分比口径）
    if (hasRealEvalPair(prevEval, currEval)) {
      const diff = currEval - prevEval;
      if (Math.abs(diff) >= 25) {
        severity = 'critical';
        detail = detail ? detail + ' / 评分剧变' : '评分剧变';
      } else if (diff <= -15) {
        severity = 'blunder';
        const tip = '恶手(胜率跌' + Math.abs(Math.round(diff)) + '%)';
        detail = detail ? detail + ' / ' + tip : tip;
      } else if (diff <= -7) {
        severity = 'doubtful';
        detail = detail ? detail + ' / 疑问手' : '疑问手';
      }
    }

    if (!label) label = '走棋';
    return { label, detail, severity };
  }

  return {
    describeMoveHint,
    GO_LABELS,
    GOMOKU_LABELS,
    XIANGQI_LABELS
  };
});
