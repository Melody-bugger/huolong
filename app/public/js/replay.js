/**
 * 独立棋谱复盘回放逻辑（五子棋 15x15 / 围棋 19x19 含提子 / 中国象棋 9x10 含翻转）
 * 阶段 84：接入 BoardVisuals（HiDPI / 4 套棋盘主题 / 坐标刻度 / 象棋花标与 wood·contrast 双风格）+ 纯前端导出棋谱
 */
(function () {
  'use strict';

  const GAME_LABELS = {
    gomoku: '五子棋',
    go: '围棋',
    xiangqi: '中国象棋',
    huolong: '攉龙'
  };

  const XIANGQI_CHARS = {
    1: '俥', 2: '傌', 3: '相', 4: '仕', 5: '帥', 6: '炮', 7: '兵',
    8: '車', 9: '馬', 10: '象', 11: '士', 12: '將', 13: '砲', 14: '卒'
  };
  const GO_COLS = 'ABCDEFGHJKLMNOPQRST';
  const GOMOKU_COLS = 'ABCDEFGHIJKLMNO';
  const CN_NUMS = ['九', '八', '七', '六', '五', '四', '三', '二', '一'];
  const BOARD_GAMES = ['gomoku', 'go', 'xiangqi'];

  let matchData = null;
  let gameType = '';
  let moves = [];
  let snapshots = []; // 预推演每一步快照，切步 O(1) 无卡顿
  let currentStep = 0;
  let playingTimer = null;
  let playSpeedMs = 800;
  let showMoveNumbers = true;
  let flippedXiangqi = false;

  let canvas = null;
  let ctx = null;

  function esc(str) {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function applyUserTheme() {
    if (typeof applySiteTheme === 'function') {
      applySiteTheme();
      return;
    }
    try {
      const u = typeof getSiteUser === 'function' ? getSiteUser() : null;
      const mode = (u && u.theme) ? String(u.theme).toLowerCase() : 'dark';
      const valid = ['dark', 'light', 'eye', 'yellow'].includes(mode) ? mode : 'dark';
      document.documentElement.setAttribute('data-theme', valid);
      if (document.body) document.body.setAttribute('data-theme', valid);
    } catch (_) {}
  }

  function formatDateTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function cloneBoard(board) {
    return board.map(row => row.slice());
  }

  function createEmptyBoard(rows, cols) {
    return Array.from({ length: rows }, () => new Array(cols).fill(0));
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

  function buildSnapshots() {
    snapshots = [];

    if (gameType === 'gomoku') {
      const size = 15;
      const board = createEmptyBoard(size, size);
      const numbers = createEmptyBoard(size, size);
      snapshots.push({ board: cloneBoard(board), numbers: cloneBoard(numbers), lastMove: null, note: '初始空盘' });
      moves.forEach((raw, idx) => {
        const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
        const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
        const color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined)) || ((idx % 2 === 0) ? 1 : 2);
        if (row >= 0 && row < size && col >= 0 && col < size) {
          board[row][col] = color;
          numbers[row][col] = idx + 1;
        }
        const side = color === 1 ? '黑棋' : '白棋';
        snapshots.push({
          board: cloneBoard(board),
          numbers: cloneBoard(numbers),
          lastMove: { row, col, color },
          note: `第 ${idx + 1} 手 · ${side} (${row + 1}, ${col + 1})`
        });
      });
      return;
    }

    if (gameType === 'go') {
      const size = 19;
      const board = createEmptyBoard(size, size);
      const numbers = createEmptyBoard(size, size);
      snapshots.push({ board: cloneBoard(board), numbers: cloneBoard(numbers), lastMove: null, note: '初始空盘' });

      const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      moves.forEach((raw, idx) => {
        const color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined)) || ((idx % 2 === 0) ? 1 : 2);
        const side = color === 1 ? '黑棋' : '白棋';
        const isPass = !!raw.pass || (Array.isArray(raw) && (Number(raw[0]) < 0 || Number(raw[1]) < 0));
        if (isPass) {
          snapshots.push({
            board: cloneBoard(board),
            numbers: cloneBoard(numbers),
            lastMove: { pass: true, color },
            note: `第 ${idx + 1} 手 · ${side} 弃权 (Pass)`
          });
          return;
        }
        const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
        const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
        let capturedCount = 0;
        if (row >= 0 && row < size && col >= 0 && col < size) {
          board[row][col] = color;
          numbers[row][col] = idx + 1;
          const opp = color === 1 ? 2 : 1;
          for (let i = 0; i < 4; i++) {
            const nr = row + dirs[i][0];
            const nc = col + dirs[i][1];
            if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
            if (board[nr][nc] === opp) {
              const g = getGoGroup(board, nr, nc, size);
              if (g.liberties === 0) {
                g.stones.forEach(([sr, sc]) => {
                  board[sr][sc] = 0;
                  numbers[sr][sc] = 0;
                  capturedCount++;
                });
              }
            }
          }
          // 防自杀棋残留在异常谱中
          const selfG = getGoGroup(board, row, col, size);
          if (selfG.liberties === 0) {
            selfG.stones.forEach(([sr, sc]) => {
              board[sr][sc] = 0;
              numbers[sr][sc] = 0;
            });
          }
        }
        const capTip = capturedCount > 0 ? ` · 提子 ${capturedCount} 枚` : '';
        snapshots.push({
          board: cloneBoard(board),
          numbers: cloneBoard(numbers),
          lastMove: { row, col, color, capturedCount },
          note: `第 ${idx + 1} 手 · ${side} (${row + 1}, ${col + 1})${capTip}`
        });
      });
      return;
    }

    if (gameType === 'xiangqi') {
      const board = createXiangqiInitialBoard();
      snapshots.push({ board: cloneBoard(board), lastMove: null, note: '初始布阵（红方先手）' });
      moves.forEach((raw, idx) => {
        const fromRow = Number(raw.fromRow ?? (raw.from && raw.from.row) ?? (Array.isArray(raw) ? raw[0] : NaN));
        const fromCol = Number(raw.fromCol ?? (raw.from && raw.from.col) ?? (Array.isArray(raw) ? raw[1] : NaN));
        const toRow = Number(raw.toRow ?? (raw.to && raw.to.row) ?? (Array.isArray(raw) ? raw[2] : NaN));
        const toCol = Number(raw.toCol ?? (raw.to && raw.to.col) ?? (Array.isArray(raw) ? raw[3] : NaN));
        let piece = 0;
        let captured = 0;
        if (
          Number.isFinite(fromRow) && Number.isFinite(fromCol) &&
          Number.isFinite(toRow) && Number.isFinite(toCol) &&
          fromRow >= 0 && fromRow < 10 && fromCol >= 0 && fromCol < 9 &&
          toRow >= 0 && toRow < 10 && toCol >= 0 && toCol < 9
        ) {
          piece = board[fromRow][fromCol];
          captured = board[toRow][toCol];
          board[toRow][toCol] = piece;
          board[fromRow][fromCol] = 0;
        }
        const side = piece ? (piece <= 7 ? '红方' : '黑方') : ((idx % 2 === 0) ? '红方' : '黑方');
        const pChar = XIANGQI_CHARS[piece] || '';
        const capText = captured ? ` 吃${XIANGQI_CHARS[captured] || '子'}` : '';
        snapshots.push({
          board: cloneBoard(board),
          lastMove: { fromRow, fromCol, toRow, toCol, piece, captured },
          note: `第 ${idx + 1} 步 · ${side}${pChar}${capText}`
        });
      });
    }
  }

  // ===================== 棋盘绘制（接入 BoardVisuals 公共视觉） =====================
  function getBoardPrefs(game) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.getPrefs === 'function') {
      return BoardVisuals.getPrefs(game);
    }
    return { theme: 'kaya', showCoords: game === 'go', showHover: true, pieceStyle: 'wood' };
  }

  function currentBoardTheme(game) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.getTheme === 'function') {
      const prefs = getBoardPrefs(game);
      return BoardVisuals.getTheme(prefs.theme);
    }
    return { id: 'kaya', from: '#e6c882', to: '#d8b263', line: '#3e2f1c', coord: '#5a452a', wood: true, grain: 0.045, grainColor: '#7a5a2c' };
  }

  function setupCanvas(logicalW, logicalH) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.setupHiDpiCanvas === 'function') {
      BoardVisuals.setupHiDpiCanvas(canvas, ctx, logicalW, logicalH);
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(logicalW * dpr);
    canvas.height = Math.round(logicalH * dpr);
    canvas.style.width = `${logicalW}px`;
    canvas.style.height = `${logicalH}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function paintBoardBackground(w, h, theme) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawBoardBackground === 'function') {
      BoardVisuals.drawBoardBackground(ctx, w, h, theme);
      return;
    }
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, theme.from);
    bg.addColorStop(1, theme.to);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
  }

  function drawStone(x, y, radius, color, alpha) {
    ctx.save();
    if (alpha !== undefined) ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.beginPath();
    ctx.arc(x + 1.6, y + 2.4, radius + 0.4, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
    if (color === 1) {
      grad.addColorStop(0, '#5c6066');
      grad.addColorStop(0.55, '#23262b');
      grad.addColorStop(1, '#0a0b0d');
    } else {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.6, '#f1f1ee');
      grad.addColorStop(1, '#cfcfca');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = color === 1 ? 'rgba(0, 0, 0, 0.55)' : 'rgba(70, 62, 50, 0.38)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  function lastMovePalette(theme, onWhite) {
    if (theme.id === 'ink') return onWhite ? '#1e242b' : '#f0f3f6';
    return '#c62828';
  }

  function renderGomokuOrGo(snap, size) {
    const cell = size === 19 ? 34 : 38;
    const pad = cell;
    const total = pad * 2 + cell * (size - 1);
    setupCanvas(total, total);
    const game = size === 19 ? 'go' : 'gomoku';
    const theme = currentBoardTheme(game);
    const prefs = getBoardPrefs(game);
    paintBoardBackground(total, total, theme);

    // 棋盘线
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    for (let i = 0; i < size; i++) {
      const p = pad + i * cell;
      ctx.beginPath();
      ctx.moveTo(pad, p);
      ctx.lineTo(pad + (size - 1) * cell, p);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(p, pad);
      ctx.lineTo(p, pad + (size - 1) * cell);
      ctx.stroke();
    }

    // 外框微加粗
    ctx.lineWidth = 1.8;
    ctx.strokeRect(pad, pad, (size - 1) * cell, (size - 1) * cell);

    // 星位
    const stars = size === 19
      ? [[3, 3], [3, 9], [3, 15], [9, 3], [9, 9], [9, 15], [15, 3], [15, 9], [15, 15]]
      : [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]];
    ctx.fillStyle = theme.line;
    stars.forEach(([r, c]) => {
      ctx.beginPath();
      ctx.arc(pad + c * cell, pad + r * cell, size === 19 ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
    });

    // 坐标刻度（围棋 A-T 跳过 I；行 19-1 / 15-1）
    if (prefs.showCoords) {
      ctx.fillStyle = theme.coord;
      ctx.font = `${size === 19 ? 11 : 10}px "Microsoft YaHei", "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const offset = cell * 0.46;
      const cols = size === 19 ? GO_COLS : GOMOKU_COLS;
      for (let i = 0; i < size; i++) {
        const p = pad + i * cell;
        ctx.fillText(cols[i], p, offset);
        ctx.fillText(cols[i], p, total - offset);
        const num = String(size - i);
        ctx.fillText(num, offset, p);
        ctx.fillText(num, total - offset, p);
      }
    }

    const radius = cell * (size === 19 ? 0.42 : 0.4);
    const board = snap.board;
    const nums = snap.numbers;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const v = board[r][c];
        if (!v) continue;
        const x = pad + c * cell;
        const y = pad + r * cell;
        drawStone(x, y, radius, v);
        if (showMoveNumbers && nums && nums[r][c] > 0) {
          const isLast = snap.lastMove && !snap.lastMove.pass && snap.lastMove.row === r && snap.lastMove.col === c;
          ctx.fillStyle = isLast
            ? (theme.id === 'ink' ? lastMovePalette(theme, v === 2) : '#ff5252')
            : (v === 1 ? '#f5f5f5' : '#1b1b1b');
          ctx.font = `bold ${Math.round(cell * (nums[r][c] >= 100 ? 0.3 : 0.36))}px "Microsoft YaHei", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(nums[r][c]), x, y + 0.5);
        }
      }
    }

    // 最后落子标记
    if (snap.lastMove && !snap.lastMove.pass) {
      const { row, col } = snap.lastMove;
      if (row >= 0 && row < size && col >= 0 && col < size) {
        const x = pad + col * cell;
        const y = pad + row * cell;
        const onWhite = board[row] && board[row][col] === 2;
        const markColor = lastMovePalette(theme, onWhite);
        if (!showMoveNumbers) {
          ctx.fillStyle = markColor;
          ctx.beginPath();
          ctx.arc(x, y, cell * 0.14, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.strokeStyle = markColor;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, radius + 1.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
  }

  function drawXiangqiPositionMarks(theme, padX, padY, cell, mapR, mapC) {
    const points = [
      [2, 1], [2, 7], [7, 1], [7, 7],
      [3, 0], [3, 2], [3, 4], [3, 6], [3, 8],
      [6, 0], [6, 2], [6, 4], [6, 6], [6, 8]
    ];
    const gap = 3;
    const len = 5;
    ctx.save();
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1;
    ctx.lineCap = 'butt';
    for (const [r, c] of points) {
      const dc = mapC(c);
      const x = padX + dc * cell;
      const y = padY + mapR(r) * cell;
      const sx = dc === 0 ? [1] : (dc === 8 ? [-1] : [-1, 1]);
      const sy = [1, -1];
      for (const dx of sx) {
        for (const dy of sy) {
          ctx.beginPath();
          ctx.moveTo(x + dx * gap, y + dy * gap);
          ctx.lineTo(x + dx * (gap + len), y + dy * gap);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(x + dx * gap, y + dy * gap);
          ctx.lineTo(x + dx * gap, y + dy * (gap + len));
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  function drawXiangqiPiece(x, y, piece, cell, prefs) {
    const radius = cell * 0.42;
    const isRed = piece <= 7;
    const contrast = prefs.pieceStyle === 'contrast';
    const RED = '#b82e24';
    const INK = '#1e242b';

    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
    ctx.beginPath();
    ctx.arc(x + 1.5, y + 2.5, radius, 0, Math.PI * 2);
    ctx.fill();

    if (contrast) {
      const g = ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.35, radius * 0.1, x, y, radius);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, '#f4f1ea');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isRed ? RED : INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, radius - 1.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = isRed ? RED : INK;
      ctx.font = `900 ${cell * 0.6}px "Microsoft YaHei", "PingFang SC", "SimHei", sans-serif`;
    } else {
      const g = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
      g.addColorStop(0, '#fdf1d2');
      g.addColorStop(0.55, '#f0dcae');
      g.addColorStop(1, '#d6b57a');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(92, 66, 34, 0.62)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = isRed ? 'rgba(184, 46, 36, 0.72)' : 'rgba(30, 36, 43, 0.62)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = isRed ? RED : INK;
      ctx.font = `bold ${cell * 0.52}px "KaiTi", "STKaiti", "Microsoft YaHei", serif`;
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(XIANGQI_CHARS[piece] || '', x, y + 1);
    ctx.restore();
  }

  function renderXiangqi(snap) {
    const cols = 9;
    const rows = 10;
    const cell = 56;
    const padX = cell;
    const padY = cell;
    const w = padX * 2 + cell * (cols - 1);
    const h = padY * 2 + cell * (rows - 1);
    setupCanvas(w, h);
    const theme = currentBoardTheme('xiangqi');
    const prefs = getBoardPrefs('xiangqi');
    paintBoardBackground(w, h, theme);

    const mapR = r => (flippedXiangqi ? (rows - 1 - r) : r);
    const mapC = c => (flippedXiangqi ? (cols - 1 - c) : c);

    // 棋盘网格
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 1.2;
    for (let r = 0; r < rows; r++) {
      const y = padY + r * cell;
      ctx.beginPath();
      ctx.moveTo(padX, y);
      ctx.lineTo(padX + (cols - 1) * cell, y);
      ctx.stroke();
    }
    for (let c = 0; c < cols; c++) {
      const x = padX + c * cell;
      if (c === 0 || c === cols - 1) {
        ctx.beginPath();
        ctx.moveTo(x, padY);
        ctx.lineTo(x, padY + (rows - 1) * cell);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(x, padY);
        ctx.lineTo(x, padY + 4 * cell);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, padY + 5 * cell);
        ctx.lineTo(x, padY + (rows - 1) * cell);
        ctx.stroke();
      }
    }

    // 外边框
    ctx.lineWidth = 2;
    ctx.strokeRect(padX, padY, (cols - 1) * cell, (rows - 1) * cell);

    // 九宫米字斜线
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(padX + 3 * cell, padY);
    ctx.lineTo(padX + 5 * cell, padY + 2 * cell);
    ctx.moveTo(padX + 5 * cell, padY);
    ctx.lineTo(padX + 3 * cell, padY + 2 * cell);
    ctx.moveTo(padX + 3 * cell, padY + 7 * cell);
    ctx.lineTo(padX + 5 * cell, padY + 9 * cell);
    ctx.moveTo(padX + 5 * cell, padY + 7 * cell);
    ctx.lineTo(padX + 3 * cell, padY + 9 * cell);
    ctx.stroke();

    // 传统折角花标：4 炮位 + 10 兵/卒位
    drawXiangqiPositionMarks(theme, padX, padY, cell, mapR, mapC);

    // 楚河汉界
    ctx.save();
    ctx.font = `${cell * 0.6}px "KaiTi", "STKaiti", "SimSun", serif`;
    ctx.fillStyle = theme.id === 'ink' ? '#a9b3bf' : (theme.id === 'kaya' ? '#7a4a1e' : theme.coord);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = 0.88;
    const riverY = padY + 4.5 * cell;
    ctx.fillText('楚', padX + 1.5 * cell, riverY);
    ctx.fillText('河', padX + 2.5 * cell, riverY);
    ctx.fillText('汉', padX + 5.5 * cell, riverY);
    ctx.fillText('界', padX + 6.5 * cell, riverY);
    ctx.restore();

    // 坐标刻度（遵循偏好与翻转）
    if (prefs.showCoords) {
      ctx.fillStyle = theme.coord;
      ctx.font = '11px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const padTop = cell * 0.45;
      const padBottom = h - cell * 0.45;
      for (let c = 0; c < cols; c++) {
        const x = padX + mapC(c) * cell;
        ctx.fillText(flippedXiangqi ? CN_NUMS[c] : String(c + 1), x, padTop);
        ctx.fillText(flippedXiangqi ? String(c + 1) : CN_NUMS[c], x, padBottom);
      }
    }

    // 起止点高亮（起：绿，止：金）
    if (snap.lastMove) {
      const { fromRow, fromCol, toRow, toCol } = snap.lastMove;
      if (Number.isFinite(fromRow) && Number.isFinite(fromCol)) {
        const fx = padX + mapC(fromCol) * cell;
        const fy = padY + mapR(fromRow) * cell;
        ctx.save();
        ctx.strokeStyle = '#38d97c';
        ctx.lineWidth = 3;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(fx - cell * 0.44, fy - cell * 0.44, cell * 0.88, cell * 0.88);
        ctx.restore();
      }
      if (Number.isFinite(toRow) && Number.isFinite(toCol)) {
        const tx = padX + mapC(toCol) * cell;
        const ty = padY + mapR(toRow) * cell;
        ctx.save();
        ctx.strokeStyle = '#ffd54f';
        ctx.lineWidth = 3.2;
        ctx.strokeRect(tx - cell * 0.46, ty - cell * 0.46, cell * 0.92, cell * 0.92);
        ctx.restore();
      }
    }

    // 棋子
    const board = snap.board;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const piece = board[r][c];
        if (!piece) continue;
        const x = padX + mapC(c) * cell;
        const y = padY + mapR(r) * cell;
        drawXiangqiPiece(x, y, piece, cell, prefs);
      }
    }
  }

  function renderCurrentStep(playSound) {
    if (!snapshots.length || !ctx) return;
    const idx = Math.max(0, Math.min(snapshots.length - 1, currentStep));
    currentStep = idx;
    const snap = snapshots[idx];

    if (gameType === 'gomoku') renderGomokuOrGo(snap, 15);
    else if (gameType === 'go') renderGomokuOrGo(snap, 19);
    else if (gameType === 'xiangqi') renderXiangqi(snap);

    const banner = document.getElementById('replayStepBanner');
    if (banner) banner.textContent = snap.note || '';

    const slider = document.getElementById('stepSlider');
    const counter = document.getElementById('stepCounter');
    const total = Math.max(0, snapshots.length - 1);
    if (slider) {
      slider.max = String(total);
      slider.value = String(currentStep);
    }
    if (counter) counter.textContent = `${currentStep} / ${total}`;

    const btnFirst = document.getElementById('btnFirst');
    const btnPrev = document.getElementById('btnPrev');
    const btnNext = document.getElementById('btnNext');
    const btnLast = document.getElementById('btnLast');
    if (btnFirst) btnFirst.disabled = currentStep <= 0;
    if (btnPrev) btnPrev.disabled = currentStep <= 0;
    if (btnNext) btnNext.disabled = currentStep >= total;
    if (btnLast) btnLast.disabled = currentStep >= total;

    if (playSound && currentStep > 0 && typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.playMove === 'function') {
      SoundFX.playMove();
    }
  }

  function stopAutoPlay() {
    if (playingTimer) {
      clearInterval(playingTimer);
      playingTimer = null;
    }
    const btnPlay = document.getElementById('btnPlay');
    if (btnPlay) btnPlay.textContent = '▶ 播放';
  }

  function toggleAutoPlay() {
    if (playingTimer) {
      stopAutoPlay();
      return;
    }
    const total = Math.max(0, snapshots.length - 1);
    if (total === 0) return;
    if (currentStep >= total) {
      currentStep = 0;
      renderCurrentStep(false);
    }
    const btnPlay = document.getElementById('btnPlay');
    if (btnPlay) btnPlay.textContent = '⏸ 暂停';
    playingTimer = setInterval(() => {
      if (currentStep >= total) {
        stopAutoPlay();
        return;
      }
      currentStep += 1;
      renderCurrentStep(true);
    }, playSpeedMs);
  }

  function goToStep(step, playSound) {
    stopAutoPlay();
    currentStep = Math.max(0, Math.min(snapshots.length - 1, step));
    renderCurrentStep(playSound);
  }

  function renderMatchHeader(match) {
    const titleEl = document.getElementById('replayTitle');
    const metaEl = document.getElementById('replayMeta');
    const gameLabel = GAME_LABELS[match.game] || match.game || '棋类';
    if (titleEl) {
      titleEl.textContent = `📼 ${gameLabel}棋谱复盘 · 房间 #${match.roomId ?? '-'}`;
    }

    const playersHtml = (Array.isArray(match.players) ? match.players : []).map(p => {
      if (typeof p === 'string') return esc(p);
      if (!p || !p.name) return '';
      const bot = p.isBot ? '🤖' : '';
      const posLabel = p.position === 'black' ? '黑'
        : p.position === 'white' ? '白'
          : p.position === 'red' ? '红' : '';
      return `${posLabel ? `[${posLabel}] ` : ''}${bot}${esc(p.name)}`;
    }).filter(Boolean).join(' vs ');

    const winnerText = match.winner === 'draw' ? '和棋'
      : match.winner ? `${match.winner} 胜` : '已结束';

    if (metaEl) {
      metaEl.innerHTML = `
        <span><b>对阵：</b>${playersHtml || '-'}</span>
        <span><b>结果：</b><span class="replay-winner-text">${esc(winnerText)}</span></span>
        <span><b>总手数：</b>${moves.length} 手</span>
        <span class="meta-dim">结束时间：${esc(formatDateTime(match.endedAt))}</span>`;
    }
  }

  // ===================== 导出棋谱（纯前端 Blob 下载） =====================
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

  function exportReplayRecord() {
    if (!matchData || !BOARD_GAMES.includes(gameType)) {
      if (typeof showNotification === 'function') showNotification('当前对局暂不支持导出棋谱', 'info');
      return;
    }
    const queryId = new URLSearchParams(location.search).get('id');
    const id = sanitizeId(queryId || matchData.id || matchData.roomId);
    if (gameType === 'go') {
      downloadText(`go-replay-${id}.sgf`, buildSgfText(matchData, moves), 'application/x-go-sgf;charset=utf-8');
    } else if (gameType === 'gomoku') {
      downloadText(`gomoku-replay-${id}.txt`, buildGomokuText(matchData, moves), 'text/plain;charset=utf-8');
    } else {
      downloadText(`xiangqi-replay-${id}.txt`, buildXiangqiText(matchData, moves), 'text/plain;charset=utf-8');
    }
    if (typeof showNotification === 'function') showNotification('棋谱已导出', 'success', 2200);
  }

  function setReplayBoardToolsVisible(visible) {
    const host = document.getElementById('replayBoardStyleHost');
    const exportBtn = document.getElementById('exportRecordBtn');
    if (host) host.classList.toggle('hidden', !visible);
    if (exportBtn) exportBtn.classList.toggle('hidden', !visible);
  }

  function mountReplayBoardTools() {
    const supported = BOARD_GAMES.includes(gameType);
    setReplayBoardToolsVisible(supported);
    const host = document.getElementById('replayBoardStyleHost');
    if (supported && host && typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.mountSettingsControl === 'function') {
      BoardVisuals.mountSettingsControl(host, {
        game: gameType,
        onChange: () => renderCurrentStep(false)
      });
    }
  }

  function showError(msg) {
    const emptyEl = document.getElementById('replayEmpty');
    const boardEl = document.getElementById('replayBoard');
    const ctrlEl = document.getElementById('replayControls');
    if (boardEl) boardEl.classList.add('hidden');
    if (ctrlEl) ctrlEl.classList.add('hidden');
    setReplayBoardToolsVisible(false);
    if (emptyEl) {
      emptyEl.classList.remove('hidden');
      emptyEl.textContent = msg;
    }
  }

  async function loadReplay() {
    const params = new URLSearchParams(location.search);
    const id = params.get('id');
    if (!id) {
      showError('缺少对局编号（id），无法加载棋谱。');
      return;
    }

    try {
      const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
      const res = await fetchFn(`/api/records/${encodeURIComponent(id)}/replay`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.ok || !data.match) {
        showError((data && data.message) || '棋谱不存在或暂无权限查看');
        return;
      }

      matchData = data.match;
      gameType = String(matchData.game || '').toLowerCase();
      const rawReplay = matchData.replay;
      if (Array.isArray(rawReplay)) {
        moves = rawReplay;
      } else if (rawReplay && Array.isArray(rawReplay.moves)) {
        moves = rawReplay.moves;
      } else {
        moves = [];
      }

      renderMatchHeader(matchData);

      if (!BOARD_GAMES.includes(gameType)) {
        showError('当前仅支持五子棋、围棋、中国象棋棋谱复盘。');
        return;
      }
      if (!moves.length) {
        showError('该对局暂无步法棋谱记录。');
        return;
      }

      buildSnapshots();

      const emptyEl = document.getElementById('replayEmpty');
      const ctrlEl = document.getElementById('replayControls');
      if (emptyEl) emptyEl.classList.add('hidden');
      if (canvas) canvas.classList.remove('hidden');
      if (ctrlEl) ctrlEl.classList.remove('hidden');

      const btnNum = document.getElementById('btnToggleNumbers');
      const btnFlip = document.getElementById('btnFlipBoard');
      if (btnNum) btnNum.classList.toggle('hidden', gameType === 'xiangqi');
      if (btnFlip) btnFlip.classList.toggle('hidden', gameType !== 'xiangqi');

      mountReplayBoardTools();
      currentStep = snapshots.length - 1; // 默认先展示终局全貌，便于直接复盘或一键回到首手播放
      renderCurrentStep(false);
    } catch (_) {
      showError('网络错误，加载棋谱失败，请稍后重试。');
    }
  }

  window.ReplayExportUtils = {
    buildSgfText,
    buildGomokuText,
    buildXiangqiText,
    sgfCoord,
    sgfEscape
  };

  window.addEventListener('DOMContentLoaded', () => {
    applyUserTheme();
    canvas = document.getElementById('replayBoard');
    ctx = canvas ? canvas.getContext('2d') : null;

    if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.bindToggleButton === 'function') {
      SoundFX.bindToggleButton('soundToggleBtn');
    }

    document.getElementById('replayBackBtn').addEventListener('click', () => {
      if (history.length > 1) history.back();
      else location.href = '/login.html';
    });

    const exportBtn = document.getElementById('exportRecordBtn');
    if (exportBtn) exportBtn.addEventListener('click', exportReplayRecord);

    document.getElementById('btnFirst').addEventListener('click', () => goToStep(0, false));
    document.getElementById('btnPrev').addEventListener('click', () => goToStep(currentStep - 1, true));
    document.getElementById('btnPlay').addEventListener('click', toggleAutoPlay);
    document.getElementById('btnNext').addEventListener('click', () => goToStep(currentStep + 1, true));
    document.getElementById('btnLast').addEventListener('click', () => goToStep(snapshots.length - 1, false));

    document.getElementById('stepSlider').addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      if (Number.isFinite(val)) goToStep(val, false);
    });

    const btnSpeed = document.getElementById('btnSpeed');
    btnSpeed.addEventListener('click', () => {
      playSpeedMs = playSpeedMs === 800 ? 1500 : 800;
      btnSpeed.textContent = playSpeedMs === 800 ? '⚡ 0.8s' : '🐢 1.5s';
      if (playingTimer) {
        stopAutoPlay();
        toggleAutoPlay();
      }
    });

    const btnNum = document.getElementById('btnToggleNumbers');
    btnNum.addEventListener('click', () => {
      showMoveNumbers = !showMoveNumbers;
      btnNum.textContent = showMoveNumbers ? '🔢 手数：开' : '🔢 手数：关';
      btnNum.classList.toggle('active', showMoveNumbers);
      renderCurrentStep(false);
    });

    const btnFlip = document.getElementById('btnFlipBoard');
    btnFlip.addEventListener('click', () => {
      flippedXiangqi = !flippedXiangqi;
      btnFlip.classList.toggle('active', flippedXiangqi);
      renderCurrentStep(false);
    });

    document.addEventListener('keydown', (e) => {
      if (!snapshots.length) return;
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToStep(currentStep - 1, true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToStep(currentStep + 1, true);
      } else if (e.key === ' ') {
        e.preventDefault();
        toggleAutoPlay();
      } else if (e.key === 'Home') {
        e.preventDefault();
        goToStep(0, false);
      } else if (e.key === 'End') {
        e.preventDefault();
        goToStep(snapshots.length - 1, false);
      }
    });

    loadReplay();
  });
})();
