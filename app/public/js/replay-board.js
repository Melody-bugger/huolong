/**
 * 三棋（围棋/五子棋/象棋）复盘辅助与导出模块（Stage 95 从 replay.js 原样搬移）
 * 包含 SGF/TXT 导出、棋盘初始布局与提子/合法性判定、AI 候选点归一化与文案格式化。
 * 加载顺序：replay-board.js -> replay-huolong.js -> replay.js
 */
(function () {
  'use strict';
  const GO_COLS = 'ABCDEFGHJKLMNOPQRST';
  const GOMOKU_COLS = 'ABCDEFGHIJKLMNO';
  const CN_NUMS = ['九', '八', '七', '六', '五', '四', '三', '二', '一'];
  const XIANGQI_CHARS = {
    1: '俥', 2: '傌', 3: '相', 4: '仕', 5: '帥', 6: '炮', 7: '兵',
    8: '車', 9: '馬', 10: '象', 11: '士', 12: '將', 13: '砲', 14: '卒'
  };

  function cloneBoard(board) {
    return board.map(row => row.slice());
  }
  function createEmptyBoard(rows, cols) {
    return Array.from({ length: rows }, () => Array(cols).fill(0));
  }
  function toFiniteNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  function normalizeEngineScore(raw) {
    const n = toFiniteNumber(raw);
    if (n === null) return null;
    if (n >= 0 && n <= 1) return Math.round(n * 1000) / 10;
    return Math.round(n * 10) / 10;
  }

  function normalizeGomokuPv(rawPv) {
    if (!Array.isArray(rawPv)) return [];
    const out = [];
    for (let i = 0; i < rawPv.length && out.length < 6; i++) {
      const item = rawPv[i];
      if (!item) continue;
      if (typeof item === 'object') {
        const row = Number(item.row);
        const col = Number(item.col);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) continue;
        out.push({ row, col, label: typeof item.label === 'string' ? item.label : '' });
      } else if (typeof item === 'string') {
        const m = /^([a-oA-O])(\d{1,2})$/.exec(item.trim());
        if (!m) continue;
        const col = m[1].toLowerCase().charCodeAt(0) - 97;
        const num = parseInt(m[2], 10);
        if (num < 1 || num > 15 || col < 0 || col > 14) continue;
        out.push({ row: 15 - num, col, label: item.toUpperCase() });
      }
    }
    return out;
  }

  function normalizeReplayXiangqiPoint(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const row = Number(raw.row);
    const col = Number(raw.col);
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 9 || col < 0 || col > 8) return null;
    return { row, col };
  }

  function normalizeReplayXiangqiPv(rawPv, fallbackFrom, fallbackTo) {
    const out = [];
    if (Array.isArray(rawPv)) {
      for (let i = 0; i < rawPv.length && out.length < 6; i++) {
        const m = rawPv[i];
        if (!m || typeof m !== 'object') continue;
        const from = normalizeReplayXiangqiPoint(m.from);
        const to = normalizeReplayXiangqiPoint(m.to);
        if (!from || !to) continue;
        out.push({ from, to, uci: typeof m.uci === 'string' ? m.uci : '' });
      }
    }
    if (!out.length && fallbackFrom && fallbackTo) {
      out.push({ from: fallbackFrom, to: fallbackTo, uci: '' });
    }
    return out;
  }

  function normalizeReplayCandidates(data) {
    const raw = data && Array.isArray(data.candidates) ? data.candidates : [];
    if (gameType === 'gomoku') {
      return raw.filter((c) => {
        if (!c) return false;
        const row = Number(c.row);
        const col = Number(c.col);
        return Number.isInteger(row) && Number.isInteger(col) && row >= 0 && row < 15 && col >= 0 && col < 15;
      }).map((c) => ({
        row: Number(c.row),
        col: Number(c.col),
        winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
        score: normalizeEngineScore(c.score),
        pv: normalizeGomokuPv(c.pv)
      }));
    }
    if (gameType === 'xiangqi') {
      const out = [];
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if (!c) continue;
        const from = normalizeReplayXiangqiPoint(c.from);
        const to = normalizeReplayXiangqiPoint(c.to);
        if (!from || !to) continue;
        out.push({
          from,
          to,
          uci: typeof c.uci === 'string' ? c.uci : '',
          winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
          score: normalizeEngineScore(c.score),
          pv: normalizeReplayXiangqiPv(c.pv, from, to)
        });
      }
      return out;
    }
    return raw.filter((c) => {
      if (!c) return false;
      const row = Number(c.row);
      const col = Number(c.col);
      return Number.isInteger(row) && Number.isInteger(col) && row >= 0 && row < 19 && col >= 0 && col < 19;
    }).map((c) => ({
      row: Number(c.row),
      col: Number(c.col),
      gtp: typeof c.gtp === 'string' ? c.gtp : '',
      winratePct: typeof c.winratePct === 'number' && Number.isFinite(c.winratePct) ? c.winratePct : null,
      scoreLead: typeof c.scoreLead === 'number' && Number.isFinite(c.scoreLead) ? c.scoreLead : null,
      pv: Array.isArray(c.pv) ? c.pv.filter((s) => typeof s === 'string') : []
    }));
  }


  function formatCandidateScoreText(scoreLead) {
    const n = toFiniteNumber(scoreLead);
    if (n === null) return '';
    if (n > 0) return `+${n.toFixed(1)}`;
    if (n < 0) return n.toFixed(1);
    return '0.0';
  }

  function drawReplayCandidateText(text, x, y, size) {
    ctx.font = `bold ${size}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.68)';
    ctx.lineWidth = Math.max(2, size * 0.26);
    ctx.strokeText(text, x, y);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, x, y);
  }

  function formatGomokuAdvantage(score) {
    if (!score || typeof score !== 'object') return '';
    const v = Number(score.value);
    if (!Number.isFinite(v)) return '';
    if (score.type === 'mate') return `杀${Math.abs(v)}`;
    if (score.type === 'cp') {
      const pawn = v / 100;
      return `${pawn >= 0 ? '+' : '-'}${Math.abs(pawn).toFixed(1)}`;
    }
    return '';
  }


  function createXiangqiInitialBoard() {
    return [
      [8, 9, 10, 11, 12, 11, 10, 9, 8],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 13, 0, 0, 0, 0, 0, 13, 0],
      [14, 0, 14, 0, 14, 0, 14, 0, 14],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [7, 0, 7, 0, 7, 0, 7, 0, 7],
      [0, 6, 0, 0, 0, 0, 0, 6, 0],
      [0, 0, 0, 0, 0, 0, 0, 0, 0],
      [1, 2, 3, 4, 5, 4, 3, 2, 1]
    ];
  }

  // ===================== 围棋提子算法 =====================
  function getGoGroup(board, startR, startC, size) {
    const color = board[startR][startC];
    const visited = new Set();
    const stones = [];
    const liberties = new Set();
    const stack = [[startR, startC]];
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];

    while (stack.length) {
      const [r, c] = stack.pop();
      const key = `${r},${c}`;
      if (visited.has(key)) continue;
      visited.add(key);
      stones.push([r, c]);

      for (let i = 0; i < 4; i++) {
        const nr = r + dirs[i][0];
        const nc = c + dirs[i][1];
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
        const v = board[nr][nc];
        if (v === 0) {
          liberties.add(`${nr},${nc}`);
        } else if (v === color && !visited.has(`${nr},${nc}`)) {
          stack.push([nr, nc]);
        }
      }
    }
    return { stones, liberties: liberties.size };
  }


  function goCoordText(row, col) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 18 || col < 0 || col > 18) return '';
    return `${GO_COLS[col]}${19 - row}`;
  }

  function placeGoStone(board, numbers, row, col, color, num) {
    const size = 19;
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= size || col < 0 || col >= size) return null;
    if (!board || board[row][col] !== 0) return null;
    const nextBoard = cloneBoard(board);
    const nextNumbers = numbers ? cloneBoard(numbers) : createEmptyBoard(size, size);
    nextBoard[row][col] = color;
    nextNumbers[row][col] = num;
    const opp = color === 1 ? 2 : 1;
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    let captured = 0;
    for (let i = 0; i < 4; i++) {
      const nr = row + dirs[i][0];
      const nc = col + dirs[i][1];
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
      if (nextBoard[nr][nc] === opp) {
        const g = getGoGroup(nextBoard, nr, nc, size);
        if (g.liberties === 0) {
          g.stones.forEach(([sr, sc]) => {
            nextBoard[sr][sc] = 0;
            nextNumbers[sr][sc] = 0;
          });
          captured += g.stones.length;
        }
      }
    }
    const selfG = getGoGroup(nextBoard, row, col, size);
    if (selfG.liberties === 0) return null;
    return { board: nextBoard, numbers: nextNumbers, captured };
  }

  function xiangqiPieceSide(piece) {
    if (!Number.isInteger(piece)) return 0;
    if (piece >= 1 && piece <= 7) return 1;
    if (piece >= 8 && piece <= 14) return 2;
    return 0;
  }

  function countXiangqiBetween(board, r1, c1, r2, c2) {
    let count = 0;
    if (r1 === r2) {
      const step = c2 > c1 ? 1 : -1;
      for (let c = c1 + step; c !== c2; c += step) {
        if (board[r1][c] !== 0) count++;
      }
      return count;
    }
    if (c1 === c2) {
      const step = r2 > r1 ? 1 : -1;
      for (let r = r1 + step; r !== r2; r += step) {
        if (board[r][c1] !== 0) count++;
      }
      return count;
    }
    return -1;
  }

  function isValidXiangqiTrialMove(board, fr, fc, tr, tc) {
    if (!Array.isArray(board) || !board[fr] || !board[tr]) return false;
    const piece = board[fr][fc];
    const target = board[tr][tc];
    if (!piece) return false;
    const side = xiangqiPieceSide(piece);
    if (!side) return false;
    if (target && xiangqiPieceSide(target) === side) return false;
    if (fr === tr && fc === tc) return false;
    const dr = tr - fr;
    const dc = tc - fc;
    const adr = Math.abs(dr);
    const adc = Math.abs(dc);
    const kind = piece <= 7 ? piece : piece - 7;
    if (kind === 1) {
      if (dr !== 0 && dc !== 0) return false;
      return countXiangqiBetween(board, fr, fc, tr, tc) === 0;
    }
    if (kind === 2) {
      if (!((adr === 2 && adc === 1) || (adr === 1 && adc === 2))) return false;
      if (adr === 2) return board[fr + dr / 2][fc] === 0;
      return board[fr][fc + dc / 2] === 0;
    }
    if (kind === 3) {
      if (adr !== 2 || adc !== 2) return false;
      if (board[fr + dr / 2][fc + dc / 2] !== 0) return false;
      if (side === 1 && tr < 5) return false;
      if (side === 2 && tr > 4) return false;
      return true;
    }
    if (kind === 4) {
      if (adr !== 1 || adc !== 1) return false;
      if (tc < 3 || tc > 5) return false;
      if (side === 1 && (tr < 7 || tr > 9)) return false;
      if (side === 2 && (tr < 0 || tr > 2)) return false;
      return true;
    }
    if (kind === 5) {
      const inPalace = tc >= 3 && tc <= 5 && ((side === 1 && tr >= 7 && tr <= 9) || (side === 2 && tr >= 0 && tr <= 2));
      if (!inPalace) return false;
      if (adr + adc === 1) return true;
      if (fc === tc && target && (target === 5 || target === 12)) {
        return countXiangqiBetween(board, fr, fc, tr, tc) === 0;
      }
      return false;
    }
    if (kind === 6) {
      if (dr !== 0 && dc !== 0) return false;
      const between = countXiangqiBetween(board, fr, fc, tr, tc);
      if (target === 0) return between === 0;
      return between === 1;
    }
    if (kind === 7) {
      if (side === 1) {
        if (dr === -1 && dc === 0) return true;
        if (fr <= 4 && dr === 0 && adc === 1) return true;
        return false;
      }
      if (dr === 1 && dc === 0) return true;
      if (fr >= 5 && dr === 0 && adc === 1) return true;
      return false;
    }
    return false;
  }


  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function formatDateOnly(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function playerNameBySide(match, position) {
    const list = Array.isArray(match && match.players) ? match.players : [];
    const found = list.find((p) => p && typeof p === 'object' && p.position === position);
    if (found && found.name) return String(found.name);
    const fallback = list[position === 'black' || position === 'red' ? 0 : 1];
    if (typeof fallback === 'string') return fallback;
    if (fallback && fallback.name) return String(fallback.name);
    return position === 'red' ? '红方' : (position === 'black' ? '黑方' : '白方');
  }

  function replayResultText(match) {
    if (!match || match.winner == null) return '已结束';
    if (match.winner === 'draw' || match.winner === 'draw_agreed') return '和棋';
    return `${match.winner} 胜`;
  }

  function sgfEscape(value) {
    return String(value == null ? '' : value)
      .replace(/[\r\n]+/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/]/g, '\\]');
  }

  function sgfCoord(row, col) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 18 || col < 0 || col > 18) return null;
    return String.fromCharCode(97 + col) + String.fromCharCode(97 + row);
  }

  function buildSgfText(match, rawMoves) {
    const black = playerNameBySide(match, 'black');
    const white = playerNameBySide(match, 'white');
    let re = '?';
    if (match && match.winner === 'draw') re = '0';
    else if (match && match.winner && String(match.winner) === black) re = 'B+';
    else if (match && match.winner && String(match.winner) === white) re = 'W+';
    let body = '';
    let idx = 0;
    for (const raw of Array.isArray(rawMoves) ? rawMoves : []) {
      if (!raw || typeof raw !== 'object') continue;
      const rawColor = raw.color ?? (Array.isArray(raw) ? raw[2] : undefined);
      const isBlack = rawColor === 1 || rawColor === 'black' || (rawColor == null && idx % 2 === 0);
      const tag = isBlack ? 'B' : 'W';
      const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
      const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
      const isPass = !!raw.pass || row < 0 || col < 0;
      let coord = '';
      if (!isPass) {
        coord = sgfCoord(row, col);
        if (coord === null) {
          idx += 1;
          continue;
        }
      }
      body += `;${tag}[${coord}]`;
      idx += 1;
    }
    const date = match && match.endedAt ? `DT[${sgfEscape(formatDateOnly(match.endedAt).slice(0, 10))}]` : '';
    return `(;GM[1]FF[4]SZ[19]PB[${sgfEscape(black)}]PW[${sgfEscape(white)}]RE[${sgfEscape(re)}]${date}${body})`;
  }

  function gomokuCoordText(row, col) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) return '';
    return `${GOMOKU_COLS[col]}${15 - row}`;
  }

  function buildGomokuText(match, rawMoves) {
    const black = playerNameBySide(match, 'black');
    const white = playerNameBySide(match, 'white');
    const lines = [
      `五子棋棋谱 · 房间 #${match && match.roomId != null ? match.roomId : '-'}`,
      `黑方：${black}`,
      `白方：${white}`,
      `日期：${formatDateOnly(match && match.endedAt)}`,
      `结果：${replayResultText(match)}`,
      `总手数：${Array.isArray(rawMoves) ? rawMoves.length : 0}`,
      ''
    ];
    const rows = [];
    let idx = 0;
    for (const raw of Array.isArray(rawMoves) ? rawMoves : []) {
      if (!raw || typeof raw !== 'object') continue;
      const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
      const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
      const isBlack = raw.color === 1 || raw.color === 'black' || (raw.color == null && idx % 2 === 0);
      const side = isBlack ? '黑' : '白';
      const coord = gomokuCoordText(row, col) || `(${row + 1},${col + 1})`;
      rows.push(`${idx + 1}. ${side} ${coord}`);
      idx += 1;
    }
    for (let i = 0; i < rows.length; i += 2) {
      lines.push(rows.slice(i, i + 2).join('  '));
    }
    return `${lines.join('\n')}\n`;
  }

  function xqMoveText(move, isRed) {
    const { fromRow, fromCol, toRow, toCol, piece, captured } = move;
    const side = isRed ? '红' : '黑';
    const pieceName = XIANGQI_CHARS[Number(piece)] || '';
    const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
    const fromLine = isRed ? 9 - fromCol : fromCol + 1;
    const toLine = isRed ? 9 - toCol : toCol + 1;
    const step = Math.abs(toRow - fromRow);
    const dirCh = toRow === fromRow ? '平' : (isRed ? (toRow < fromRow ? '进' : '退') : (toRow > fromRow ? '进' : '退'));
    const lineName = (n) => (isRed ? cn[n - 1] : String(n));
    const straight = ['车', '俥', '車', '砲', '炮', '兵', '卒', '帅', '帥', '将', '將'].includes(pieceName);
    const tail = dirCh === '平' ? lineName(toLine) : (straight ? lineName(step) : lineName(toLine));
    if (!pieceName || !fromLine || !tail) {
      return `${side} (${fromRow},${fromCol})→(${toRow},${toCol})`;
    }
    const cap = captured ? `（吃${XIANGQI_CHARS[Number(captured)] || '子'}）` : '';
    return `${side}${pieceName}${lineName(fromLine)}${dirCh}${tail}${cap}`;
  }

  function buildXiangqiText(match, rawMoves) {
    const red = playerNameBySide(match, 'red');
    const black = playerNameBySide(match, 'black');
    const lines = [
      `中国象棋棋谱 · 房间 #${match && match.roomId != null ? match.roomId : '-'}`,
      `红方：${red}  vs  黑方：${black}`,
      `日期：${formatDateOnly(match && match.endedAt)}`,
      `结果：${replayResultText(match)}`,
      `总步数：${Array.isArray(rawMoves) ? rawMoves.length : 0}`,
      ''
    ];
    const board = createXiangqiInitialBoard();
    let idx = 0;
    let turn = 1;
    let line = '';
    for (const raw of Array.isArray(rawMoves) ? rawMoves : []) {
      if (!raw || typeof raw !== 'object') continue;
      const fromRow = Number(raw.fromRow ?? (raw.from && raw.from.row) ?? (Array.isArray(raw) ? raw[0] : NaN));
      const fromCol = Number(raw.fromCol ?? (raw.from && raw.from.col) ?? (Array.isArray(raw) ? raw[1] : NaN));
      const toRow = Number(raw.toRow ?? (raw.to && raw.to.row) ?? (Array.isArray(raw) ? raw[2] : NaN));
      const toCol = Number(raw.toCol ?? (raw.to && raw.to.col) ?? (Array.isArray(raw) ? raw[3] : NaN));
      if (![fromRow, fromCol, toRow, toCol].every(Number.isFinite)) continue;
      if (fromRow < 0 || fromRow > 9 || fromCol < 0 || fromCol > 8 || toRow < 0 || toRow > 9 || toCol < 0 || toCol > 8) continue;
      const piece = board[fromRow][fromCol];
      const captured = board[toRow][toCol];
      board[toRow][toCol] = piece;
      board[fromRow][fromCol] = 0;
      const rawColor = raw.color ?? (Array.isArray(raw) ? raw[4] : undefined);
      const isRed = rawColor === 1 || rawColor === 'red' || (rawColor == null && (piece ? piece <= 7 : idx % 2 === 0));
      const txt = xqMoveText({ fromRow, fromCol, toRow, toCol, piece, captured }, isRed);
      if (!txt) continue;
      idx += 1;
      if (idx % 2 === 1) {
        line = `${turn}. ${txt}`;
      } else {
        line += `   ${txt}`;
        lines.push(line);
        line = '';
        turn += 1;
      }
    }
    if (line) lines.push(line);
    return `${lines.join('\n')}\n`;
  }

  function sanitizeId(raw) {
    return String(raw == null ? '' : raw).replace(/[^a-zA-Z0-9_-]/g, '_') || 'unknown';
  }

  function downloadText(filename, text, mime) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }


  window.ReplayBoard = {
    pad2,
    formatDateOnly,
    playerNameBySide,
    replayResultText,
    sgfEscape,
    sgfCoord,
    buildSgfText,
    gomokuCoordText,
    buildGomokuText,
    xqMoveText,
    buildXiangqiText,
    sanitizeId,
    downloadText,
    goCoordText,
    placeGoStone,
    xiangqiPieceSide,
    countXiangqiBetween,
    isValidXiangqiTrialMove,
    createXiangqiInitialBoard,
    getGoGroup,
    formatCandidateScoreText,
    drawReplayCandidateText,
    formatGomokuAdvantage,
    normalizeGomokuPv,
    normalizeReplayXiangqiPoint,
    normalizeReplayXiangqiPv,
    normalizeReplayCandidates
  };
})();
