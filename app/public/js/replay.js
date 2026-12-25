/**
 * 独立棋谱复盘回放逻辑（五子棋 15x15 / 围棋 19x19 含提子 / 中国象棋 9x10 含翻转）
 * 阶段 84：接入 BoardVisuals（HiDPI / 4 套棋盘主题 / 坐标刻度 / 象棋花标与 wood·contrast 双风格）+ 纯前端导出棋谱
 */
(function () {
  'use strict';
  const {
    pad2, formatDateOnly, playerNameBySide, replayResultText, sgfEscape, sgfCoord, buildSgfText, gomokuCoordText, buildGomokuText, xqMoveText, buildXiangqiText, sanitizeId, downloadText, goCoordText, placeGoStone, xiangqiPieceSide, countXiangqiBetween, isValidXiangqiTrialMove, createXiangqiInitialBoard, getGoGroup, formatCandidateScoreText, drawReplayCandidateText, formatGomokuAdvantage, normalizeGomokuPv, normalizeReplayXiangqiPoint, normalizeReplayXiangqiPv, normalizeReplayCandidates
  } = window.ReplayBoard || {};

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
  const CHART_GAMES = ['go', 'gomoku', 'xiangqi'];
  const TRIAL_GAMES = ['go', 'gomoku', 'xiangqi'];

  let matchData = null;
  let gameType = '';
  let moves = [];
  let snapshots = []; // 预推演每一步快照，切步 O(1) 无卡顿
  let currentStep = 0;
  let playingTimer = null;
  let playSpeedMs = 800;
  let flippedXiangqi = false;
  let fallbackMoveNumberMode = 'none';

  let evalHistory = [];
  let evalPointsCache = null;
  let trialMode = false;
  let trialBaseStep = 0;
  let trialBranch = [];
  let trialDepth = 0;
  let trialBoard = null;
  let trialNumbers = null;
  let trialLastMove = null;
  let trialNextColor = 1;
  let trialSelected = null;

  let canvas = null;
  let ctx = null;
  let blunderSteps = [];
  let aiAnalysisEnabled = false;
  let aiCandidates = [];
  let hoveredCandidate = null;
  let analysisTimer = null;
  let analysisSeq = 0;
  let analysisAbort = null;
  let analysisInFlight = false;
  let lastAnalysisKey = '';

  const replayState = {
    get matchData() { return matchData; }, set matchData(v) { matchData = v; },
    get gameType() { return gameType; }, set gameType(v) { gameType = v; },
    get moves() { return moves; }, set moves(v) { moves = v; },
    get snapshots() { return snapshots; }, set snapshots(v) { snapshots = v; },
    get currentStep() { return currentStep; }, set currentStep(v) { currentStep = v; },
    get playingTimer() { return playingTimer; }, set playingTimer(v) { playingTimer = v; },
    get playSpeedMs() { return playSpeedMs; }, set playSpeedMs(v) { playSpeedMs = v; },
    get flippedXiangqi() { return flippedXiangqi; }, set flippedXiangqi(v) { flippedXiangqi = v; },
    get fallbackMoveNumberMode() { return fallbackMoveNumberMode; }, set fallbackMoveNumberMode(v) { fallbackMoveNumberMode = v; },
    get evalHistory() { return evalHistory; }, set evalHistory(v) { evalHistory = v; },
    get evalPointsCache() { return evalPointsCache; }, set evalPointsCache(v) { evalPointsCache = v; },
    get trialMode() { return trialMode; }, set trialMode(v) { trialMode = v; },
    get trialBaseStep() { return trialBaseStep; }, set trialBaseStep(v) { trialBaseStep = v; },
    get trialBranch() { return trialBranch; }, set trialBranch(v) { trialBranch = v; },
    get trialDepth() { return trialDepth; }, set trialDepth(v) { trialDepth = v; },
    get trialBoard() { return trialBoard; }, set trialBoard(v) { trialBoard = v; },
    get trialNumbers() { return trialNumbers; }, set trialNumbers(v) { trialNumbers = v; },
    get trialLastMove() { return trialLastMove; }, set trialLastMove(v) { trialLastMove = v; },
    get trialNextColor() { return trialNextColor; }, set trialNextColor(v) { trialNextColor = v; },
    get trialSelected() { return trialSelected; }, set trialSelected(v) { trialSelected = v; },
    get canvas() { return canvas; }, set canvas(v) { canvas = v; },
    get ctx() { return ctx; }, set ctx(v) { ctx = v; },
    get blunderSteps() { return blunderSteps; }, set blunderSteps(v) { blunderSteps = v; },
    get aiAnalysisEnabled() { return aiAnalysisEnabled; }, set aiAnalysisEnabled(v) { aiAnalysisEnabled = v; },
    get aiCandidates() { return aiCandidates; }, set aiCandidates(v) { aiCandidates = v; },
    get hoveredCandidate() { return hoveredCandidate; }, set hoveredCandidate(v) { hoveredCandidate = v; },
    get analysisTimer() { return analysisTimer; }, set analysisTimer(v) { analysisTimer = v; },
    get analysisSeq() { return analysisSeq; }, set analysisSeq(v) { analysisSeq = v; },
    get analysisAbort() { return analysisAbort; }, set analysisAbort(v) { analysisAbort = v; },
    get analysisInFlight() { return analysisInFlight; }, set analysisInFlight(v) { analysisInFlight = v; },
    get lastAnalysisKey() { return lastAnalysisKey; }, set lastAnalysisKey(v) { lastAnalysisKey = v; }
  };

  const replayView = window.ReplayRender.create({
    state: replayState,
    cloneBoard, createEmptyBoard, createXiangqiInitialBoard, getGoGroup, placeGoStone,
    xiangqiPieceSide, isValidXiangqiTrialMove, xqMoveText, gomokuCoordText, goCoordText,
    formatCandidateScoreText, drawReplayCandidateText, formatGomokuAdvantage,
    GO_COLS, GOMOKU_COLS, CN_NUMS, XIANGQI_CHARS, TRIAL_GAMES,
    drawReplayAiCandidates: (...args) => drawReplayAiCandidates(...args),
    drawReplayHoveredPv: (...args) => drawReplayHoveredPv(...args),
    replayNextColorForSnapshot: (...args) => replayNextColorForSnapshot(...args),
    currentReplaySnapshot: (...args) => currentReplaySnapshot(...args),
    eventToReplayCell: (...args) => eventToReplayCell(...args),
    renderEvalChart: (...args) => renderEvalChart(...args),
    getEvalPoints: (...args) => getEvalPoints(...args),
    updateReplayAiButton: (...args) => updateReplayAiButton(...args),
    scheduleReplayAnalysis: (...args) => scheduleReplayAnalysis(...args)
  });
  const {
    buildSnapshots, getBoardPrefs, currentMoveNumberMode, shouldShowReplayNumber, drawReplayMoveNumber,
    currentBoardTheme, setupCanvas, paintBoardBackground, drawStone, lastMovePalette, renderGomokuOrGo,
    drawXiangqiPositionMarks, drawXiangqiPiece, replayXiangqiBadge, drawReplayXiangqiCandidates,
    drawReplayXiangqiHoveredPv, renderXiangqi, rebuildTrialBoard, trialMoveLabel, buildTrialSnapshot,
    clearTrialFlags, resetTrialState, updateTrialControls, renderTrialTree, setTrialDepth,
    enterTrialMode, exitTrialMode, handleTrialBoardClick, renderCurrentStep
  } = replayView;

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

  // ===================== 阶段 85：胜率曲线纯函数（可单测复用） =====================
  const BAD_MOVE_THRESHOLD = 10;

  function toFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  function normalizeEngineScore(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const type = raw.type === 'cp' || raw.type === 'mate' ? raw.type : null;
    const value = Number(raw.value);
    if (!type || !Number.isFinite(value)) return null;
    return { type, value };
  }

  function normalizeEvalHistory(raw) {
    if (!Array.isArray(raw)) return [];
    const byMove = new Map();
    for (let i = 0; i < raw.length; i++) {
      const entry = raw[i];
      if (!entry || typeof entry !== 'object') continue;
      const winrate = toFiniteNumber(entry.firstSideWinrate);
      if (winrate === null) continue;
      const rawMove = Number(entry.moveCount);
      if (!Number.isFinite(rawMove) || rawMove < 0) continue;
      const moveCount = Math.floor(rawMove);
      byMove.set(moveCount, {
        moveCount,
        firstSideWinrate: Math.max(0, Math.min(100, winrate)),
        scoreLead: toFiniteNumber(entry.scoreLead),
        score: normalizeEngineScore(entry.score)
      });
    }
    return Array.from(byMove.values()).sort((a, b) => a.moveCount - b.moveCount);
  }

  function badMoveThreshold(delta) {
    const d = Number(delta);
    return Number.isFinite(d) && Math.abs(d) >= BAD_MOVE_THRESHOLD;
  }

  function isBadMove(prevWinrate, nextWinrate) {
    const a = toFiniteNumber(prevWinrate);
    const b = toFiniteNumber(nextWinrate);
    if (a === null || b === null) return false;
    return badMoveThreshold(b - a);
  }

  function buildEvalPoints(raw) {
    const list = normalizeEvalHistory(raw);
    const points = [];
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      const prev = i > 0 ? list[i - 1] : null;
      const delta = prev ? cur.firstSideWinrate - prev.firstSideWinrate : 0;
      points.push({
        moveCount: cur.moveCount,
        firstSideWinrate: cur.firstSideWinrate,
        scoreLead: cur.scoreLead,
        score: cur.score || null,
        delta,
        bad: prev ? badMoveThreshold(delta) : false
      });
    }
    return points;
  }

  function findBadMoves(raw) {
    return buildEvalPoints(raw).filter((p) => p.bad);
  }

  function stepFromChartClick(clientX, rectLeft, rectWidth, totalMoves) {
    const total = Number(totalMoves);
    const width = Number(rectWidth);
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(width) || width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (Number(clientX) - Number(rectLeft)) / width));
    return Math.round(ratio * total);
  }

  function formatScoreLeadText(scoreLead) {
    const n = toFiniteNumber(scoreLead);
    if (n === null) return '';
    if (n > 0) return `黑 +${n.toFixed(1)} 目`;
    if (n < 0) return `白 +${Math.abs(n).toFixed(1)} 目`;
    return '黑 0.0 目';
  }

  function extractEvalHistory(match) {
    if (!match || typeof match !== 'object') return [];
    if (match.replay && Array.isArray(match.replay.evalHistory)) return match.replay.evalHistory;
    if (Array.isArray(match.evalHistory)) return match.evalHistory;
    return [];
  }

  // ===================== 阶段 86：复盘持续 AI 分析 / PV 悬停 / 恶手跳转 =====================
  function normalizeGoMoveForAnalyze(raw, idx) {
    if (!raw) return null;
    let color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined));
    if (color !== 1 && color !== 2) color = idx % 2 === 0 ? 1 : 2;
    const isPass = !!raw.pass
      || (Array.isArray(raw) && (Number(raw[0]) < 0 || Number(raw[1]) < 0))
      || Number(raw.row) < 0 || Number(raw.col) < 0;
    if (isPass) return { row: -1, col: -1, color, pass: true };
    const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
    const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 18 || col < 0 || col > 18) return null;
    return { row, col, color, pass: false };
  }

  function buildGoAnalyzePayload() {
    if (gameType !== 'go') return null;
    const baseStep = trialMode ? trialBaseStep : currentStep;
    const limit = Math.max(0, Math.min(moves.length, baseStep));
    const merged = [];
    for (let i = 0; i < limit; i++) {
      const mv = normalizeGoMoveForAnalyze(moves[i], i);
      if (mv) merged.push(mv);
    }
    if (trialMode) {
      const depth = Math.max(0, Math.min(trialBranch.length, trialDepth));
      for (let i = 0; i < depth; i++) {
        const m = trialBranch[i];
        if (!m) continue;
        merged.push({
          row: Number(m.row),
          col: Number(m.col),
          color: Number(m.color) === 2 ? 2 : 1,
          pass: false
        });
      }
    }
    const currentColor = merged.length % 2 === 0 ? 1 : 2;
    const key = `${merged.map((m) => `${m.row},${m.col},${m.color},${m.pass ? 1 : 0}`).join('|')}#${currentColor}`;
    return { moves: merged, currentColor, key };
  }

  function normalizeGomokuReplayMove(raw, idx) {
    if (!raw) return null;
    const row = Number(raw.row ?? raw.r ?? (Array.isArray(raw) ? raw[0] : -1));
    const col = Number(raw.col ?? raw.c ?? (Array.isArray(raw) ? raw[1] : -1));
    let color = Number(raw.color ?? (Array.isArray(raw) ? raw[2] : undefined));
    if (color !== 1 && color !== 2) color = idx % 2 === 0 ? 1 : 2;
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) return null;
    return { row, col, color };
  }

  function buildGomokuAnalyzePayload() {
    if (gameType !== 'gomoku') return null;
    const baseStep = trialMode ? trialBaseStep : currentStep;
    const limit = Math.max(0, Math.min(moves.length, baseStep));
    const merged = [];
    for (let i = 0; i < limit; i++) {
      const mv = normalizeGomokuReplayMove(moves[i], i);
      if (mv) merged.push(mv);
    }
    if (trialMode) {
      const depth = Math.max(0, Math.min(trialBranch.length, trialDepth));
      for (let i = 0; i < depth; i++) {
        const m = trialBranch[i];
        if (!m) continue;
        const row = Number(m.row);
        const col = Number(m.col);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > 14 || col < 0 || col > 14) continue;
        merged.push({ row, col, color: Number(m.color) === 2 ? 2 : 1 });
      }
    }
    const currentColor = merged.length % 2 === 0 ? 1 : 2;
    const key = `${merged.map((m) => `${m.row},${m.col},${m.color}`).join('|')}#${currentColor}`;
    return { url: '/api/gomoku/analyze', body: { moves: merged, currentColor }, key };
  }

  function buildXiangqiAnalyzePayload() {
    if (gameType !== 'xiangqi') return null;
    const snap = currentReplaySnapshot();
    if (!snap || !Array.isArray(snap.board)) return null;
    const board = snap.board.map((row) => Array.isArray(row) ? row.map((v) => Number(v) || 0) : []);
    if (board.length !== 10 || board.some((row) => row.length !== 9)) return null;
    const mc = snap.moveCount != null && Number.isFinite(Number(snap.moveCount))
      ? Number(snap.moveCount)
      : (trialMode ? trialBaseStep + trialDepth : currentStep);
    let currentColor;
    if (trialMode) currentColor = trialNextColor === 2 ? 2 : 1;
    else currentColor = (Number.isFinite(mc) ? mc : currentStep) % 2 === 0 ? 1 : 2;
    const key = `${board.map((row) => row.join(',')).join('|')}#${currentColor}`;
    return { url: '/api/xiangqi/analyze', body: { board, currentColor }, key };
  }

  function buildReplayAnalyzePayload() {
    if (gameType === 'go') {
      const p = buildGoAnalyzePayload();
      if (!p) return null;
      return { url: '/api/go/analyze', body: { moves: p.moves, currentColor: p.currentColor }, key: p.key };
    }
    if (gameType === 'gomoku') return buildGomokuAnalyzePayload();
    if (gameType === 'xiangqi') return buildXiangqiAnalyzePayload();
    return null;
  }

  function updateReplayAiButton() {
    const btn = document.getElementById('btnAiAnalysis');
    if (!btn) return;
    const visible = CHART_GAMES.includes(gameType) && snapshots.length > 0;
    btn.classList.toggle('hidden', !visible);
    btn.textContent = analysisInFlight ? 'AI 分析中...' : (aiAnalysisEnabled ? '关闭 AI 分析' : '开启 AI 分析');
    btn.setAttribute('aria-pressed', aiAnalysisEnabled ? 'true' : 'false');
    btn.classList.toggle('active', aiAnalysisEnabled);
  }

  function clearReplayAnalysisTimer() {
    if (analysisTimer) {
      clearTimeout(analysisTimer);
      analysisTimer = null;
    }
  }

  function abortReplayAnalysisRequest() {
    if (analysisAbort) {
      try { analysisAbort.abort(); } catch (_) {}
      analysisAbort = null;
    }
  }

  function disableReplayAiAnalysis() {
    aiAnalysisEnabled = false;
    clearReplayAnalysisTimer();
    abortReplayAnalysisRequest();
    analysisSeq += 1;
    analysisInFlight = false;
    lastAnalysisKey = '';
    aiCandidates = [];
    hoveredCandidate = null;
    updateReplayAiButton();
    if (snapshots.length && ctx) renderCurrentStep(false, true);
  }

  function enableReplayAiAnalysis() {
    if (!CHART_GAMES.includes(gameType) || !snapshots.length) return;
    aiAnalysisEnabled = true;
    hoveredCandidate = null;
    lastAnalysisKey = '';
    updateReplayAiButton();
    scheduleReplayAnalysis(0);
  }

  function scheduleReplayAnalysis(delayMs) {
    if (!aiAnalysisEnabled || !CHART_GAMES.includes(gameType) || !snapshots.length) return;
    clearReplayAnalysisTimer();
    const wait = Number.isFinite(Number(delayMs)) ? Math.max(0, Number(delayMs)) : 200;
    analysisTimer = setTimeout(() => {
      analysisTimer = null;
      requestReplayAnalysis();
    }, wait);
  }

  function requestReplayAnalysis() {
    if (!aiAnalysisEnabled || !CHART_GAMES.includes(gameType) || !snapshots.length) return;
    const payload = buildReplayAnalyzePayload();
    if (!payload || payload.key === lastAnalysisKey) return;
    lastAnalysisKey = payload.key;
    const seq = ++analysisSeq;
    abortReplayAnalysisRequest();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    analysisAbort = controller;
    analysisInFlight = true;
    updateReplayAiButton();
    const fetchFn = typeof authFetch === 'function' ? authFetch : fetch;
    const opts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload.body)
    };
    if (typeof authFetch !== 'function') opts.credentials = 'include';
    if (controller) opts.signal = controller.signal;
    Promise.resolve()
      .then(() => fetchFn(payload.url, opts))
      .then((res) => {
        if (!res || !res.ok) return null;
        return res.json().catch(() => null);
      })
      .then((data) => {
        if (seq !== analysisSeq || !aiAnalysisEnabled) return;
        analysisInFlight = false;
        analysisAbort = null;
        updateReplayAiButton();
        aiCandidates = normalizeReplayCandidates(data);
        hoveredCandidate = null;
        if (snapshots.length && ctx) renderCurrentStep(false, true);
      })
      .catch(() => {
        if (seq !== analysisSeq || !aiAnalysisEnabled) return;
        analysisInFlight = false;
        analysisAbort = null;
        aiCandidates = [];
        hoveredCandidate = null;
        lastAnalysisKey = '';
        updateReplayAiButton();
        if (snapshots.length && ctx) renderCurrentStep(false, true);
      });
  }

  function drawReplayAiCandidates(pad, cell, board, radius) {
    if (!aiAnalysisEnabled || !aiCandidates.length || gameType === 'xiangqi') return;
    const palette = gameType === 'gomoku'
      ? [
          { stroke: 'rgba(34, 197, 94, 0.85)', fill: 'rgba(34, 197, 94, 0.22)' },
          { stroke: 'rgba(59, 130, 246, 0.78)', fill: 'rgba(59, 130, 246, 0.20)' },
          { stroke: 'rgba(249, 115, 22, 0.75)', fill: 'rgba(249, 115, 22, 0.20)' }
        ]
      : [
          { stroke: 'rgba(16, 185, 129, 0.95)', fill: 'rgba(16, 185, 129, 0.22)' },
          { stroke: 'rgba(59, 130, 246, 0.95)', fill: 'rgba(59, 130, 246, 0.20)' },
          { stroke: 'rgba(245, 158, 11, 0.95)', fill: 'rgba(245, 158, 11, 0.20)' },
          { stroke: 'rgba(156, 163, 175, 0.95)', fill: 'rgba(156, 163, 175, 0.20)' }
        ];
    for (let i = 0; i < aiCandidates.length; i++) {
      const cand = aiCandidates[i];
      if (!cand) continue;
      if (board && board[cand.row] && board[cand.row][cand.col] !== 0) continue;
      const x = pad + cand.col * cell;
      const y = pad + cand.row * cell;
      const colors = palette[Math.min(i, palette.length - 1)];
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, radius + cell * 0.02, 0, Math.PI * 2);
      ctx.fillStyle = colors.fill;
      ctx.fill();
      ctx.strokeStyle = colors.stroke;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      const wrText = typeof cand.winratePct === 'number' && Number.isFinite(cand.winratePct) ? `${Math.round(cand.winratePct)}%` : '';
      const scText = gameType === 'gomoku'
        ? formatGomokuAdvantage(cand.score)
        : (typeof cand.scoreLead === 'number' && Number.isFinite(cand.scoreLead) ? formatCandidateScoreText(cand.scoreLead) : '');
      if (wrText || scText) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';
        if (wrText && scText) {
          drawReplayCandidateText(wrText, x, y - 5, 9);
          drawReplayCandidateText(scText, x, y + 6, 8);
        } else {
          drawReplayCandidateText(wrText || scText, x, y, 9);
        }
      }
      ctx.restore();
    }
  }

  function replayNextColorForSnapshot(snap) {
    if (trialMode && TRIAL_GAMES.includes(gameType)) return trialNextColor === 2 ? 2 : 1;
    const mc = snap && typeof snap.moveCount === 'number' ? snap.moveCount : currentStep;
    return mc % 2 === 0 ? 1 : 2;
  }

  function drawReplayHoveredPv(pad, cell, board, radius, snap) {
    if (!aiAnalysisEnabled || !hoveredCandidate || !aiCandidates.length) return;
    if (gameType === 'xiangqi') return;
    const cand = aiCandidates[hoveredCandidate.index];
    if (!cand || !Array.isArray(cand.pv) || !cand.pv.length) return;
    if (gameType === 'gomoku') {
      if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawGomokuPv !== 'function') return;
      BoardVisuals.drawGomokuPv(
        ctx,
        cand.pv,
        replayNextColorForSnapshot(snap),
        (row, col) => ({ x: pad + col * cell, y: pad + row * cell }),
        radius
      );
      return;
    }
    if (typeof BoardVisuals === 'undefined' || !BoardVisuals || typeof BoardVisuals.drawPvVariation !== 'function') return;
    BoardVisuals.drawPvVariation(
      ctx,
      cand.pv,
      replayNextColorForSnapshot(snap),
      (row, col) => ({ x: pad + col * cell, y: pad + row * cell }),
      radius,
      board
    );
  }

  function currentReplaySnapshot() {
    if (!snapshots.length) return null;
    const idx = Math.max(0, Math.min(snapshots.length - 1, currentStep));
    return (trialMode && TRIAL_GAMES.includes(gameType)) ? buildTrialSnapshot() : snapshots[idx];
  }

  function eventToReplayLogical(e) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    let logicalW = 680;
    let logicalH = 680;
    if (gameType === 'gomoku') {
      logicalW = 38 * 2 + 38 * 14;
      logicalH = logicalW;
    } else if (gameType === 'xiangqi') {
      logicalW = 56 * 2 + 56 * 8;
      logicalH = 56 * 2 + 56 * 9;
    }
    return {
      x: (e.clientX - rect.left) * (logicalW / rect.width),
      y: (e.clientY - rect.top) * (logicalH / rect.height)
    };
  }

  function eventToReplayCell(e) {
    const pt = eventToReplayLogical(e);
    if (!pt) return null;
    if (gameType === 'go') {
      const cell = 34;
      const pad = 34;
      const col = Math.round((pt.x - pad) / cell);
      const row = Math.round((pt.y - pad) / cell);
      if (row < 0 || row >= 19 || col < 0 || col >= 19) return null;
      return { row, col };
    }
    if (gameType === 'gomoku') {
      const cell = 38;
      const pad = 38;
      const col = Math.round((pt.x - pad) / cell);
      const row = Math.round((pt.y - pad) / cell);
      if (row < 0 || row >= 15 || col < 0 || col >= 15) return null;
      return { row, col };
    }
    if (gameType === 'xiangqi') {
      const cell = 56;
      const pad = 56;
      const dc = Math.round((pt.x - pad) / cell);
      const dr = Math.round((pt.y - pad) / cell);
      if (dc < 0 || dc > 8 || dr < 0 || dr > 9) return null;
      if (flippedXiangqi) return { row: 9 - dr, col: 8 - dc };
      return { row: dr, col: dc };
    }
    return null;
  }

  function eventToReplayGoCell(e) {
    if (gameType !== 'go') return null;
    return eventToReplayCell(e);
  }

  function replayXiangqiCellPixel(row, col) {
    const cell = 56;
    const padX = 56;
    const padY = 56;
    const dc = flippedXiangqi ? (8 - col) : col;
    const dr = flippedXiangqi ? (9 - row) : row;
    return { x: padX + dc * cell, y: padY + dr * cell, cell };
  }

  function findReplayCandidateIndexAt(e) {
    if (!aiCandidates.length) return -1;
    const snap = currentReplaySnapshot();
    const board = snap && snap.board;
    if (gameType === 'xiangqi') {
      const pt = eventToReplayLogical(e);
      if (!pt) return -1;
      const threshold = 56 * 0.45;
      for (let i = 0; i < aiCandidates.length; i++) {
        const c = aiCandidates[i];
        if (!c || !c.from || !c.to) continue;
        const fp = replayXiangqiCellPixel(c.from.row, c.from.col);
        const tp = replayXiangqiCellPixel(c.to.row, c.to.col);
        if (Math.hypot(pt.x - fp.x, pt.y - fp.y) < threshold || Math.hypot(pt.x - tp.x, pt.y - tp.y) < threshold) return i;
      }
      return -1;
    }
    const cell = eventToReplayCell(e);
    if (!cell) return -1;
    for (let i = 0; i < aiCandidates.length; i++) {
      const c = aiCandidates[i];
      if (!c || c.row !== cell.row || c.col !== cell.col) continue;
      if (board && board[c.row] && board[c.row][c.col] !== 0) continue;
      return i;
    }
    return -1;
  }

  function findReplayCandidateAtCell(cell) {
    if (!cell || !aiCandidates.length || gameType === 'xiangqi') return -1;
    const snap = currentReplaySnapshot();
    const board = snap && snap.board;
    for (let i = 0; i < aiCandidates.length; i++) {
      const c = aiCandidates[i];
      if (!c || c.row !== cell.row || c.col !== cell.col) continue;
      if (board && board[c.row] && board[c.row][c.col] !== 0) continue;
      return i;
    }
    return -1;
  }

  function onReplayBoardMouseMove(e) {
    if (!TRIAL_GAMES.includes(gameType) || !aiCandidates.length) return;
    const cell = eventToReplayCell(e);
    const idx = findReplayCandidateIndexAt(e);
    const next = idx >= 0 && cell ? { index: idx, row: cell.row, col: cell.col } : null;
    const prev = hoveredCandidate;
    const changed = (!!prev !== !!next)
      || (prev && next && (prev.index !== next.index || prev.row !== next.row || prev.col !== next.col));
    if (!changed) return;
    hoveredCandidate = next;
    renderCurrentStep(false, true);
  }

  function onReplayBoardMouseLeave() {
    if (!hoveredCandidate) return;
    hoveredCandidate = null;
    renderCurrentStep(false, true);
  }

  function updateBlunderButtons(points) {
    const prevBtn = document.getElementById('btnPrevBlunder');
    const nextBtn = document.getElementById('btnNextBlunder');
    const list = Array.isArray(points) ? points : [];
    blunderSteps = CHART_GAMES.includes(gameType) ? list.filter((p) => p.bad).map((p) => p.moveCount) : [];
    const show = blunderSteps.length > 0;
    if (prevBtn) {
      prevBtn.classList.toggle('hidden', !show);
      const prevStep = blunderSteps.slice().reverse().find((s) => s < currentStep);
      prevBtn.disabled = !show || prevStep === undefined;
    }
    if (nextBtn) {
      nextBtn.classList.toggle('hidden', !show);
      const nextStep = blunderSteps.find((s) => s > currentStep);
      nextBtn.disabled = !show || nextStep === undefined;
    }
  }

  function jumpBlunder(direction) {
    if (!blunderSteps.length) return;
    const target = direction < 0
      ? blunderSteps.slice().reverse().find((s) => s < currentStep)
      : blunderSteps.find((s) => s > currentStep);
    if (target === undefined) return;
    goToStep(target, true);
  }

  const MOVE_MODE_ORDER = ['none', 'last1', 'last10', 'all'];
  const MOVE_MODE_TEXT = { none: '🔢 手数：关', last1: '🔢 手数：最后', last10: '🔢 手数：近10', all: '🔢 手数：全部' };

  function updateNumberToggleBtn() {
    const btn = document.getElementById('btnToggleNumbers');
    if (!btn) return;
    const mode = currentMoveNumberMode(gameType || 'go');
    btn.textContent = MOVE_MODE_TEXT[mode] || MOVE_MODE_TEXT.none;
    btn.classList.toggle('active', mode !== 'none');
  }

  function setMoveNumberMode(mode) {
    const next = MOVE_MODE_ORDER.includes(mode) ? mode : 'none';
    if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.savePrefs === 'function') {
      BoardVisuals.savePrefs({ moveNumberMode: next });
    } else {
      fallbackMoveNumberMode = next;
    }
    updateNumberToggleBtn();
    renderCurrentStep(false);
  }

  function svgEl(tag, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      Object.keys(attrs).forEach((k) => el.setAttribute(k, attrs[k]));
    }
    return el;
  }

  function formatReplayPointScore(point) {
    if (!point) return '';
    const firstLabel = gameType === 'xiangqi' ? '红' : '黑';
    const secondLabel = gameType === 'xiangqi' ? '黑' : '白';
    if (point.score) {
      if (typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.formatEngineScore === 'function') {
        const txt = BoardVisuals.formatEngineScore(point.score, firstLabel, secondLabel);
        if (txt) return txt;
      }
      const v = Number(point.score.value);
      if (Number.isFinite(v)) {
        if (point.score.type === 'mate') return `${v >= 0 ? firstLabel : secondLabel} 杀${Math.abs(v)}`;
        if (point.score.type === 'cp') {
          const val = (v / 100).toFixed(1);
          return v >= 0 ? `${firstLabel} +${val}` : `${secondLabel} +${Math.abs(v / 100).toFixed(1)}`;
        }
      }
    }
    if (gameType === 'go') return formatScoreLeadText(point.scoreLead);
    return '';
  }

  function getEvalPoints() {
    if (evalPointsCache === null) evalPointsCache = buildEvalPoints(evalHistory);
    return evalPointsCache;
  }

  function renderEvalChart() {
    const wrap = document.getElementById('replayEvalWrap');
    const svg = document.getElementById('replayEvalChart');
    const info = document.getElementById('replayEvalInfo');
    const titleEl = document.getElementById('replayEvalTitle');
    if (!wrap || !svg) return;
    if (evalPointsCache === null) evalPointsCache = buildEvalPoints(evalHistory);
    const points = evalPointsCache;
    const total = Math.max(0, snapshots.length - 1);
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (!CHART_GAMES.includes(gameType) || points.length < 2 || total <= 0) {
      wrap.classList.add('hidden');
      if (info) info.textContent = '';
      updateBlunderButtons([]);
      return;
    }
    wrap.classList.remove('hidden');
    if (titleEl) {
      titleEl.textContent = gameType === 'xiangqi'
        ? '红方胜率'
        : (gameType === 'gomoku' ? '黑方胜率' : '黑方胜率曲线');
    }
    const firstSideName = gameType === 'xiangqi' ? '红方' : '黑方';
    const W = 640;
    const H = 160;
    const left = 10;
    const right = 10;
    const top = 14;
    const bottom = 22;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const xAt = (move) => left + (Math.max(0, Math.min(total, move)) / total) * plotW;
    const yAt = (wr) => top + (1 - Math.max(0, Math.min(100, wr)) / 100) * plotH;
    const yMid = yAt(50);
    svg.appendChild(svgEl('line', {
      x1: left, y1: yMid, x2: W - right, y2: yMid,
      stroke: 'rgba(128,128,128,0.65)', 'stroke-width': '1', 'stroke-dasharray': '4 4',
      class: 'replay-eval-mid'
    }));
    [['100%', top], ['50%', yMid], ['0%', H - bottom]].forEach(([txt, y]) => {
      const t = svgEl('text', { x: left + 2, y: Math.max(9, y - 3), 'font-size': '10', class: 'replay-eval-axis' });
      t.setAttribute('style', 'fill: var(--panel-dim, #9db2c4);');
      t.textContent = txt;
      svg.appendChild(t);
    });
    const x0 = svgEl('text', { x: left, y: H - 6, 'font-size': '10', class: 'replay-eval-axis' });
    x0.setAttribute('style', 'fill: var(--panel-dim, #9db2c4);');
    x0.textContent = '0';
    svg.appendChild(x0);
    const xT = svgEl('text', { x: W - right, y: H - 6, 'font-size': '10', 'text-anchor': 'end', class: 'replay-eval-axis' });
    xT.setAttribute('style', 'fill: var(--panel-dim, #9db2c4);');
    xT.textContent = String(total);
    svg.appendChild(xT);
    const coords = points.map((p) => `${xAt(p.moveCount).toFixed(1)},${yAt(p.firstSideWinrate).toFixed(1)}`);
    svg.appendChild(svgEl('polyline', {
      points: coords.join(' '), fill: 'none', stroke: '#3b82f6', 'stroke-width': '2',
      'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'replay-eval-line'
    }));
    points.forEach((p) => {
      const cx = xAt(p.moveCount);
      const cy = yAt(p.firstSideWinrate);
      const scoreText = formatReplayPointScore(p);
      const tip = `第 ${p.moveCount} 手 · ${firstSideName}胜率 ${p.firstSideWinrate.toFixed(1)}%${scoreText ? ' · ' + scoreText : ''}${p.bad ? ` · 波动 ${p.delta.toFixed(1)}%` : ''}`;
      if (p.bad) {
        const dot = svgEl('circle', {
          cx: cx.toFixed(1), cy: cy.toFixed(1), r: '4', fill: '#ef4444', stroke: '#ffffff',
          'stroke-width': '1', class: 'replay-eval-bad'
        });
        const title = svgEl('title');
        title.textContent = tip;
        dot.appendChild(title);
        svg.appendChild(dot);
      } else {
        const dot = svgEl('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: '2', fill: '#3b82f6', class: 'replay-eval-dot' });
        const title = svgEl('title');
        title.textContent = tip;
        dot.appendChild(title);
        svg.appendChild(dot);
      }
    });
    const curX = xAt(currentStep);
    svg.appendChild(svgEl('line', {
      x1: curX.toFixed(1), y1: top, x2: curX.toFixed(1), y2: H - bottom,
      stroke: '#d4a017', 'stroke-width': '1.5', 'stroke-dasharray': '3 3', class: 'replay-eval-current'
    }));
    if (info) {
      const curPoint = points.filter((p) => p.moveCount <= currentStep).pop();
      let text = `第 ${currentStep} 手`;
      if (curPoint) {
        text += ` · ${firstSideName}胜率 ${Math.round(curPoint.firstSideWinrate)}%`;
        const sl = formatReplayPointScore(curPoint);
        if (sl) text += ` · ${sl}`;
      }
      const badCount = points.filter((p) => p.bad).length;
      if (badCount > 0) text += ` · 恶手 ${badCount} 处`;
      info.textContent = text;
    }
    updateBlunderButtons(points);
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
    if (trialMode) clearTrialFlags();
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
    const printBtn = document.getElementById('printRecordBtn');
    if (host) host.classList.toggle('hidden', !visible);
    if (exportBtn) exportBtn.classList.toggle('hidden', !visible);
    if (printBtn) printBtn.classList.toggle('hidden', !visible);
  }

  function mountReplayBoardTools() {
    const supported = BOARD_GAMES.includes(gameType);
    setReplayBoardToolsVisible(supported);
    const host = document.getElementById('replayBoardStyleHost');
    if (supported && host && typeof BoardVisuals !== 'undefined' && BoardVisuals && typeof BoardVisuals.mountSettingsControl === 'function') {
      BoardVisuals.mountSettingsControl(host, {
        game: gameType,
        onChange: () => {
          updateNumberToggleBtn();
          renderCurrentStep(false);
        }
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
    ['btnTrialMode', 'btnTrialUndo', 'btnTrialMain'].forEach((id) => {
      const b = document.getElementById(id);
      if (b) b.classList.add('hidden');
    });
    const treeEl = document.getElementById('replayTrialTree');
    if (treeEl) treeEl.classList.add('hidden');
    const evalWrap = document.getElementById('replayEvalWrap');
    if (evalWrap) evalWrap.classList.add('hidden');
    const btnAi = document.getElementById('btnAiAnalysis');
    if (btnAi) btnAi.classList.add('hidden');
    updateBlunderButtons([]);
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
      evalHistory = extractEvalHistory(matchData);
      evalPointsCache = null;
      resetTrialState();

      renderMatchHeader(matchData);

      if (gameType === 'huolong' && window.ReplayHuolong && window.ReplayHuolong.mount(matchData, id)) return;
      if (!BOARD_GAMES.includes(gameType)) {
        showError('当前仅支持五子棋、围棋、中国象棋、攉龙复盘。');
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
      updateNumberToggleBtn();
      currentStep = snapshots.length - 1; // 默认先展示终局全貌，便于直接复盘或一键回到首手播放
      renderCurrentStep(false);
    } catch (_) {
      showError('网络错误，加载棋谱失败，请稍后重试。');
    }
  }

  const ReplayEvalUtils = {
    BAD_MOVE_THRESHOLD,
    badMoveThreshold,
    isBadMove,
    normalizeEvalHistory,
    buildEvalPoints,
    findBadMoves,
    stepFromChartClick
  };

  const ReplayExportUtils = {
    buildSgfText,
    buildGomokuText,
    buildXiangqiText,
    sgfCoord,
    sgfEscape
  };

  if (typeof window !== 'undefined') {
    window.ReplayEvalUtils = ReplayEvalUtils;
    window.ReplayExportUtils = ReplayExportUtils;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ReplayEvalUtils;
    module.exports.ReplayEvalUtils = ReplayEvalUtils;
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  window.addEventListener('DOMContentLoaded', () => {
    applyUserTheme();
    canvas = document.getElementById('replayBoard');
    ctx = canvas ? canvas.getContext('2d') : null;
    if (canvas) {
      canvas.addEventListener('click', handleTrialBoardClick);
      canvas.addEventListener('mousemove', onReplayBoardMouseMove);
      canvas.addEventListener('mouseleave', onReplayBoardMouseLeave);
    }
    updateNumberToggleBtn();

    if (typeof SoundFX !== 'undefined' && SoundFX && typeof SoundFX.bindToggleButton === 'function') {
      SoundFX.bindToggleButton('soundToggleBtn');
    }

    document.getElementById('replayBackBtn').addEventListener('click', () => {
      if (history.length > 1) history.back();
      else location.href = '/login.html';
    });

    const exportBtn = document.getElementById('exportRecordBtn');
    if (exportBtn) exportBtn.addEventListener('click', exportReplayRecord);
    const printBtn = document.getElementById('printRecordBtn');
    if (printBtn) printBtn.onclick = () => window.ReplayHuolong && ReplayHuolong.printBoard && ReplayHuolong.printBoard(gameType, matchData, snapshots, canvas, formatDateOnly, replayResultText);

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
      const cur = currentMoveNumberMode(gameType || 'go');
      const next = MOVE_MODE_ORDER[(MOVE_MODE_ORDER.indexOf(cur) + 1) % MOVE_MODE_ORDER.length];
      setMoveNumberMode(next);
    });

    const btnAiAnalysis = document.getElementById('btnAiAnalysis');
    if (btnAiAnalysis) {
      btnAiAnalysis.addEventListener('click', () => {
        if (aiAnalysisEnabled) disableReplayAiAnalysis();
        else enableReplayAiAnalysis();
      });
    }

    const btnPrevBlunder = document.getElementById('btnPrevBlunder');
    const btnNextBlunder = document.getElementById('btnNextBlunder');
    if (btnPrevBlunder) btnPrevBlunder.addEventListener('click', () => jumpBlunder(-1));
    if (btnNextBlunder) btnNextBlunder.addEventListener('click', () => jumpBlunder(1));

    const btnTrialMode = document.getElementById('btnTrialMode');
    const btnTrialUndo = document.getElementById('btnTrialUndo');
    const btnTrialMain = document.getElementById('btnTrialMain');
    if (btnTrialMode) {
      btnTrialMode.addEventListener('click', () => {
        if (trialMode) exitTrialMode(true);
        else enterTrialMode();
      });
    }
    if (btnTrialUndo) {
      btnTrialUndo.addEventListener('click', () => {
        if (!trialMode || trialDepth <= 0) return;
        setTrialDepth(trialDepth - 1);
      });
    }
    if (btnTrialMain) {
      btnTrialMain.addEventListener('click', () => {
        if (trialMode) exitTrialMode(true);
      });
    }

    const evalChart = document.getElementById('replayEvalChart');
    if (evalChart) {
      evalChart.addEventListener('click', (e) => {
        if (!CHART_GAMES.includes(gameType) || !snapshots.length) return;
        const total = Math.max(0, snapshots.length - 1);
        if (total <= 0) return;
        const rect = evalChart.getBoundingClientRect();
        if (!rect.width) return;
        const step = stepFromChartClick(e.clientX, rect.left, rect.width, total);
        goToStep(step, true);
      });
    }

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
