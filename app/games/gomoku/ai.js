/**
 * 五子棋 AI（15×15，无禁手）
 * 威胁扫描 + VCF + Negamax
 */

const BOARD_SIZE = 15;
const INF = 1e15;
const TIME_LIMIT_MS = 2500;
const MAX_DEPTH = 12;
const CAND_RADIUS = 3;

const EVAL_WEIGHTS = { threat: 800, defenseAggr: 600, defenseNorm: 1100, center: 14 };

let _searchCtx = null;

function activeSearchCtx() {
  return _searchCtx || {};
}

const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];

function opponent(color) {
  return color === 1 ? 2 : 1;
}

function inBounds(r, c) {
  return r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;
}

function checkWin(board, row, col, color) {
  for (const [dr, dc] of DIRS) {
    let count = 1;
    for (let s = 1; s < 5; s++) {
      const r = row + dr * s;
      const c = col + dc * s;
      if (!inBounds(r, c) || board[r][c] !== color) break;
      count++;
    }
    for (let s = 1; s < 5; s++) {
      const r = row - dr * s;
      const c = col - dc * s;
      if (!inBounds(r, c) || board[r][c] !== color) break;
      count++;
    }
    if (count >= 5) return true;
  }
  return false;
}

function countLine(board, r, c, dr, dc, color) {
  let count = 1;
  let openEnds = 0;

  let i = 1;
  while (true) {
    const nr = r + dr * i;
    const nc = c + dc * i;
    if (!inBounds(nr, nc) || board[nr][nc] !== color) {
      if (inBounds(nr, nc) && board[nr][nc] === 0) openEnds++;
      break;
    }
    count++;
    i++;
  }

  i = 1;
  while (true) {
    const nr = r - dr * i;
    const nc = c - dc * i;
    if (!inBounds(nr, nc) || board[nr][nc] !== color) {
      if (inBounds(nr, nc) && board[nr][nc] === 0) openEnds++;
      break;
    }
    count++;
    i++;
  }

  return { count, openEnds };
}

function analyzePlacement(board, r, c, color) {
  board[r][c] = color;
  let win = checkWin(board, r, c, color);
  let openFour = false;
  let rushFour = false;
  let openThree = 0;
  let sleepThree = 0;
  let openTwo = 0;

  if (!win) {
    for (const [dr, dc] of DIRS) {
      const { count, openEnds } = countLine(board, r, c, dr, dc, color);
      if (count >= 5) win = true;
      if (count === 4) {
        if (openEnds >= 2) openFour = true;
        else if (openEnds === 1) rushFour = true;
      }
      if (count === 3) {
        if (openEnds === 2) openThree++;
        else if (openEnds === 1) sleepThree++;
      }
      if (count === 2 && openEnds === 2) openTwo++;
    }
  }

  board[r][c] = 0;
  return { win, openFour, rushFour, openThree, sleepThree, openTwo };
}

function threatLevel(info) {
  if (info.win) return 5;
  if (info.openFour) return 4;
  if (info.openThree >= 2) return 3.5;
  if (info.openThree >= 1) return 3;
  if (info.rushFour) return 2.5;
  if (info.sleepThree >= 1) return 2;
  if (info.openTwo >= 1) return 1.2;
  return 0;
}

function defenseThreatLevel(info, aggressive) {
  const lv = threatLevel(info);
  if (lv <= 1.2) return 0;
  if (aggressive && lv <= 2) return 0;
  return lv;
}

function attackScore(info) {
  if (info.win) return 1e9;
  if (info.openFour) return 5e7;
  if (info.rushFour) return 2e7;
  if (info.openThree >= 2) return 8e6;
  if (info.openThree >= 1) return 2e6;
  if (info.sleepThree >= 1) return 8e4;
  if (info.openTwo >= 2) return 5e4;
  if (info.openTwo >= 1) return 1.2e4;
  return 0;
}

function getRelevantEmpties(board) {
  const map = new Map();
  let hasStone = false;
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (!board[r][c]) continue;
      hasStone = true;
      for (let dr = -CAND_RADIUS; dr <= CAND_RADIUS; dr++) {
        for (let dc = -CAND_RADIUS; dc <= CAND_RADIUS; dc++) {
          const nr = r + dr;
          const nc = c + dc;
          if (inBounds(nr, nc) && board[nr][nc] === 0) {
            map.set(`${nr},${nc}`, { row: nr, col: nc });
          }
        }
      }
    }
  }
  if (!hasStone) return [{ row: 7, col: 7 }];
  return Array.from(map.values());
}

function getCandidateMoves(board) {
  return getRelevantEmpties(board);
}

function opponentMaxThreat(board, me) {
  const opp = opponent(me);
  let max = 0;
  for (const m of getRelevantEmpties(board)) {
    const lv = threatLevel(analyzePlacement(board, m.row, m.col, opp));
    if (lv > max) max = lv;
  }
  return max;
}

