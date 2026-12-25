/**
 * ????????????? replay.js ????????????
 * ??? replay.js ????????????? api.state ???
 */
(function () {
  'use strict';
  function create(api) {
    const state = api.state;
    const { cloneBoard, createEmptyBoard, createXiangqiInitialBoard, getGoGroup, placeGoStone, xiangqiPieceSide, isValidXiangqiTrialMove, xqMoveText, gomokuCoordText, goCoordText, formatCandidateScoreText, drawReplayCandidateText, formatGomokuAdvantage, GO_COLS, GOMOKU_COLS, CN_NUMS, XIANGQI_CHARS, TRIAL_GAMES } = api;
const drawReplayAiCandidates = (...args) => api.drawReplayAiCandidates(...args);
const drawReplayHoveredPv = (...args) => api.drawReplayHoveredPv(...args);
const replayNextColorForSnapshot = (...args) => api.replayNextColorForSnapshot(...args);
const currentReplaySnapshot = (...args) => api.currentReplaySnapshot(...args);
const eventToReplayCell = (...args) => api.eventToReplayCell(...args);
const renderEvalChart = (...args) => api.renderEvalChart(...args);
const getEvalPoints = (...args) => api.getEvalPoints(...args);
const updateReplayAiButton = (...args) => api.updateReplayAiButton(...args);
const scheduleReplayAnalysis = (...args) => api.scheduleReplayAnalysis(...args);
  function buildSnapshots() {
    state.snapshots = [];

    if (state.gameType === 'gomoku') {
      const size = 15;
      const board = createEmptyBoard(size, size);
      const numbers = createEmptyBoard(size, size);
      state.snapshots.push({ board: cloneBoard(board), numbers: cloneBoard(numbers), lastMove: null, note: '初始空盘', moveCount: 0 });
      state.moves.forEach((raw, idx) => {
        const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
        const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
        const color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined)) || ((idx % 2 === 0) ? 1 : 2);
        if (row >= 0 && row < size && col >= 0 && col < size) {
          board[row][col] = color;
          numbers[row][col] = idx + 1;
        }
        const side = color === 1 ? '黑棋' : '白棋';
        state.snapshots.push({
          board: cloneBoard(board),
          numbers: cloneBoard(numbers),
          lastMove: { row, col, color },
          moveCount: idx + 1,
          note: `第 ${idx + 1} 手 · ${side} (${row + 1}, ${col + 1})`
        });
      });
      return;
    }

    if (state.gameType === 'go') {
      const size = 19;
      const board = createEmptyBoard(size, size);
      const numbers = createEmptyBoard(size, size);
      state.snapshots.push({ board: cloneBoard(board), numbers: cloneBoard(numbers), lastMove: null, note: '初始空盘', moveCount: 0 });

      const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      state.moves.forEach((raw, idx) => {
        const color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined)) || ((idx % 2 === 0) ? 1 : 2);
        const side = color === 1 ? '黑棋' : '白棋';
        const isPass = !!raw.pass || (Array.isArray(raw) && (Number(raw[0]) < 0 || Number(raw[1]) < 0));
        if (isPass) {
          state.snapshots.push({
            board: cloneBoard(board),
            numbers: cloneBoard(numbers),
            lastMove: { pass: true, color },
            moveCount: idx + 1,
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
        state.snapshots.push({
          board: cloneBoard(board),
          numbers: cloneBoard(numbers),
          lastMove: { row, col, color, capturedCount },
          moveCount: idx + 1,
          note: `第 ${idx + 1} 手 · ${side} (${row + 1}, ${col + 1})${capTip}`
        });
      });
      return;
    }

    if (state.gameType === 'xiangqi') {
      const board = createXiangqiInitialBoard();
      state.snapshots.push({ board: cloneBoard(board), lastMove: null, moveCount: 0, note: '初始布阵（红方先手）' });
      state.moves.forEach((raw, idx) => {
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
        state.snapshots.push({
          board: cloneBoard(board),
          lastMove: { fromRow, fromCol, toRow, toCol, piece, captured },
          moveCount: idx + 1,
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
    return { theme: 'kaya', showCoords: game === 'go', showHover: true, pieceStyle: 'wood', moveNumberMode: state.fallbackMoveNumberMode };
  }

  function currentMoveNumberMode(game) {
    const prefs = getBoardPrefs(game || state.gameType || 'go');
    const mode = prefs && prefs.moveNumberMode ? prefs.moveNumberMode : 'none';
    return ['none', 'last1', 'last10', 'all'].includes(mode) ? mode : 'none';
  }

  function shouldShowReplayNumber(num, total, mode) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.shouldShowMoveNumber === 'function') {
      return BoardVisuals.shouldShowMoveNumber(num, total, mode);
    }
    if (mode === 'none') return false;
    if (mode === 'all') return true;
    if (mode === 'last1') return num === total;
    return num >= Math.max(1, total - 9) && num <= total;
  }

  function drawReplayMoveNumber(x, y, num, color, radius) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawMoveNumber === 'function') {
      BoardVisuals.drawMoveNumber(state.ctx, x, y, num, color, radius);
      return;
    }
    state.ctx.save();
    state.ctx.fillStyle = color === 1 ? '#ffffff' : '#111111';
    state.ctx.font = `bold ${Math.max(7, Math.round(radius * 0.86))}px "Microsoft YaHei", sans-serif`;
    state.ctx.textAlign = 'center';
    state.ctx.textBaseline = 'middle';
    state.ctx.fillText(String(num), x, y + 0.5);
    state.ctx.restore();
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
      BoardVisuals.setupHiDpiCanvas(state.canvas, state.ctx, logicalW, logicalH);
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.canvas.width = Math.round(logicalW * dpr);
    state.canvas.height = Math.round(logicalH * dpr);
    state.canvas.style.width = `${logicalW}px`;
    state.canvas.style.height = `${logicalH}px`;
    state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function paintBoardBackground(w, h, theme) {
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.drawBoardBackground === 'function') {
      BoardVisuals.drawBoardBackground(state.ctx, w, h, theme);
      return;
    }
    const bg = state.ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, theme.from);
    bg.addColorStop(1, theme.to);
    state.ctx.fillStyle = bg;
    state.ctx.fillRect(0, 0, w, h);
  }

  function drawStone(x, y, radius, color, alpha) {
    state.ctx.save();
    if (alpha !== undefined) state.ctx.globalAlpha = alpha;
    state.ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    state.ctx.beginPath();
    state.ctx.arc(x + 1.6, y + 2.4, radius + 0.4, 0, Math.PI * 2);
    state.ctx.fill();

    const grad = state.ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
    if (color === 1) {
      grad.addColorStop(0, '#5c6066');
      grad.addColorStop(0.55, '#23262b');
      grad.addColorStop(1, '#0a0b0d');
    } else {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.6, '#f1f1ee');
      grad.addColorStop(1, '#cfcfca');
    }
    state.ctx.fillStyle = grad;
    state.ctx.beginPath();
    state.ctx.arc(x, y, radius, 0, Math.PI * 2);
    state.ctx.fill();

    state.ctx.strokeStyle = color === 1 ? 'rgba(0, 0, 0, 0.55)' : 'rgba(70, 62, 50, 0.38)';
    state.ctx.lineWidth = 1;
    state.ctx.stroke();
    state.ctx.restore();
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
    state.ctx.strokeStyle = theme.line;
    state.ctx.lineWidth = 1;
    for (let i = 0; i < size; i++) {
      const p = pad + i * cell;
      state.ctx.beginPath();
      state.ctx.moveTo(pad, p);
      state.ctx.lineTo(pad + (size - 1) * cell, p);
      state.ctx.stroke();

      state.ctx.beginPath();
      state.ctx.moveTo(p, pad);
      state.ctx.lineTo(p, pad + (size - 1) * cell);
      state.ctx.stroke();
    }

    // 外框微加粗
    state.ctx.lineWidth = 1.8;
    state.ctx.strokeRect(pad, pad, (size - 1) * cell, (size - 1) * cell);

    // 星位
    const stars = size === 19
      ? [[3, 3], [3, 9], [3, 15], [9, 3], [9, 9], [9, 15], [15, 3], [15, 9], [15, 15]]
      : [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]];
    state.ctx.fillStyle = theme.line;
    stars.forEach(([r, c]) => {
      state.ctx.beginPath();
      state.ctx.arc(pad + c * cell, pad + r * cell, size === 19 ? 4 : 3, 0, Math.PI * 2);
      state.ctx.fill();
    });

    // 坐标刻度（围棋 A-T 跳过 I；行 19-1 / 15-1）
    if (prefs.showCoords) {
      state.ctx.fillStyle = theme.coord;
      state.ctx.font = `${size === 19 ? 11 : 10}px "Microsoft YaHei", "PingFang SC", sans-serif`;
      state.ctx.textAlign = 'center';
      state.ctx.textBaseline = 'middle';
      const offset = cell * 0.46;
      const cols = size === 19 ? GO_COLS : GOMOKU_COLS;
      for (let i = 0; i < size; i++) {
        const p = pad + i * cell;
        state.ctx.fillText(cols[i], p, offset);
        state.ctx.fillText(cols[i], p, total - offset);
        const num = String(size - i);
        state.ctx.fillText(num, offset, p);
        state.ctx.fillText(num, total - offset, p);
      }
    }

    const radius = cell * (size === 19 ? 0.42 : 0.4);
    const board = snap.board;
    const nums = snap.numbers;
    const moveMode = currentMoveNumberMode(game);
    const totalMoves = typeof snap.moveCount === 'number' ? snap.moveCount : Math.max(0, state.snapshots.length - 1);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const v = board[r][c];
        if (!v) continue;
        const x = pad + c * cell;
        const y = pad + r * cell;
        drawStone(x, y, radius, v);
        if (nums && nums[r][c] > 0 && shouldShowReplayNumber(nums[r][c], totalMoves, moveMode)) {
          drawReplayMoveNumber(x, y, nums[r][c], v, radius);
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
        const lastNum = nums && nums[row] && nums[row][col] ? nums[row][col] : 0;
        const lastNumberShown = lastNum > 0 && shouldShowReplayNumber(lastNum, totalMoves, moveMode);
        if (!lastNumberShown) {
          state.ctx.fillStyle = markColor;
          state.ctx.beginPath();
          state.ctx.arc(x, y, cell * 0.14, 0, Math.PI * 2);
          state.ctx.fill();
        } else {
          state.ctx.strokeStyle = markColor;
          state.ctx.lineWidth = 2;
          state.ctx.beginPath();
          state.ctx.arc(x, y, radius + 1.5, 0, Math.PI * 2);
          state.ctx.stroke();
        }
      }
    }

    if ((state.gameType === 'go' && size === 19) || (state.gameType === 'gomoku' && size === 15)) {
      drawReplayAiCandidates(pad, cell, board, radius);
      drawReplayHoveredPv(pad, cell, board, radius, snap);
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
    state.ctx.save();
    state.ctx.strokeStyle = theme.line;
    state.ctx.lineWidth = 1;
    state.ctx.lineCap = 'butt';
    for (const [r, c] of points) {
      const dc = mapC(c);
      const x = padX + dc * cell;
      const y = padY + mapR(r) * cell;
      const sx = dc === 0 ? [1] : (dc === 8 ? [-1] : [-1, 1]);
      const sy = [1, -1];
      for (const dx of sx) {
        for (const dy of sy) {
          state.ctx.beginPath();
          state.ctx.moveTo(x + dx * gap, y + dy * gap);
          state.ctx.lineTo(x + dx * (gap + len), y + dy * gap);
          state.ctx.stroke();
          state.ctx.beginPath();
          state.ctx.moveTo(x + dx * gap, y + dy * gap);
          state.ctx.lineTo(x + dx * gap, y + dy * (gap + len));
          state.ctx.stroke();
        }
      }
    }
    state.ctx.restore();
  }

  function drawXiangqiPiece(x, y, piece, cell, prefs) {
    const radius = cell * 0.42;
    const isRed = piece <= 7;
    const contrast = prefs.pieceStyle === 'contrast';
    const RED = '#b82e24';
    const INK = '#1e242b';

    state.ctx.save();
    state.ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
    state.ctx.beginPath();
    state.ctx.arc(x + 1.5, y + 2.5, radius, 0, Math.PI * 2);
    state.ctx.fill();

    if (contrast) {
      const g = state.ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.35, radius * 0.1, x, y, radius);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, '#f4f1ea');
      state.ctx.fillStyle = g;
      state.ctx.beginPath();
      state.ctx.arc(x, y, radius, 0, Math.PI * 2);
      state.ctx.fill();
      state.ctx.strokeStyle = isRed ? RED : INK;
      state.ctx.lineWidth = 3;
      state.ctx.beginPath();
      state.ctx.arc(x, y, radius - 1.2, 0, Math.PI * 2);
      state.ctx.stroke();
      state.ctx.fillStyle = isRed ? RED : INK;
      state.ctx.font = `900 ${cell * 0.6}px "Microsoft YaHei", "PingFang SC", "SimHei", sans-serif`;
    } else {
      const g = state.ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.4, radius * 0.1, x, y, radius);
      g.addColorStop(0, '#fdf1d2');
      g.addColorStop(0.55, '#f0dcae');
      g.addColorStop(1, '#d6b57a');
      state.ctx.fillStyle = g;
      state.ctx.beginPath();
      state.ctx.arc(x, y, radius, 0, Math.PI * 2);
      state.ctx.fill();
      state.ctx.strokeStyle = 'rgba(92, 66, 34, 0.62)';
      state.ctx.lineWidth = 1.6;
      state.ctx.beginPath();
      state.ctx.arc(x, y, radius, 0, Math.PI * 2);
      state.ctx.stroke();
      state.ctx.strokeStyle = isRed ? 'rgba(184, 46, 36, 0.72)' : 'rgba(30, 36, 43, 0.62)';
      state.ctx.lineWidth = 1;
      state.ctx.beginPath();
      state.ctx.arc(x, y, radius * 0.8, 0, Math.PI * 2);
      state.ctx.stroke();
      state.ctx.fillStyle = isRed ? RED : INK;
      state.ctx.font = `bold ${cell * 0.52}px "KaiTi", "STKaiti", "Microsoft YaHei", serif`;
    }

    state.ctx.textAlign = 'center';
    state.ctx.textBaseline = 'middle';
    state.ctx.fillText(XIANGQI_CHARS[piece] || '', x, y + 1);
    state.ctx.restore();
  }

  function replayXiangqiBadge(cand) {
    if (cand && cand.score && cand.score.type === 'mate' && Number.isFinite(Number(cand.score.value))) {
      return `杀${Math.abs(Number(cand.score.value))}`;
    }
    if (cand && typeof cand.winratePct === 'number' && Number.isFinite(cand.winratePct)) {
      return `${Math.round(cand.winratePct)}%`;
    }
    return formatGomokuAdvantage(cand && cand.score);
  }

  function drawReplayXiangqiCandidates(padX, padY, cell, mapR, mapC) {
    if (state.gameType !== 'xiangqi' || !state.aiAnalysisEnabled || !state.aiCandidates.length) return;
    if (state.hoveredCandidate) return;
    if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawXiangqiArrow !== 'function') return;
    const palette = [
      { color: '#22c55e', lineWidth: 7 },
      { color: '#3b82f6', lineWidth: 5 },
      { color: '#f97316', lineWidth: 4.5 }
    ];
    for (let i = 0; i < state.aiCandidates.length; i++) {
      const cand = state.aiCandidates[i];
      if (!cand || !cand.from || !cand.to) continue;
      const colors = palette[Math.min(i, palette.length - 1)];
      const fromPt = { x: padX + mapC(cand.from.col) * cell, y: padY + mapR(cand.from.row) * cell };
      const toPt = { x: padX + mapC(cand.to.col) * cell, y: padY + mapR(cand.to.row) * cell };
      BoardVisuals.drawXiangqiArrow(state.ctx, fromPt, toPt, {
        color: colors.color,
        lineWidth: colors.lineWidth,
        alpha: 0.78,
        badgeText: replayXiangqiBadge(cand),
        headLen: 14
      });
    }
  }

  function drawReplayXiangqiHoveredPv(padX, padY, cell, mapR, mapC, snap) {
    if (state.gameType !== 'xiangqi' || !state.aiAnalysisEnabled || !state.hoveredCandidate || !state.aiCandidates.length) return;
    if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawXiangqiArrow !== 'function') return;
    const cand = state.aiCandidates[state.hoveredCandidate.index];
    if (!cand) return;
    let pv = Array.isArray(cand.pv) ? cand.pv.slice(0, 6) : [];
    if (!pv.length && cand.from && cand.to) {
      pv = [{ from: cand.from, to: cand.to, uci: cand.uci || '' }];
    }
    if (!pv.length) return;
    const startSide = replayNextColorForSnapshot(snap) === 2 ? 2 : 1;
    for (let i = 0; i < pv.length && i < 6; i++) {
      const m = pv[i];
      if (!m || !m.from || !m.to) continue;
      const side = i % 2 === 0 ? startSide : (startSide === 1 ? 2 : 1);
      const color = side === 1 ? '#ef4444' : '#38bdf8';
      const fromPt = { x: padX + mapC(m.from.col) * cell, y: padY + mapR(m.from.row) * cell };
      const toPt = { x: padX + mapC(m.to.col) * cell, y: padY + mapR(m.to.row) * cell };
      BoardVisuals.drawXiangqiArrow(state.ctx, fromPt, toPt, {
        color: color,
        lineWidth: 4,
        alpha: 0.72,
        badgeText: String(i + 1),
        headLen: 12
      });
    }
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

    const mapR = r => (state.flippedXiangqi ? (rows - 1 - r) : r);
    const mapC = c => (state.flippedXiangqi ? (cols - 1 - c) : c);

    // 棋盘网格
    state.ctx.strokeStyle = theme.line;
    state.ctx.lineWidth = 1.2;
    for (let r = 0; r < rows; r++) {
      const y = padY + r * cell;
      state.ctx.beginPath();
      state.ctx.moveTo(padX, y);
      state.ctx.lineTo(padX + (cols - 1) * cell, y);
      state.ctx.stroke();
    }
    for (let c = 0; c < cols; c++) {
      const x = padX + c * cell;
      if (c === 0 || c === cols - 1) {
        state.ctx.beginPath();
        state.ctx.moveTo(x, padY);
        state.ctx.lineTo(x, padY + (rows - 1) * cell);
        state.ctx.stroke();
      } else {
        state.ctx.beginPath();
        state.ctx.moveTo(x, padY);
        state.ctx.lineTo(x, padY + 4 * cell);
        state.ctx.stroke();
        state.ctx.beginPath();
        state.ctx.moveTo(x, padY + 5 * cell);
        state.ctx.lineTo(x, padY + (rows - 1) * cell);
        state.ctx.stroke();
      }
    }

    // 外边框
    state.ctx.lineWidth = 2;
    state.ctx.strokeRect(padX, padY, (cols - 1) * cell, (rows - 1) * cell);

    // 九宫米字斜线
    state.ctx.lineWidth = 1.2;
    state.ctx.beginPath();
    state.ctx.moveTo(padX + 3 * cell, padY);
    state.ctx.lineTo(padX + 5 * cell, padY + 2 * cell);
    state.ctx.moveTo(padX + 5 * cell, padY);
    state.ctx.lineTo(padX + 3 * cell, padY + 2 * cell);
    state.ctx.moveTo(padX + 3 * cell, padY + 7 * cell);
    state.ctx.lineTo(padX + 5 * cell, padY + 9 * cell);
    state.ctx.moveTo(padX + 5 * cell, padY + 7 * cell);
    state.ctx.lineTo(padX + 3 * cell, padY + 9 * cell);
    state.ctx.stroke();

    // 传统折角花标：4 炮位 + 10 兵/卒位
    drawXiangqiPositionMarks(theme, padX, padY, cell, mapR, mapC);

    // 楚河汉界
    state.ctx.save();
    state.ctx.font = `${cell * 0.6}px "KaiTi", "STKaiti", "SimSun", serif`;
    state.ctx.fillStyle = theme.id === 'ink' ? '#a9b3bf' : (theme.id === 'kaya' ? '#7a4a1e' : theme.coord);
    state.ctx.textAlign = 'center';
    state.ctx.textBaseline = 'middle';
    state.ctx.globalAlpha = 0.88;
    const riverY = padY + 4.5 * cell;
    state.ctx.fillText('楚', padX + 1.5 * cell, riverY);
    state.ctx.fillText('河', padX + 2.5 * cell, riverY);
    state.ctx.fillText('汉', padX + 5.5 * cell, riverY);
    state.ctx.fillText('界', padX + 6.5 * cell, riverY);
    state.ctx.restore();

    // 坐标刻度（遵循偏好与翻转）
    if (prefs.showCoords) {
      state.ctx.fillStyle = theme.coord;
      state.ctx.font = '11px "Microsoft YaHei", "PingFang SC", sans-serif';
      state.ctx.textAlign = 'center';
      state.ctx.textBaseline = 'middle';
      const padTop = cell * 0.45;
      const padBottom = h - cell * 0.45;
      for (let c = 0; c < cols; c++) {
        const x = padX + mapC(c) * cell;
        state.ctx.fillText(state.flippedXiangqi ? CN_NUMS[c] : String(c + 1), x, padTop);
        state.ctx.fillText(state.flippedXiangqi ? String(c + 1) : CN_NUMS[c], x, padBottom);
      }
    }

    // 起止点高亮（起：绿，止：金）
    if (snap.lastMove) {
      const { fromRow, fromCol, toRow, toCol } = snap.lastMove;
      if (Number.isFinite(fromRow) && Number.isFinite(fromCol)) {
        const fx = padX + mapC(fromCol) * cell;
        const fy = padY + mapR(fromRow) * cell;
        state.ctx.save();
        state.ctx.strokeStyle = '#38d97c';
        state.ctx.lineWidth = 3;
        state.ctx.setLineDash([5, 4]);
        state.ctx.strokeRect(fx - cell * 0.44, fy - cell * 0.44, cell * 0.88, cell * 0.88);
        state.ctx.restore();
      }
      if (Number.isFinite(toRow) && Number.isFinite(toCol)) {
        const tx = padX + mapC(toCol) * cell;
        const ty = padY + mapR(toRow) * cell;
        state.ctx.save();
        state.ctx.strokeStyle = '#ffd54f';
        state.ctx.lineWidth = 3.2;
        state.ctx.strokeRect(tx - cell * 0.46, ty - cell * 0.46, cell * 0.92, cell * 0.92);
        state.ctx.restore();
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

    // 试下模式选中棋子高亮
    if (state.trialMode && state.trialSelected && Number.isInteger(state.trialSelected.row) && Number.isInteger(state.trialSelected.col)) {
      const sx = padX + mapC(state.trialSelected.col) * cell;
      const sy = padY + mapR(state.trialSelected.row) * cell;
      state.ctx.save();
      state.ctx.strokeStyle = theme.id === 'ink' ? '#f0f3f6' : '#1d4ed8';
      state.ctx.lineWidth = 3;
      state.ctx.beginPath();
      state.ctx.arc(sx, sy, cell * 0.44, 0, Math.PI * 2);
      state.ctx.stroke();
      state.ctx.restore();
    }

    drawReplayXiangqiCandidates(padX, padY, cell, mapR, mapC);
    drawReplayXiangqiHoveredPv(padX, padY, cell, mapR, mapC, snap);
  }

  // ===================== 阶段 85：手数模式 / 胜率曲线 / 变化树 =====================
  function rebuildTrialBoard() {
    if (!state.snapshots.length) return;
    const base = state.snapshots[Math.max(0, Math.min(state.snapshots.length - 1, state.trialBaseStep))];
    const depth = Math.max(0, Math.min(state.trialBranch.length, state.trialDepth));
    if (state.gameType === 'gomoku') {
      let board = cloneBoard(base.board);
      let numbers = base.numbers ? cloneBoard(base.numbers) : createEmptyBoard(15, 15);
      let lastMove = base.lastMove ? { ...base.lastMove } : null;
      for (let i = 0; i < depth; i++) {
        const m = state.trialBranch[i];
        if (!m) continue;
        const row = Number(m.row);
        const col = Number(m.col);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= 15 || col < 0 || col >= 15) continue;
        if (board[row][col] !== 0) continue;
        const color = m.color === 2 ? 2 : 1;
        board[row][col] = color;
        numbers[row][col] = m.num;
        lastMove = { row, col, color };
      }
      state.trialBoard = board;
      state.trialNumbers = numbers;
      state.trialLastMove = lastMove;
      state.trialNextColor = ((state.trialBaseStep + depth) % 2 === 0) ? 1 : 2;
      return;
    }
    if (state.gameType === 'xiangqi') {
      let board = cloneBoard(base.board);
      let lastMove = base.lastMove ? { ...base.lastMove } : null;
      for (let i = 0; i < depth; i++) {
        const m = state.trialBranch[i];
        if (!m) continue;
        const piece = board[m.fromRow] ? board[m.fromRow][m.fromCol] : 0;
        const captured = board[m.toRow] ? board[m.toRow][m.toCol] : 0;
        board[m.toRow][m.toCol] = piece;
        board[m.fromRow][m.fromCol] = 0;
        lastMove = { fromRow: m.fromRow, fromCol: m.fromCol, toRow: m.toRow, toCol: m.toCol, piece, captured };
      }
      state.trialBoard = board;
      state.trialNumbers = null;
      state.trialLastMove = lastMove;
      state.trialNextColor = ((state.trialBaseStep + depth) % 2 === 0) ? 1 : 2;
      return;
    }
    let board = cloneBoard(base.board);
    let numbers = base.numbers ? cloneBoard(base.numbers) : createEmptyBoard(19, 19);
    let lastMove = base.lastMove ? { ...base.lastMove } : null;
    for (let i = 0; i < depth; i++) {
      const m = state.trialBranch[i];
      const placed = placeGoStone(board, numbers, m.row, m.col, m.color, m.num);
      if (placed) {
        board = placed.board;
        numbers = placed.numbers;
        lastMove = { row: m.row, col: m.col, color: m.color, capturedCount: placed.captured };
      }
    }
    state.trialBoard = board;
    state.trialNumbers = numbers;
    state.trialLastMove = lastMove;
    state.trialNextColor = ((state.trialBaseStep + depth) % 2 === 0) ? 1 : 2;
  }

  function trialMoveLabel(m) {
    if (!m) return '';
    if (state.gameType === 'xiangqi') {
      return xqMoveText({ fromRow: m.fromRow, fromCol: m.fromCol, toRow: m.toRow, toCol: m.toCol, piece: m.piece, captured: m.captured }, m.color === 1);
    }
    if (state.gameType === 'gomoku') return gomokuCoordText(m.row, m.col);
    return goCoordText(m.row, m.col);
  }

  function buildTrialSnapshot() {
    const lastB = state.trialDepth > 0 ? state.trialBranch[state.trialDepth - 1] : null;
    let note = `试下模式 · 主线第 ${state.trialBaseStep} 手 · 支线第 ${state.trialDepth} 手`;
    if (lastB) {
      const label = trialMoveLabel(lastB);
      if (state.gameType === 'xiangqi') note += ` · ${lastB.color === 1 ? '红方' : '黑方'} ${label}`;
      else note += ` · ${lastB.color === 1 ? '黑棋' : '白棋'} ${label}`;
    }
    return {
      board: state.trialBoard,
      numbers: state.trialNumbers,
      lastMove: state.trialLastMove,
      moveCount: state.trialBaseStep + state.trialDepth,
      note
    };
  }

  function clearTrialFlags() {
    state.trialMode = false;
    state.trialBranch = [];
    state.trialDepth = 0;
    state.trialBoard = null;
    state.trialNumbers = null;
    state.trialLastMove = null;
    state.trialNextColor = 1;
    state.trialSelected = null;
  }

  function resetTrialState() {
    clearTrialFlags();
    state.trialBaseStep = 0;
  }

  function updateTrialControls() {
    const isSupported = TRIAL_GAMES.includes(state.gameType) && state.snapshots.length > 0;
    const btnMode = document.getElementById('btnTrialMode');
    const btnUndo = document.getElementById('btnTrialUndo');
    const btnMain = document.getElementById('btnTrialMain');
    [btnMode, btnUndo, btnMain].forEach((b) => { if (b) b.classList.toggle('hidden', !isSupported); });
    if (btnMode) {
      btnMode.classList.toggle('active', state.trialMode);
      btnMode.setAttribute('aria-pressed', state.trialMode ? 'true' : 'false');
    }
    if (btnUndo) btnUndo.disabled = !state.trialMode || state.trialDepth <= 0;
    if (btnMain) btnMain.disabled = !state.trialMode;
  }

  function renderTrialTree() {
    const el = document.getElementById('replayTrialTree');
    if (!el) return;
    if (!state.trialMode || !TRIAL_GAMES.includes(state.gameType)) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.classList.remove('hidden');
    el.textContent = '';
    const line = document.createElement('div');
    line.className = 'replay-trial-line';
    const root = document.createElement('button');
    root.type = 'button';
    root.className = `replay-btn replay-trial-node${state.trialDepth === 0 ? ' active' : ''}`;
    root.textContent = `主线 第${state.trialBaseStep}手`;
    root.addEventListener('click', () => setTrialDepth(0));
    line.appendChild(root);
    const arrow = document.createElement('span');
    arrow.className = 'replay-trial-arrow';
    arrow.textContent = '→';
    line.appendChild(arrow);
    const tag = document.createElement('span');
    tag.className = 'replay-trial-tag';
    tag.textContent = '支线:';
    line.appendChild(tag);
    if (!state.trialBranch.length) {
      const empty = document.createElement('span');
      empty.className = 'replay-trial-empty';
      empty.textContent = state.gameType === 'xiangqi' ? '点击选中本方棋子，再点目标格走子' : '点击棋盘空交叉点落子';
      line.appendChild(empty);
    }
    state.trialBranch.forEach((m, i) => {
      const depth = i + 1;
      const node = document.createElement('button');
      node.type = 'button';
      node.className = `replay-btn replay-trial-node${depth === state.trialDepth ? ' active' : ''}`;
      node.textContent = trialMoveLabel(m);
      node.title = state.gameType === 'xiangqi'
        ? `第 ${state.trialBaseStep + depth} 步 ${m.color === 1 ? '红方' : '黑方'}`
        : `第 ${m.num} 手 ${m.color === 1 ? '黑棋' : '白棋'}`;
      node.addEventListener('click', () => setTrialDepth(depth));
      line.appendChild(node);
      if (i < state.trialBranch.length - 1) {
        const a = document.createElement('span');
        a.className = 'replay-trial-arrow';
        a.textContent = '→';
        line.appendChild(a);
      }
    });
    el.appendChild(line);
  }

  function setTrialDepth(depth) {
    if (!state.trialMode) return;
    state.trialDepth = Math.max(0, Math.min(state.trialBranch.length, depth));
    state.trialSelected = null;
    rebuildTrialBoard();
    renderCurrentStep(false);
  }

  function enterTrialMode() {
    if (!TRIAL_GAMES.includes(state.gameType) || !state.snapshots.length) return;
    stopAutoPlay();
    state.trialMode = true;
    state.trialBaseStep = Math.max(0, Math.min(state.snapshots.length - 1, state.currentStep));
    state.trialBranch = [];
    state.trialDepth = 0;
    state.trialSelected = null;
    rebuildTrialBoard();
    updateTrialControls();
    renderTrialTree();
    renderCurrentStep(false);
  }

  function exitTrialMode(restoreMain) {
    if (!state.trialMode) return;
    clearTrialFlags();
    if (restoreMain) state.currentStep = Math.max(0, Math.min(state.snapshots.length - 1, state.trialBaseStep));
    updateTrialControls();
    renderTrialTree();
    renderCurrentStep(false);
  }

  function handleTrialBoardClick(e) {
    if (!state.trialMode || !TRIAL_GAMES.includes(state.gameType) || !state.trialBoard || !state.canvas) return;
    const cell = eventToReplayCell(e);
    if (!cell) return;
    const { row, col } = cell;
    if (state.gameType === 'go') {
      if (row < 0 || row >= 19 || col < 0 || col >= 19) return;
      if (state.trialDepth < state.trialBranch.length) state.trialBranch = state.trialBranch.slice(0, state.trialDepth);
      const color = state.trialNextColor;
      const num = state.trialBaseStep + state.trialDepth + 1;
      const placed = placeGoStone(state.trialBoard, state.trialNumbers, row, col, color, num);
      if (!placed) return;
      state.trialBranch.push({ row, col, color, num });
      state.trialDepth = state.trialBranch.length;
      state.trialBoard = placed.board;
      state.trialNumbers = placed.numbers;
      state.trialLastMove = { row, col, color, capturedCount: placed.captured };
      state.trialNextColor = ((state.trialBaseStep + state.trialDepth) % 2 === 0) ? 1 : 2;
      renderCurrentStep(false);
      return;
    }
    if (state.gameType === 'gomoku') {
      if (row < 0 || row >= 15 || col < 0 || col >= 15) return;
      if (!state.trialBoard[row] || state.trialBoard[row][col] !== 0) return;
      if (state.trialDepth < state.trialBranch.length) state.trialBranch = state.trialBranch.slice(0, state.trialDepth);
      const color = state.trialNextColor === 2 ? 2 : 1;
      const num = state.trialBaseStep + state.trialDepth + 1;
      if (!state.trialNumbers) state.trialNumbers = createEmptyBoard(15, 15);
      state.trialBoard[row][col] = color;
      state.trialNumbers[row][col] = num;
      state.trialBranch.push({ row, col, color, num });
      state.trialDepth = state.trialBranch.length;
      state.trialLastMove = { row, col, color };
      state.trialNextColor = ((state.trialBaseStep + state.trialDepth) % 2 === 0) ? 1 : 2;
      renderCurrentStep(false);
      return;
    }
    if (state.gameType === 'xiangqi') {
      if (row < 0 || row >= 10 || col < 0 || col >= 9 || !state.trialBoard[row]) return;
      const piece = state.trialBoard[row][col];
      const side = state.trialNextColor === 2 ? 2 : 1;
      const pieceSide = xiangqiPieceSide(piece);
      if (!state.trialSelected) {
        if (pieceSide === side) {
          state.trialSelected = { row, col };
          renderCurrentStep(false, true);
        }
        return;
      }
      if (state.trialSelected.row === row && state.trialSelected.col === col) {
        state.trialSelected = null;
        renderCurrentStep(false, true);
        return;
      }
      if (pieceSide === side) {
        state.trialSelected = { row, col };
        renderCurrentStep(false, true);
        return;
      }
      if (!isValidXiangqiTrialMove(state.trialBoard, state.trialSelected.row, state.trialSelected.col, row, col)) return;
      if (state.trialDepth < state.trialBranch.length) state.trialBranch = state.trialBranch.slice(0, state.trialDepth);
      const fromRow = state.trialSelected.row;
      const fromCol = state.trialSelected.col;
      const movingPiece = state.trialBoard[fromRow][fromCol];
      const captured = state.trialBoard[row][col];
      state.trialBoard[row][col] = movingPiece;
      state.trialBoard[fromRow][fromCol] = 0;
      state.trialBranch.push({ fromRow, fromCol, toRow: row, toCol: col, piece: movingPiece, captured, color: side });
      state.trialDepth = state.trialBranch.length;
      state.trialLastMove = { fromRow, fromCol, toRow: row, toCol: col, piece: movingPiece, captured };
      state.trialSelected = null;
      state.trialNextColor = ((state.trialBaseStep + state.trialDepth) % 2 === 0) ? 1 : 2;
      renderCurrentStep(false);
    }
  }

  function renderCurrentStep(playSound, skipAnalysisSchedule) {
    if (!state.snapshots.length || !state.ctx) return;
    const idx = Math.max(0, Math.min(state.snapshots.length - 1, state.currentStep));
    state.currentStep = idx;
    const snap = (state.trialMode && TRIAL_GAMES.includes(state.gameType)) ? buildTrialSnapshot() : state.snapshots[idx];

    if (state.gameType === 'gomoku') renderGomokuOrGo(snap, 15);
    else if (state.gameType === 'go') renderGomokuOrGo(snap, 19);
    else if (state.gameType === 'xiangqi') renderXiangqi(snap);

    renderEvalChart();
    renderTrialTree();
    updateTrialControls();

    const banner = document.getElementById('replayStepBanner');
    if (banner) banner.textContent = (window.ReplayHuolong && ReplayHuolong.noteWithHint) ? ReplayHuolong.noteWithHint(state.gameType, state.snapshots, idx, getEvalPoints()) : (snap.note || '');

    const slider = document.getElementById('stepSlider');
    const counter = document.getElementById('stepCounter');
    const total = Math.max(0, state.snapshots.length - 1);
    if (slider) {
      slider.max = String(total);
      slider.value = String(state.currentStep);
    }
    if (counter) counter.textContent = `${state.currentStep} / ${total}`;

    const btnFirst = document.getElementById('btnFirst');
    const btnPrev = document.getElementById('btnPrev');
    const btnNext = document.getElementById('btnNext');
    const btnLast = document.getElementById('btnLast');
    if (btnFirst) btnFirst.disabled = state.currentStep <= 0;
    if (btnPrev) btnPrev.disabled = state.currentStep <= 0;
    if (btnNext) btnNext.disabled = state.currentStep >= total;
    if (btnLast) btnLast.disabled = state.currentStep >= total;

    if (playSound && state.currentStep > 0 && typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.playMove === 'function') {
      SoundFX.playMove();
    }
    updateReplayAiButton();
    if (!skipAnalysisSchedule) scheduleReplayAnalysis(200);
  }

    return {
      buildSnapshots, getBoardPrefs, currentMoveNumberMode, shouldShowReplayNumber, drawReplayMoveNumber,
      currentBoardTheme, setupCanvas, paintBoardBackground, drawStone, lastMovePalette, renderGomokuOrGo,
      drawXiangqiPositionMarks, drawXiangqiPiece, replayXiangqiBadge, drawReplayXiangqiCandidates,
      drawReplayXiangqiHoveredPv, renderXiangqi, rebuildTrialBoard, trialMoveLabel, buildTrialSnapshot,
      clearTrialFlags, resetTrialState, updateTrialControls, renderTrialTree, setTrialDepth, enterTrialMode,
      exitTrialMode, handleTrialBoardClick, renderCurrentStep
    };
  }
  if (typeof window !== 'undefined') window.ReplayRender = { create };
})();
