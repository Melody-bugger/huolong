const {
  advanceLevel,
  getTeamOfPlayer,
  getPartnerIndex,
  getBankerTeamSet,
  getIdleTeamIndices,
  getNextPlayerBySeat,
  getCardScore,
  isMainCard,
  getPlayType,
  getPlayPower
} = require('./rules');

/**
 * 攉龙每墩结算（endRound）与单局终盘结算（endGame）模块
 */
function createSettlementHandlers(ctx) {
  const {
    GAME,
    userStore,
    broadcastToRoom,
    broadcastRoomList,
    mapPlayersForClient,
    clearPlayTurnTimer,
    schedulePlayTurnTimer,
    executeAutoPlay,
    replayStore  // Stage 93: 复盘存储模块（可选）
  } = ctx;

  function endRound(room, roomId) {
    const gs = room.gameState;
    if (!gs) return;

    const { roundPlays, trumpSuit, currentLevel, bankerIndex } = gs;
    const leadCards = roundPlays[0].cards;
    const leadCard = leadCards[0];
    const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
    const leadType = getPlayType(leadCards);

    let winnerPlay = roundPlays[0];
    let winnerType = leadType;
    let winnerIsMain = leadIsMain;
    let winnerPower = getPlayPower(leadCards, trumpSuit, currentLevel);

    for (let i = 1; i < roundPlays.length; i++) {
      const play = roundPlays[i];
      const c = play.cards[0];
      const cIsMain = isMainCard(c, trumpSuit, currentLevel);
      const cType = getPlayType(play.cards);
      const cPower = getPlayPower(play.cards, trumpSuit, currentLevel);

      if (cType === 0) continue;

      let canCompete = false;
      if (cIsMain && winnerIsMain) {
        canCompete = true;
      } else if (cIsMain && !winnerIsMain) {
        canCompete = true;
      } else if (!cIsMain && !winnerIsMain && c.suit === leadCard.suit) {
        canCompete = true;
      }

      if (!canCompete) continue;

      let wins = false;
      if (cIsMain && !winnerIsMain) {
        wins = true;
      } else if (cType > winnerType) {
        wins = true;
      } else if (cType === winnerType && cPower > winnerPower) {
        wins = true;
      }

      if (wins) {
        winnerPlay = play;
        winnerType = cType;
        winnerIsMain = cIsMain;
        winnerPower = cPower;
      }
    }

    const winner = winnerPlay.playerIndex;

    let roundScore = 0;
    const scoreCards = [];
    roundPlays.forEach(p => p.cards.forEach(c => {
      const s = getCardScore(c.value);
      if (s > 0) {
        roundScore += s;
        scoreCards.push(c);
      }
    }));

    const bankerTeam = getBankerTeamSet(room, bankerIndex);
    if (!bankerTeam.has(winner)) {
      gs.idleScore += roundScore;
    }

    // 必须在 endGame 之前更新 currentTurn，否则扣底判定用的是上一轮赢家
    gs.currentTurn = winner;

    const winnerIsBankerTeam = bankerTeam.has(winner);
    gs.playerRoundScores = gs.playerRoundScores || [0, 0, 0, 0];
    gs.playerRoundScores[winner] += roundScore;
    gs.playerScoreCards = gs.playerScoreCards || [[], [], [], []];
    if (scoreCards.length > 0) {
      gs.playerScoreCards[winner].push(...scoreCards);
    }

    broadcastToRoom(roomId, {
      type: 'roundEnd',
      winner,
      winnerName: room.players[winner].name,
      roundScore,
      idleScore: gs.idleScore,
      winnerIsBankerTeam,
      playerRoundScores: gs.playerRoundScores,
      playerScoreCards: gs.playerScoreCards,
      plays: roundPlays.map(p => ({ playerIndex: p.playerIndex, playerName: p.playerName, cards: p.cards, position: p.position }))
    });

    // Stage 93: 追加墩快照到复盘记录
    if (replayStore && gs._replayRecord) {
      try {
        const trickIndex = (gs._replayTrickCount || 0);
        gs._replayTrickCount = trickIndex + 1;
        replayStore.appendTrick(gs._replayRecord, {
          index: trickIndex,
          leader: roundPlays[0].playerIndex,
          plays: roundPlays.map(p => ({ seat: p.playerIndex, cards: p.cards })),
          winner: winner,
          trickPoints: roundScore,
          idleScoreAfter: gs.idleScore
        });
      } catch (err) {
        console.error('[replay] appendTrick 失败:', err.message || err);
      }
    }

    if (room.players[0].hand.length === 0) {
      setTimeout(() => {
        if (room.gameState !== gs) return;
        endGame(room, roomId);
      }, 2000);
      return;
    }

    gs.roundPlays = [];

    setTimeout(() => {
      if (room.gameState !== gs) return;
      broadcastToRoom(roomId, {
        type: 'newRound',
        currentTurn: winner,
        playerName: room.players[winner].name,
        idleScore: gs.idleScore,
        playerRoundScores: gs.playerRoundScores,
        playerScoreCards: gs.playerScoreCards
      });

      const nextPlayer = room.players[winner];
      if (nextPlayer && nextPlayer.autoPlay) {
        setTimeout(() => {
          if (room.gameState === gs && gs.phase === 'playing' && gs.currentTurn === winner) {
            executeAutoPlay(room, roomId, winner);
          }
        }, 1000);
      } else {
        schedulePlayTurnTimer(room, roomId);
      }
    }, 1500);
  }

  function endGame(room, roomId) {
    const gs = room.gameState;
    if (!gs) return;
    if (gs.dealTimer) { clearInterval(gs.dealTimer); gs.dealTimer = null; }
    if (gs.declareTimer) { clearTimeout(gs.declareTimer); gs.declareTimer = null; }
    clearPlayTurnTimer(gs);
    if (gs.activeVote && gs.activeVote.timer) {
      clearTimeout(gs.activeVote.timer);
      gs.activeVote = null;
    }

    const per = room.persistent;
    const bankerIdx = gs.bankerIndex;
    const bankerTeamId = getTeamOfPlayer(room, bankerIdx);
    const idleTeamId = 1 - bankerTeamId;

    let bottomScore = 0;
    gs.bottomCards.forEach(c => { bottomScore += getCardScore(c.value); });
    const lastWinner = gs.currentTurn;
    const bankerTeamSet = getBankerTeamSet(room, bankerIdx);
    const kouDi = !bankerTeamSet.has(lastWinner);
    if (kouDi) {
      gs.idleScore += bottomScore;
    }

    const idleScore = gs.idleScore;
    const bottomBigJokers = gs.bottomCards.filter(c => c.jokerType === 'big').length;

    let isBlowout = false;
    let blowoutWinner = null;

    if (idleScore === 0) {
      isBlowout = true;
      blowoutWinner = 'banker';
    } else if (idleScore >= 300) {
      isBlowout = true;
      blowoutWinner = 'idle';
    } else if (kouDi && bottomBigJokers === 3 && idleScore >= 120) {
      isBlowout = true;
      blowoutWinner = 'idle';
    } else if (!kouDi && bottomBigJokers === 3 && idleScore < 120) {
      isBlowout = true;
      blowoutWinner = 'banker';
    }

    let result;
    let levelUp = 0;
    let nextBankerIdx;

    const partnerBankerIdx = getPartnerIndex(room, bankerIdx);
    const nextSeatBankerIdx = getNextPlayerBySeat(room, bankerIdx);

    if (isBlowout) {
      result = blowoutWinner;
      if (blowoutWinner === 'banker') {
        per.scores[bankerTeamId] += 100;
        per.scores[idleTeamId] -= 100;
        nextBankerIdx = partnerBankerIdx;
      } else {
        per.scores[idleTeamId] += 100;
        per.scores[bankerTeamId] -= 100;
        nextBankerIdx = nextSeatBankerIdx;
      }
      levelUp = 0;
    } else if (idleScore >= 120 && kouDi) {
      result = 'idle';
      levelUp = bottomBigJokers > 0 ? bottomBigJokers * 3 : 1;
      nextBankerIdx = nextSeatBankerIdx;
      per.teamLevels[idleTeamId] = advanceLevel(per.teamLevels[idleTeamId], levelUp);
      per.scores[idleTeamId] += levelUp * 10;
      per.scores[bankerTeamId] -= levelUp * 10;
    } else if (idleScore < 120 && !kouDi) {
      result = 'banker';
      levelUp = bottomBigJokers > 0 ? bottomBigJokers * 3 : 1;
      nextBankerIdx = partnerBankerIdx;
      per.teamLevels[bankerTeamId] = advanceLevel(per.teamLevels[bankerTeamId], levelUp);
      per.scores[bankerTeamId] += levelUp * 10;
      per.scores[idleTeamId] -= levelUp * 10;
    } else if (idleScore >= 120 && !kouDi) {
      result = 'idle';
      levelUp = 0;
      nextBankerIdx = nextSeatBankerIdx;
    } else {
      result = 'banker';
      levelUp = 0;
      nextBankerIdx = partnerBankerIdx;
    }

    per.bankerIndex = nextBankerIdx;
    per.isFirstGame = false;
    if (gs.trumpSuit) per.trumpSuit = gs.trumpSuit;

    // Stage 93: 单次写入 match_records，保留真实 scoreChanges/isPractice 并合并 Stage 93 复盘数据
    let replayId = null;
    try {
      const humanCount = room.players.filter(p => p && p.name && !p.isBot).length;
      const isPracticeMatch = humanCount < 4; // 含任意 AI 补位/陪练即为练习局，不计积分防刷分
      const scoreChanges = {};
      if (!isPracticeMatch && (isBlowout || levelUp > 0)) {
        const winnerTeamId = result === 'idle' ? idleTeamId : bankerTeamId;
        const loserTeamId = result === 'idle' ? bankerTeamId : idleTeamId;
        const winDelta = isBlowout ? 100 : levelUp * 10;
        const loseDelta = isBlowout ? -100 : -levelUp * 10;

        room.players.forEach((p, idx) => {
          if (!p || !p.name || p.isBot) return;
          const team = getTeamOfPlayer(room, idx);
          const delta = team === winnerTeamId ? winDelta : (team === loserTeamId ? loseDelta : 0);
          if (delta !== 0) {
            userStore.adjustUserScore(p.name, delta);
            scoreChanges[p.name] = delta;
          }
        });
      }

      let stage93ReplayData = null;
      if (gs._replayRecord && gs._replayRecord._replayData) {
        try {
          gs._replayRecord._replayData.settlement = {
            idleScore: Number(idleScore) || 0,
            bottomPoints: Number(bottomScore) || 0,
            bottomMult: kouDi ? 2 : 1, // 抠底翻倍，未抠底为1
            bankerWin: result === 'banker',
            levelDelta: Number(levelUp) || 0
          };
          stage93ReplayData = gs._replayRecord._replayData;
        } finally {
          delete gs._replayRecord._replayData;
          delete gs._replayRecord.createdAt;
        }
      }

      if (typeof userStore.recordMatch === 'function') {
        let moves = stage93ReplayData;
        if (!moves) {
          const replayMoves = (Array.isArray(gs.playedHistory) ? gs.playedHistory : []).map(h => ({
            playerIndex: h.playerIndex,
            position: h.position || '',
            leadSuit: h.leadSuit || '',
            leadIsMain: !!h.leadIsMain,
            leadCount: Number(h.leadCount) || 0,
            cards: (Array.isArray(h.cards) ? h.cards : []).map(c => ({
              suit: c.suit,
              value: c.value,
              score: Number(c.score) || 0,
              isJoker: !!c.isJoker,
              jokerType: c.jokerType || null
            }))
          }));
          moves = replayMoves.length > 0
            ? {
                v: 1,
                game: GAME,
                trumpSuit: gs.trumpSuit || '',
                currentLevel: gs.currentLevel || '',
                moves: replayMoves
              }
            : null;
        }
        try {
          const savedId = userStore.recordMatch({
            game: GAME,
            roomId,
            winner: result === 'idle' ? 'idle' : 'banker',
            players: room.players.map((p, idx) => ({
              name: p.name,
              position: p.position,
              isBot: !!p.isBot,
              team: getTeamOfPlayer(room, idx),
              isBanker: idx === bankerIdx
            })),
            scoreChanges,
            moves,
            isPractice: isPracticeMatch
          });
          if (moves && savedId != null && savedId > 0) {
            replayId = savedId;
          }
        } catch (err) {
          console.error('[replay] 单次写入 match_records 失败:', err.message || err);
        }
      }
      if (typeof userStore.checkMatchAchievements === 'function') {
        room.players.forEach((p, idx) => {
          if (!p || !p.name || p.isBot) return;
          const isIdleTeam = !bankerTeamSet.has(idx);
          const won = (result === 'idle' && isIdleTeam) || (result === 'banker' && !isIdleTeam);
          userStore.checkMatchAchievements(p.name, {
            game: GAME,
            won,
            kouDi,
            isBlowout,
            idleScore,
            levelUp,
            isIdleTeam
          });
        });
      }
    } catch (e) {
      console.error('结算积分时出错', { roomId, error: e.message });
    }

    const idleIndices = getIdleTeamIndices(room, bankerIdx);
    const bankerTeamPlayers = [room.players[bankerIdx]?.name, room.players[partnerBankerIdx]?.name].join('、');
    const idleTeamPlayers = idleIndices.map(i => room.players[i]?.name).filter(Boolean).join('、');

    let message;
    if (isBlowout) {
      message = blowoutWinner === 'banker'
        ? `庄家打通！（${bankerTeamPlayers}）各+100分`
        : `闲家打通！（${idleTeamPlayers}）各+100分`;
    } else if (idleScore >= 120 && kouDi) {
      message = levelUp > 0
        ? `闲家胜且抠底成功！升${levelUp}级。闲家得分 ${idleScore}`
        : `闲家胜且抠底成功！换庄不升级。闲家得分 ${idleScore}`;
    } else if (idleScore < 120 && !kouDi) {
      message = levelUp > 0
        ? `庄家胜！升${levelUp}级。闲家得分 ${idleScore}`
        : `庄家胜！换庄不升级。闲家得分 ${idleScore}`;
    } else if (idleScore >= 120 && !kouDi) {
      message = `闲家胜！顺时针换庄，不升级。闲家得分 ${idleScore}`;
    } else {
      message = `庄家胜但闲家抠底，队友换庄不升级。闲家得分 ${idleScore}`;
    }

    room.status = 'waiting';
    const finalState = gs;
    room.gameState = null;
    room.players.forEach(p => { p.autoPlay = false; });

    broadcastToRoom(roomId, {
      type: 'gameEnd',
      result,
      isBlowout,
      kouDi,
      idleScore,
      bankerScore: 300 - idleScore,
      levelUp,
      bottomCards: finalState.bottomCards,
      bottomScore,
      bottomBigJokers,
      message,
      nextBankerIndex: nextBankerIdx,
      nextBankerName: nextBankerIdx >= 0 ? room.players[nextBankerIdx]?.name : null,
      teamLevels: per.teamLevels,
      scores: per.scores,
      bankerTeamId,
      idleTeamId,
      bankerIndex: bankerIdx,
      persistent: per,
      players: mapPlayersForClient(room),
      replayId: replayId  // Stage 93: 复盘 ID（null 表示复盘未保存）
    });

    broadcastRoomList();
  }

  return { endRound, endGame };
}

module.exports = { createSettlementHandlers };