function scanBestMove(board, color, minLevel) {
  let best = null;
  let bestLevel = minLevel - 0.01;
  for (const m of getCandidateMoves(board)) {
    const info = analyzePlacement(board, m.row, m.col, color);
    const lv = threatLevel(info);
    if (lv >= minLevel && lv > bestLevel) {
      bestLevel = lv;
      best = m;
    }
  }
  return best;
}

function scanBestBlock(board, me, minLevel) {
  const opp = opponent(me);
  let best = null;
  let bestLevel = minLevel - 0.01;
  let bestH = -Infinity;
  for (const m of getCandidateMoves(board)) {
    const info = analyzePlacement(board, m.row, m.col, opp);
    const lv = threatLevel(info);
    if (lv < minLevel) continue;
    const h = moveHeuristic(board, m.row, m.col, me, false);
    if (lv > bestLevel || (lv === bestLevel && h > bestH)) {
      bestLevel = lv;
      best = m;
      bestH = h;
    }
  }
  return best;
}

function findBestAttack(board, color, minScore) {
  let best = null;
  let bestScore = minScore;
  for (const m of getCandidateMoves(board)) {
    const info = analyzePlacement(board, m.row, m.col, color);
    const sc = attackScore(info);
    if (sc > bestScore) {
      bestScore = sc;
      best = m;
    }
  }
  return best;
}

function moveHeuristic(board, r, c, color, aggressive) {
  const me = analyzePlacement(board, r, c, color);
  const def = analyzePlacement(board, r, c, opponent(color));
  const center = (BOARD_SIZE - 1) / 2;
  const dist = Math.abs(r - center) + Math.abs(c - center);
  const offense = attackScore(me) + threatLevel(me) * 5e5;
  const defLv = defenseThreatLevel(def, aggressive);
  const defense = defLv * (aggressive ? EVAL_WEIGHTS.defenseAggr : EVAL_WEIGHTS.defenseNorm);
  return offense + defense + (EVAL_WEIGHTS.center - dist);
}

function orderedCandidates(board, color, limit, aggressive) {
  return getCandidateMoves(board)
    .map((m) => ({ m, h: moveHeuristic(board, m.row, m.col, color, aggressive) }))
    .sort((a, b) => b.h - a.h)
    .slice(0, limit)
    .map((x) => x.m);
}

/** 攻方若下在空点可立即成五的必防点（VCF 防守枚举） */
function getMandatoryBlocks(board, attacker) {
  const blocks = [];
  const seen = new Set();
  for (const m of getRelevantEmpties(board)) {
    board[m.row][m.col] = attacker;
    const win = checkWin(board, m.row, m.col, attacker);
    board[m.row][m.col] = 0;
    if (!win) continue;
    const k = `${m.row},${m.col}`;
    if (!seen.has(k)) {
      seen.add(k);
      blocks.push(m);
    }
  }
  return blocks;
}

/** 攻方下一手可成五 / 活四 / 双活三的必防点（VCT 防守枚举） */
function getUrgentThreatPoints(board, attacker) {
  const pts = [];
  const seen = new Set();
  for (const m of getRelevantEmpties(board)) {
    board[m.row][m.col] = attacker;
    let urgent = checkWin(board, m.row, m.col, attacker);
    if (!urgent) {
      const info = analyzePlacement(board, m.row, m.col, attacker);
      urgent = info.openFour || info.openThree >= 2;
    }
    board[m.row][m.col] = 0;
    if (!urgent) continue;
    const k = `${m.row},${m.col}`;
    if (!seen.has(k)) {
      seen.add(k);
      pts.push(m);
    }
  }
  return pts;
}

function searchVC(board, color, depth, deadline, mode) {
  if (depth <= 0 || Date.now() >= deadline) return null;
  const opp = opponent(color);
  const isVct = mode === 'vct';
  const attacks = orderedCandidates(board, color, 24, true);

  for (const m of attacks) {
    const info = analyzePlacement(board, m.row, m.col, color);
    if (info.win) return m;
    if (isVct) {
      if (!info.openFour && !info.rushFour && info.openThree < 1) continue;
    } else if (!info.openFour && !info.rushFour) {
      continue;
    }

    board[m.row][m.col] = color;
    const defenses = isVct ? getUrgentThreatPoints(board, color) : getMandatoryBlocks(board, color);
    board[m.row][m.col] = 0;
    if (defenses.length === 0) return m;

    board[m.row][m.col] = color;
    let allBlocked = true;
    for (const d of defenses) {
      board[d.row][d.col] = opp;
      const next = searchVC(board, color, depth - 1, deadline, mode);
      board[d.row][d.col] = 0;
      if (!next) {
        allBlocked = false;
        break;
      }
    }
    board[m.row][m.col] = 0;
    if (allBlocked) return m;
  }
  return null;
}

/** 抢占对手最强威胁点（双活三、活四等） */
function scanBlockKeyPoint(board, me, minLevel) {
  const opp = opponent(me);
  let key = null;
  let keyLv = minLevel - 0.01;
  for (const m of getCandidateMoves(board)) {
    const lv = threatLevel(analyzePlacement(board, m.row, m.col, opp));
    if (lv > keyLv) {
      keyLv = lv;
      key = m;
    }
  }
  return keyLv >= minLevel ? key : null;
}

