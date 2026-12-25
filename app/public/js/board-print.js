/**
 * Stage 93 Task 3.4: Chess print view
 * Generates a clean white-background printable chess record with canvas snapshot and 2-column move list.
 * XSS-safe (DOM textContent only). Works in both browser (<script>) and Node.js (require).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.printChessRecord = api.printChessRecord;
    root.BoardPrint = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  function getGameTypeName(type) {
    const names = { go: '围棋', gomoku: '五子棋', xiangqi: '中国象棋' };
    return names[type] || String(type || '棋类');
  }

  function printChessRecord(args) {
    const { gameType, players, date, result, moves, boardCanvas } = args || {};

    if (!gameType || !Array.isArray(moves) || moves.length === 0) {
      if (typeof console !== 'undefined' && console.warn) console.warn('No moves to print');
      return false;
    }
    if (typeof document === 'undefined' || !document.body) return false;

    // 清理可能残留的旧打印容器
    document.querySelectorAll('.chess-print-container').forEach((el) => {
      if (el.parentNode) el.parentNode.removeChild(el);
    });

    const container = document.createElement('div');
    container.className = 'chess-print-container';
    container.setAttribute('aria-hidden', 'true');
    container.style.display = 'none';

    // Header（全部用 textContent 防 XSS）
    const header = document.createElement('div');
    header.className = 'chess-print-header';

    const title = document.createElement('h2');
    title.textContent = getGameTypeName(gameType) + '棋谱';
    header.appendChild(title);

    if (Array.isArray(players) && players.length > 0) {
      const pEl = document.createElement('p');
      pEl.textContent = players.filter(Boolean).map((x) => String(x)).join(' vs ');
      header.appendChild(pEl);
    }

    const metaEl = document.createElement('p');
    const dateStr = date ? String(date) : new Date().toLocaleDateString('zh-CN');
    const resStr = result ? String(result) : '未定';
    metaEl.textContent = '日期：' + dateStr + '  |  结果：' + resStr + '  |  总手数：' + moves.length;
    header.appendChild(metaEl);

    container.appendChild(header);

    // Board snapshot (if canvas provided)
    if (boardCanvas && typeof boardCanvas.toDataURL === 'function') {
      try {
        const imgContainer = document.createElement('div');
        imgContainer.className = 'chess-print-board';
        const img = document.createElement('img');
        img.src = boardCanvas.toDataURL('image/png');
        img.alt = '棋盘快照';
        imgContainer.appendChild(img);
        container.appendChild(imgContainer);
      } catch (_) {}
    }

    // Two-column move list
    const moveList = document.createElement('div');
    moveList.className = 'chess-print-moves';

    const col1 = document.createElement('div');
    const col2 = document.createElement('div');
    col1.className = 'chess-move-col';
    col2.className = 'chess-move-col';

    const midPoint = Math.ceil(moves.length / 2);
    for (let i = 0; i < moves.length; i++) {
      const item = document.createElement('div');
      item.textContent = (i + 1) + '. ' + String(moves[i] == null ? '' : moves[i]);
      if (i < midPoint) col1.appendChild(item);
      else col2.appendChild(item);
    }

    moveList.appendChild(col1);
    moveList.appendChild(col2);
    container.appendChild(moveList);

    document.body.appendChild(container);

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (typeof window !== 'undefined' && window.removeEventListener) {
        window.removeEventListener('afterprint', cleanup);
      }
      if (container.parentNode) container.parentNode.removeChild(container);
    };

    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('afterprint', cleanup);
    }

    setTimeout(() => {
      try {
        if (typeof window !== 'undefined' && typeof window.print === 'function') {
          window.print();
        }
      } finally {
        setTimeout(cleanup, 1200);
      }
    }, 80);

    return true;
  }

  return { printChessRecord, getGameTypeName };
});
