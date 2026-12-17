/**
 * 独立棋谱复盘回放逻辑（五子棋 15x15 / 围棋 19x19 含提子 / 中国象棋 9x10 含翻转）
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
        const color = Number(raw.color) || ((idx % 2 === 0) ? 1 : 2);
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
        const color = Number(raw.color) || ((idx % 2 === 0) ? 1 : 2);
        const side = color === 1 ? '黑棋' : '白棋';
        if (raw.pass) {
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
        const fromRow = Number(raw.fromRow ?? (raw.from && raw.from.row));
        const fromCol = Number(raw.fromCol ?? (raw.from && raw.from.col));
        const toRow = Number(raw.toRow ?? (raw.to && raw.to.row));
        const toCol = Number(raw.toCol ?? (raw.to && raw.to.col));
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

  // ===================== 棋盘绘制 =====================
  function drawWoodBg(w, h) {
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#e8c47a');
    grad.addColorStop(0.5, '#dcb262');
    grad.addColorStop(1, '#cda050');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  function drawStone3D(x, y, radius, color) {
    ctx.save();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
    ctx.beginPath();
    ctx.arc(x + 2, y + 2.5, radius, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createRadialGradient(x - radius * 0.32, y - radius * 0.32, radius * 0.12, x, y, radius);
    if (color === 1) {
      grad.addColorStop(0, '#5a5f66');
      grad.addColorStop(0.45, '#1e2125');
      grad.addColorStop(1, '#050607');
    } else {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.7, '#ece9e2');
      grad.addColorStop(1, '#c5bfb5');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = color === 1 ? 'rgba(255,255,255,0.12)' : 'rgba(60,50,40,0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  function renderGomokuOrGo(snap, size) {
    const cell = size === 19 ? 34 : 38;
    const pad = cell;
    const total = pad * 2 + cell * (size - 1);
    if (canvas.width !== total || canvas.height !== total) {
      canvas.width = total;
      canvas.height = total;
    }

    drawWoodBg(total, total);

    // 棋盘线
    ctx.strokeStyle = '#3b2a14';
    ctx.lineWidth = 1.1;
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
    ctx.lineWidth = 2;
    ctx.strokeRect(pad, pad, (size - 1) * cell, (size - 1) * cell);

    // 星位
    const stars = size === 19
      ? [[3, 3], [3, 9], [3, 15], [9, 3], [9, 9], [9, 15], [15, 3], [15, 9], [15, 15]]
      : [[3, 3], [3, 11], [7, 7], [11, 3], [11, 11]];
    ctx.fillStyle = '#3b2a14';
    stars.forEach(([r, c]) => {
      ctx.beginPath();
      ctx.arc(pad + c * cell, pad + r * cell, 4, 0, Math.PI * 2);
      ctx.fill();
    });

    const radius = cell * 0.43;
    const board = snap.board;
    const nums = snap.numbers;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const v = board[r][c];
        if (!v) continue;
        const x = pad + c * cell;
        const y = pad + r * cell;
        drawStone3D(x, y, radius, v);
        if (showMoveNumbers && nums && nums[r][c] > 0) {
          const isLast = snap.lastMove && !snap.lastMove.pass && snap.lastMove.row === r && snap.lastMove.col === c;
          ctx.fillStyle = isLast ? '#ff5252' : (v === 1 ? '#f5f5f5' : '#1b1b1b');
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
        if (!showMoveNumbers) {
          ctx.fillStyle = '#ff3b30';
          ctx.beginPath();
          ctx.arc(x, y, cell * 0.14, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.strokeStyle = '#ff5252';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, radius + 1.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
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
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    drawWoodBg(w, h);

    const mapR = r => (flippedXiangqi ? (rows - 1 - r) : r);
    const mapC = c => (flippedXiangqi ? (cols - 1 - c) : c);

    // 棋盘网格
    ctx.strokeStyle = '#4a2c10';
    ctx.lineWidth = 1.4;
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

    // 外边框装饰
    ctx.lineWidth = 2.4;
    ctx.strokeRect(padX - 5, padY - 5, (cols - 1) * cell + 10, (rows - 1) * cell + 10);

    // 九宫米字斜线
    ctx.lineWidth = 1.4;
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

    // 楚河汉界
    ctx.save();
    ctx.font = `bold ${Math.round(cell * 0.56)}px "KaiTi", "STKaiti", serif`;
    ctx.fillStyle = '#6c3a14';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const riverY = padY + 4.5 * cell;
    ctx.fillText('楚 河', padX + 2 * cell, riverY);
    ctx.fillText('汉 界', padX + 6 * cell, riverY);
    ctx.restore();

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
    const radius = cell * 0.43;
    const board = snap.board;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const piece = board[r][c];
        if (!piece) continue;
        const x = padX + mapC(c) * cell;
        const y = padY + mapR(r) * cell;
        const isRed = piece <= 7;

        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.32)';
        ctx.beginPath();
        ctx.arc(x + 2, y + 3, radius, 0, Math.PI * 2);
        ctx.fill();

        const grad = ctx.createRadialGradient(x - 6, y - 6, 3, x, y, radius);
        grad.addColorStop(0, '#fffdf2');
        grad.addColorStop(0.75, '#f2dfb8');
        grad.addColorStop(1, '#cfa972');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = isRed ? '#b71c1c' : '#262626';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(x, y, radius - 4, 0, Math.PI * 2);
        ctx.lineWidth = 1;
        ctx.strokeStyle = isRed ? 'rgba(183,28,28,0.45)' : 'rgba(38,38,38,0.4)';
        ctx.stroke();

        ctx.fillStyle = isRed ? '#b71c1c' : '#1f1f1f';
        ctx.font = `bold ${Math.round(cell * 0.48)}px "KaiTi", "STKaiti", "Microsoft YaHei", serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(XIANGQI_CHARS[piece] || '', x, y + 1);
        ctx.restore();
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

  function showError(msg) {
    const emptyEl = document.getElementById('replayEmpty');
    const boardEl = document.getElementById('replayBoard');
    const ctrlEl = document.getElementById('replayControls');
    if (boardEl) boardEl.classList.add('hidden');
    if (ctrlEl) ctrlEl.classList.add('hidden');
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

      if (!['gomoku', 'go', 'xiangqi'].includes(gameType)) {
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

      currentStep = snapshots.length - 1; // 默认先展示终局全貌，便于直接复盘或一键回到首手播放
      renderCurrentStep(false);
    } catch (_) {
      showError('网络错误，加载棋谱失败，请稍后重试。');
    }
  }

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
