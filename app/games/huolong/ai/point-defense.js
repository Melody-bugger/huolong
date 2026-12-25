'use strict';
const { VALUE_RANK, getCardScore } = require('../rules');
const { findCurrentRoundWinner, getPartnerPos, isPartnerPos, strictlyBeats } = require('./card-utils');

const POINT_DEFENSE_WEIGHTS = Object.freeze({
  safeFeedRiskMax: 0.25,
  safeFeedWeight: 12,
  riskyFeedRiskMin: 0.40,
  riskyFeedPenalty: 1.5,
  escapeWeight: 0.15,
  lateEscapeMultiplier: 1.8,
  lateSafeFeedWeight: 20,
  finalTrickWinBase: 10,
  finalTrickBottomWeight: 1.2,
  leadMasterLateBonus: 6,
  latePointTrickWeight: 0.25
});

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function isPrevWinnerBig(prevWinner) {
  if (!prevWinner) return false;
  return (!prevWinner.isMain && prevWinner.power >= VALUE_RANK.A) ||
    (prevWinner.isMain && prevWinner.power >= 8000);
}

function buildPointDefenseContext(player, gs, memory, situation, remainingActors) {
  const hand = Array.isArray(player && player.hand) ? player.hand : [];
  const roundPlays = Array.isArray(gs && gs.roundPlays) ? gs.roundPlays : [];
  const isLead = roundPlays.length === 0;
  const trumpSuit = gs && gs.trumpSuit;
  const currentLevel = gs && gs.currentLevel;
  const prevWinner = isLead ? null : findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
  const prevTeamWinning = !!(prevWinner && isPartnerPos(player.position, prevWinner.play.position));
  const actors = Array.isArray(remainingActors) ? remainingActors : [];
  const remainingOpps = actors.filter(pos => !isPartnerPos(player.position, pos));
  const tricksLeft = hand.length;
  const late = tricksLeft <= 3;
  const bottomThreat = (Number(memory && memory.visibleBottomScore) || 0) +
    (Number(memory && memory.hiddenBottomCount) || 0) * 3 +
    (Number(memory && memory.bottomBigJokers) || 0) * 6;
  return {
    hand,
    roundPlays,
    isLead,
    prevWinner,
    prevTeamWinning,
    remainingOpps,
    tricksLeft,
    late,
    bottomThreat,
    trumpSuit,
    currentLevel,
    amBankerTeam: !!(situation && situation.amBankerTeam),
    idleScore: Number(gs && gs.idleScore) || 0,
    tableScore: Number(memory && memory.tableScore) || 0,
    partnerPos: getPartnerPos(player.position)
  };
}

function scorePointDefenseCandidate(item, ctx) {
  const W = POINT_DEFENSE_WEIGHTS;
  const cand = item && item.cand ? item.cand : {};
  const cards = Array.isArray(cand.cards) ? cand.cards : [];
  if (cards.length === 0) return 0;
  const cardScore = Number.isFinite(item.cardScore)
    ? item.cardScore
    : cards.reduce((s, c) => s + getCardScore(c.value), 0);
  const beatInfo = item.beatInfo || {};
  const oppRisk = clamp01(beatInfo.oppBeatProb);
  const teamWinProb = clamp01(Number.isFinite(item.teamWinProb) ? item.teamWinProb : (1 - oppRisk));
  let strictBeat = false;
  if (!ctx.isLead && ctx.prevWinner && Array.isArray(ctx.prevWinner.play.cards) && ctx.roundPlays[0]) {
    strictBeat = strictlyBeats(cards, ctx.prevWinner.play.cards, {
      trumpSuit: ctx.trumpSuit,
      currentLevel: ctx.currentLevel,
      leadCards: ctx.roundPlays[0].cards
    });
  }
  const teamWinsNow = ctx.isLead || strictBeat || ctx.prevTeamWinning;
  let delta = 0;

  if (!ctx.isLead && ctx.prevTeamWinning && cardScore > 0) {
    const partnerStable = ctx.remainingOpps.length === 0 || isPrevWinnerBig(ctx.prevWinner);
    if (!partnerStable) {
      if (teamWinProb >= 1 - W.safeFeedRiskMax) {
        delta += cardScore * (ctx.late ? W.lateSafeFeedWeight : W.safeFeedWeight) * (teamWinProb - 0.5);
      } else if (oppRisk >= W.riskyFeedRiskMin) {
        delta -= cardScore * W.riskyFeedPenalty * oppRisk;
      }
    }
  }

  if (ctx.isLead && cardScore > 0 && beatInfo.isMasterCard && teamWinProb >= 1 - W.safeFeedRiskMax) {
    delta += cardScore * W.safeFeedWeight * (teamWinProb - 0.5) * (ctx.late ? 1.5 : 1);
  }

  if (!ctx.isLead && !teamWinsNow && cardScore > 0) {
    const oppWinProb = 1 - teamWinProb;
    delta -= cardScore * W.escapeWeight * oppWinProb * (ctx.late ? W.lateEscapeMultiplier : 1);
  }

  const finalTrick = ctx.tricksLeft <= cards.length;
  if (finalTrick) {
    const swing = teamWinProb - (1 - teamWinProb);
    const stake = W.finalTrickWinBase + ctx.bottomThreat * W.finalTrickBottomWeight;
    delta += swing * stake;
  } else if (ctx.late && teamWinsNow && ctx.tableScore > 0 && teamWinProb >= 0.65) {
    delta += ctx.tableScore * W.latePointTrickWeight * (teamWinProb - 0.5);
  }

  if (ctx.late && ctx.isLead && beatInfo.isMasterCard && teamWinProb >= 0.75) {
    delta += W.leadMasterLateBonus;
  }

  return delta;
}

function applyPointDefense(evaluated, ctx) {
  if (!Array.isArray(evaluated) || evaluated.length === 0) return evaluated;
  for (const item of evaluated) {
    if (!item) continue;
    const delta = scorePointDefenseCandidate(item, ctx);
    if (Number.isFinite(delta) && delta !== 0) {
      item.utility += delta;
      item.pointDefenseDelta = delta;
    }
  }
  return evaluated;
}

module.exports = {
  POINT_DEFENSE_WEIGHTS,
  buildPointDefenseContext,
  scorePointDefenseCandidate,
  applyPointDefense
};