function evaluateBoard(board, color, aggressive) {
  const opp = opponent(color);
  let score = 0;
  const defW = aggressive ? EVAL_WEIGHTS.defenseAggr : EVAL_WEIGHTS.defenseNorm;
  for (const m of getRelevantEmpties(board)) {
    const meInfo = analyzePlacement(board, m.row, m.col, color);
    const oppInfo = analyzePlacement(board, m.row, m.col, opp);
    score += attackScore(meInfo) + threatLevel(meInfo) * EVAL_WEIGHTS.threat;
    score -= attackScore(oppInfo) + defenseThreatLevel(oppInfo, aggressive) * defW;
  }
  return score;
}

function negamax(board, color, depth, alpha, beta, deadline, nodeLimit, aggressive) {
  if (Date.now() >= deadline) return evaluateBoard(board, color, aggressive);
  if (depth <= 0) return evaluateBoard(board, color, aggressive);

  const opp = opponent(color);
  const cands = orderedCandidates(board, color, nodeLimit, aggressive);
  let best = -INF;

  for (const m of cands) {
    board[m.row][m.col] = color;
    if (checkWin(board, m.row, m.col, color)) {
      board[m.row][m.col] = 0;
      return INF - (MAX_DEPTH - depth);
    }
    const val = -negamax(board, opp, depth - 1, -beta, -alpha, deadline, Math.max(10, nodeLimit - 2), aggressive);
    board[m.row][m.col] = 0;
    if (val > best) best = val;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best === -INF ? evaluateBoard(board, color, aggressive) : best;
}

function iterativeSearch(board, color, deadline, aggressive) {
  const cands = orderedCandidates(board, color, 20, aggressive);
  if (!cands.length) return { row: 7, col: 7 };

  const maxDepth = activeSearchCtx().maxDepth ?? MAX_DEPTH;
  let bestMove = cands[0];
  for (let depth = 2; depth <= maxDepth; depth++) {
    if (Date.now() >= deadline) break;
    let layerBest = bestMove;
    let layerScore = -INF;
    let done = true;

    for (const m of cands) {
      if (Date.now() >= deadline) {
        done = false;
        break;
      }
      board[m.row][m.col] = color;
      if (checkWin(board, m.row, m.col, color)) {
        board[m.row][m.col] = 0;
        return m;
      }
      const score = -negamax(board, opponent(color), depth - 1, -INF, INF, deadline, 16, aggressive);
      board[m.row][m.col] = 0;
      if (score > layerScore) {
        layerScore = score;
        layerBest = m;
      }
    }
    if (done) bestMove = layerBest;
  }
  return bestMove;
}

function findBestMove(board, color, opts = {}) {
  _searchCtx = {
    maxDepth: opts.maxDepth ?? MAX_DEPTH,
    timeLimitMs: opts.timeLimitMs ?? TIME_LIMIT_MS
  };

  try {
    const opp = opponent(color);
    const deadline = Date.now() + (activeSearchCtx().timeLimitMs ?? TIME_LIMIT_MS);
    const oppThreat = opponentMaxThreat(board, color);
    const aggressive = oppThreat < 2;

    const win = scanBestMove(board, color, 5);
    if (win) return win;

    const blockWin = scanBestMove(board, opp, 5);
    if (blockWin) return blockWin;

    const oppOpenFour = scanBestBlock(board, color, 4);
    if (oppOpenFour) return oppOpenFour;

    const myOpenFour = scanBestMove(board, color, 4);
    if (myOpenFour) return myOpenFour;

    const oppLiveThree = scanBestBlock(board, color, 3);
    if (oppLiveThree) return oppLiveThree;

    const blockDoubleThree = scanBlockKeyPoint(board, color, 3.5);
    if (blockDoubleThree) return blockDoubleThree;

    const oppRushFour = scanBestBlock(board, color, 2.5);
    if (oppRushFour) return oppRushFour;

    const myRushFour = scanBestMove(board, color, 2.5);
    if (myRushFour) return myRushFour;

    const myThree = scanBestMove(board, color, 3);
    if (myThree) return myThree;

    const vct = searchVC(board, color, 12, deadline, 'vct');
    if (vct) return vct;

    const blockVct = searchVC(board, opp, 10, deadline, 'vct');
    if (blockVct) return blockVct;

    const vcf = searchVC(board, color, 16, deadline, 'vcf');
    if (vcf) return vcf;

    const blockVcf = searchVC(board, opp, 12, deadline, 'vcf');
    if (blockVcf) return blockVcf;

    const build = findBestAttack(board, color, 1e4);
    if (build && aggressive) return build;

    return iterativeSearch(board, color, deadline, aggressive);
  } finally {
    _searchCtx = null;
  }
}

module.exports = {
  BOARD_SIZE,
  checkWin,
  evaluateBoard,
  findBestMove
};
