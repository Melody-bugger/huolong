/**
 * 攉龙回合流转、发牌、亮主、扣底、扣王、出牌超时、托管与 Bot 异步调度模块（Stage 96 从 index.js 原样搬移）
 * 工厂函数 createTurnFlow(deps) 接收 index.js 注入依赖，严禁反向 require("./index")，零循环依赖。
 */
'use strict';

function createTurnFlow(deps) {
  const {
    rooms, GAME, userStore, antiCheat, replayStore,
    sendTo, broadcastToRoom, broadcastRoomList, mapPlayersForClient,
    getEffectiveDealWeight, bottomCardsClientPayload, getTeamOfPlayer,
    getNextPlayerBySeat, isMainCard,
    getSuitForNthJoker, countBigJokersInHand, takeBigJokersFromHand,
    pickCardsFromBottomForJokerClaim, drawWeightedCardFromDeck, createDeck, shuffle,
    getAutoBuryCards, getAutoPlayCards, getHintCards, shouldBotDeclareJoker,
    getAutoJokerClaimCount, createSettlementHandlers,
    BOT_DEAL_WEIGHT, bindPlayerAccount, SUIT_NAMES, SUITS,
    monitorEventLoopDelay, QUICK_CHAT_PHRASES
  } = deps;
  const _callEndRound = (room, roomId) => endRound(room, roomId);

function startGame(room, roomId) {
  if (room.status === 'playing') return;
  if (room.players.length < 4) return;
  if (!room.players.every(p => p.ready)) return;

  room.status = 'playing';
  const deck = shuffle(createDeck());
  const per = room.persistent;
  const humanCount = room.players.filter(p => p && p.name && !p.isBot).length;
  const isFormalMatch = humanCount === 4;

  room.players.forEach(p => {
    p.hand = [];
    if (p.isBot) {
      p.accountUsername = null;
      p.dealWeight = BOT_DEAL_WEIGHT;
    } else {
      bindPlayerAccount(p, p.ws);
    }
    // 4 真人正式积分局强制全员发牌权重为 1；仅含 AI 补位的练习局允许自定义权重
    if (isFormalMatch) p.dealWeight = 1;
    // 机器人：保持“已准备 + 托管”，便于用户只需少量操作即可直接对局。
    if (p.isBot) {
      p.ready = true;
      p.autoPlay = true;
    } else {
      p.ready = false;
      p.autoPlay = false;
    }
  });

  // 每次开局（含 2/3 真人 + AI 补位练习局）都扫描本局真人同 IP 同桌告警（留痕不强踢，避免误杀同住家庭玩家）
  {
    const ipToUsers = new Map();
    room.players.forEach(p => {
      if (!p || p.isBot || !p.name || !p.ws) return;
      const rawIp = p.ws._clientIp ? String(p.ws._clientIp).trim() : '';
      const ip = rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;
      if (!ip || ip === 'unknown' || ip === '127.0.0.1' || ip === '::1') return;
      if (!ipToUsers.has(ip)) ipToUsers.set(ip, []);
      ipToUsers.get(ip).push(p.name);
    });
    ipToUsers.forEach((dupUsers) => {
      if (dupUsers.length >= 2) {
        antiCheat?.recordViolation({
          username: dupUsers.join(','),
          game: GAME,
          type: 'huolong_same_ip_table',
          detail: `房间 ${roomId} 存在同 IP 多人同桌`
        });
      }
    });
  }

  // 确定本局级牌：庄家所在队伍的级别
  let currentLevel;
  if (per.isFirstGame || per.bankerIndex < 0) {
    currentLevel = per.teamLevels[0];  // 首局默认取 team0 的级别（亮主定庄后会调整）
  } else {
    const bankerTeam = getTeamOfPlayer(room, per.bankerIndex);
    currentLevel = per.teamLevels[bankerTeam];
  }

  room.gameState = {
    bottomCards: deck.slice(156, 162),
    bankerIndex: per.isFirstGame ? -1 : per.bankerIndex,
    currentTurn: -1,
    phase: 'dealing',
    trumpSuit: per.isFirstGame ? null : per.trumpSuit,
    currentLevel: currentLevel,
    roundPlays: [],
    playedHistory: [],
    idleScore: 0,
    playerRoundScores: [0, 0, 0, 0],
    playerScoreCards: [[], [], [], []],
    declareCount: 0,
    dealDeck: deck.slice(0, 156),
    dealRound: 0,
    _pendingJokerCount: 0,
    firstBigJokerOwner: null,
    _declareFinalized: false,
    _bottomCardsDealt: false
  };

  const isFirstGame = per.isFirstGame;

  room.players.forEach((p, i) => {
    sendTo(p.ws, {
      type: 'gameStarted',
      playerIndex: i,
      hand: [],
      position: p.position,
      hasBigJoker: false,
      players: mapPlayersForClient(room),
      phase: 'dealing',
      currentLevel,
      isFirstGame,
      trumpSuit: isFirstGame ? null : per.trumpSuit,
      trumpSuitName: isFirstGame ? null : SUIT_NAMES[per.trumpSuit],
      bankerIndex: isFirstGame ? -1 : per.bankerIndex,
      bankerName: isFirstGame ? null : room.players[per.bankerIndex]?.name,
      teamLevels: per.teamLevels,
      scores: per.scores
    });
  });

  // 每333ms发一轮（每轮每人1张），每秒约3张/人，39轮≈13秒
  room.gameState.dealTimer = setInterval(() => {
    dealNextRound(room, roomId);
  }, 333);

  broadcastRoomList();
}

function showBottomCardsPeekIfPending(room, roomId) {
  const gs = room.gameState;
  if (!gs) return;
  if (!gs._bottomPeekPending || gs._bottomPeekShown) return;

  gs._bottomPeekPending = false;
  gs._bottomPeekShown = true;

  try {
    broadcastToRoom(roomId, {
      type: 'showBottomCards',
      cards: gs.bottomCards || [],
      durationMs: 10000
    });
    if (gs._bottomPeekHideTimer) clearTimeout(gs._bottomPeekHideTimer);
    gs._bottomPeekHideTimer = setTimeout(() => {
      try { broadcastToRoom(roomId, { type: 'hideBottomCards' }); } catch (_) {}
    }, 10000);
  } catch (_) {}
}

// 机器人没有真实前端：收到 canDeclare 后不会点“亮牌”。在服务端代为调用 handleDeclareJoker，
// 与真人逻辑一致（首局、大王后第一张非王牌定主等）。用 setTimeout(0) 避免在 dealNextRound 循环内重入。
function tryBotAutoDeclareJoker(roomId, playerIdx) {
  const room = rooms[roomId];
  if (!room || !room.gameState) return;
  if (!room.persistent.isFirstGame) return;
  const gs = room.gameState;
  if (gs.phase !== 'dealing' && gs.phase !== 'declaring') return;
  const player = room.players[playerIdx];
  if (!player || !player.isBot) return;
  const bigJokerCount = (player.hand || []).filter(c => c.jokerType === 'big').length;
  if (bigJokerCount < 1) return;

  // 自己已点过亮牌，正在等下一张飞牌定花色：勿重复 declare
  if (gs.pendingDeclarer !== null && gs.pendingDeclarer !== undefined) {
    if (gs.pendingDeclarer === playerIdx) return;
    // 其他玩家在等定花色，不抢
    return;
  }

  const hasDeclarer = gs.declarer && typeof gs.declarer.playerIdx === 'number';
  if (hasDeclarer) {
    // 自己或对家已亮主，绝不反亮（严格按物理座位分队）
    if (gs.declarer.playerIdx === playerIdx || getTeamOfPlayer(room, gs.declarer.playerIdx) === getTeamOfPlayer(room, playerIdx)) return;
  }
  if (!shouldBotDeclareJoker(player, gs)) return;

  handleDeclareJoker(player.ws, {});
}

function clearDeclareTimer(gs) {
  if (gs && gs.declareTimer) {
    clearTimeout(gs.declareTimer);
    gs.declareTimer = null;
  }
}

function scheduleDeclareFinalize(room, roomId, delayMs = 5000) {
  const gs = room.gameState;
  if (!gs) return;
  clearDeclareTimer(gs);
  gs.declareTimer = setTimeout(() => {
    gs.declareTimer = null;
    if (room.gameState && room.gameState.phase === 'declaring') {
      finalizeDeclare(room, roomId);
    }
  }, delayMs);
}

function scheduleAutoFirstJokerDeclare(room, roomId, delayMs = 30000) {
  const gs = room.gameState;
  if (!gs) return;
  clearDeclareTimer(gs);
  gs.declareTimer = setTimeout(() => {
    gs.declareTimer = null;
    if (room.gameState && room.gameState.phase === 'declaring') {
      autoFirstJokerDeclare(room, roomId);
    }
  }, delayMs);
}

function dealNextRound(room, roomId) {
  const gs = room.gameState;
  if (!gs || (gs.phase !== 'dealing' && gs.phase !== 'declaring')) {
    if (gs && gs.dealTimer) clearInterval(gs.dealTimer);
    return;
  }

  const round = gs.dealRound;
  if (round >= 39) {
    clearInterval(gs.dealTimer);
    gs.dealTimer = null;
    gs.dealDeck = null;

    // 发牌完成
    broadcastToRoom(roomId, { type: 'dealingDone' });
    // 关键变化：
    // 首局“亮主”是在发牌结束后进行的，因此底牌不应立刻公开。
    // 下面把底牌公开推迟到首次出现正式亮主（jokerDeclared）或自动亮主（autoTrumpSet）之后再显示。
    gs._bottomPeekPending = true;
    gs._bottomPeekShown = false;
    if (gs._bottomPeekHideTimer) {
      clearTimeout(gs._bottomPeekHideTimer);
      gs._bottomPeekHideTimer = null;
    }

    const per = room.persistent;

    if (!per.isFirstGame && gs.trumpSuit && gs.bankerIndex >= 0) {
      // 非首局：已有庄家和主花色，跳过亮主，直接进入扣底
      gs.phase = 'burying';
      broadcastToRoom(roomId, {
        type: 'declareFinal',
        trumpSuit: gs.trumpSuit,
        trumpSuitName: SUIT_NAMES[gs.trumpSuit],
        bankerIndex: gs.bankerIndex,
        bankerName: room.players[gs.bankerIndex].name,
        isAutoAssigned: true
      });
      // 主花色已确定：现在允许底牌公开（10秒）
      showBottomCardsPeekIfPending(room, roomId);
      setTimeout(() => startBurying(room, roomId), 1500);
    } else {
      // 首局：进入亮主流程
      if (gs.phase === 'dealing') {
        gs.phase = 'declaring';
      }

      // 发牌结束时有 pendingDeclarer 但还未确定花色
      if (gs.pendingDeclarer !== null && gs.pendingDeclarer !== undefined && !gs.declarer) {
        const pIdx = gs.pendingDeclarer;
        const player = room.players[pIdx];
        const declareCount = gs._pendingJokerCount || 1;
        const suit = getSuitForNthJoker(player, declareCount) || SUITS[0];

        gs.declarer = { playerIdx: pIdx, suit, jokerCount: declareCount };
        gs.declarerPlayerIdx = pIdx;
        gs.trumpSuit = suit;
        gs.bankerIndex = pIdx;
        gs.pendingDeclarer = null;

        broadcastToRoom(roomId, {
          type: 'jokerDeclared',
          playerIndex: pIdx,
          playerName: player.name,
          suit,
          suitName: SUIT_NAMES[suit],
          jokerCount: gs.declarer.jokerCount,
          canCounter: gs.declarer.jokerCount < 2
        });
        // 首次正式亮主：现在允许底牌公开（10秒）
        showBottomCardsPeekIfPending(room, roomId);
      }

      // 发牌过程中已亮主时，当时尚未设置 _bottomPeekPending，showBottomCardsPeekIfPending 会直接 return；
      // 发牌结束处已把 _bottomPeekPending 置 true，这里补一次底牌 10 秒展示。
      if (gs.declarer && typeof gs.declarer.playerIdx === 'number') {
        showBottomCardsPeekIfPending(room, roomId);
      }

      if (gs.declarer) {
        scheduleDeclareFinalize(room, roomId);
      } else {
        // 发牌结束后 30 秒内无人亮牌：由第一个摸到大王的玩家自动亮牌；若无人有大王则按底牌自动定主
        // 关键点：这里要把“亮牌资格”重新下发给所有拥有大王的玩家。
        // 否则如果第一个大王持有者没有及时点击，其他持有大王的玩家可能因为错过 canDeclare
        //（例如网络抖动/重连/渲染时序）导致页面没有亮牌按钮。
        try {
          const currentDeclarerIdx = gs.declarerPlayerIdx ?? gs.pendingDeclarer;
          const hasDeclarer = currentDeclarerIdx !== null && currentDeclarerIdx !== undefined;
          const prevCount = gs.declarer ? gs.declarer.jokerCount : (gs._pendingJokerCount || 0);

          room.players.forEach((pl, idx) => {
            const hand = pl && pl.hand ? pl.hand : [];
            const bjCount = hand.filter(c => c && c.jokerType === 'big').length;
            if (bjCount <= 0) return;
            sendTo(pl.ws, {
              type: 'canDeclare',
              bigJokerCount: bjCount,
              hasDeclarer,
              isSelfDeclarer: currentDeclarerIdx === idx,
              declarerJokerCount: prevCount
            });
            if (pl.isBot) {
              setTimeout(() => tryBotAutoDeclareJoker(roomId, idx), 0);
            }
          });
        } catch (_) {}

        scheduleAutoFirstJokerDeclare(room, roomId);
      }
    }
    return;
  }

  // 本轮给每人发1张（按玩家权重加权抽取，不放回）
  for (let i = 0; i < 4; i++) {
    const player = room.players[i];
    const card = drawWeightedCardFromDeck(
      gs.dealDeck,
      getEffectiveDealWeight(player),
      gs.trumpSuit,
      gs.currentLevel
    );
    if (!card || !player) continue;
    player.hand.push(card);

    sendTo(player.ws, {
      type: 'cardDealt',
      card,
      dealRound: round,
      totalCards: player.hand.length,
      isBigJoker: card.jokerType === 'big'
    });

    // 首局：收到大王通知该玩家可以选择亮牌；非首局跳过亮牌流程
    if (room.persistent.isFirstGame) {
      if (card.jokerType === 'big') {
        // 记录第一个摸到大王的玩家，用于超时自动亮牌
        if (gs.firstBigJokerOwner === null || gs.firstBigJokerOwner === undefined) {
          gs.firstBigJokerOwner = i;
        }
        const bjCount = player.hand.filter(c => c.jokerType === 'big').length;
        const currentDeclarerIdx = gs.declarerPlayerIdx ?? gs.pendingDeclarer;
        const isSelf = currentDeclarerIdx === i;
        const prevCount = gs.declarer ? gs.declarer.jokerCount : (gs._pendingJokerCount || 0);

        sendTo(player.ws, {
          type: 'canDeclare',
          bigJokerCount: bjCount,
          hasDeclarer: currentDeclarerIdx !== null && currentDeclarerIdx !== undefined,
          isSelfDeclarer: isSelf,
          declarerJokerCount: prevCount
        });
        if (player.isBot) {
          setTimeout(() => tryBotAutoDeclareJoker(roomId, i), 0);
        }
      }

      // 如果有 pendingDeclarer 且该玩家收到非王牌，自动确定花色
      if (gs.pendingDeclarer === i && !card.isJoker) {
        const declareCount = gs._pendingJokerCount || 1;
        const suit = getSuitForNthJoker(player, declareCount) || card.suit;
        const bigCount = player.hand.filter(c => c.jokerType === 'big').length;
        gs.declarer = { playerIdx: i, suit, jokerCount: declareCount };
        gs.declarerPlayerIdx = i;
        gs.trumpSuit = suit;
        gs.bankerIndex = i;
        gs.pendingDeclarer = null;

        broadcastToRoom(roomId, {
          type: 'jokerDeclared',
          playerIndex: i,
          playerName: player.name,
          suit,
          suitName: SUIT_NAMES[suit],
          jokerCount: declareCount,
          canCounter: declareCount < 2,
          autoCard: card
        });
        showBottomCardsPeekIfPending(room, roomId);

        // 如果还有更多大王，通知可以继续亮
        if (bigCount > declareCount) {
          sendTo(player.ws, {
            type: 'canDeclare',
            bigJokerCount: bigCount,
            hasDeclarer: true,
            isSelfDeclarer: true,
            declarerJokerCount: declareCount
          });
          if (player.isBot) {
            setTimeout(() => tryBotAutoDeclareJoker(roomId, i), 0);
          }
        }

        scheduleDeclareFinalize(room, roomId);
      }
    }
  }

  gs.dealRound++;
}

function autoSetTrump(room, roomId) {
  const gs = room.gameState;
  let trumpCard = gs.bottomCards.find(c => !c.isJoker);
  if (!trumpCard) trumpCard = gs.bottomCards[0];
  gs.trumpSuit = trumpCard.isJoker ? SUITS[0] : trumpCard.suit;
  gs.bankerIndex = 0;

  if (room.persistent.isFirstGame) {
    room.persistent.trumpSuit = gs.trumpSuit;
    room.persistent.bankerIndex = 0;
    room.persistent.isFirstGame = false;
  }

  broadcastToRoom(roomId, {
    type: 'autoTrumpSet',
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit],
    bankerIndex: 0,
    bankerName: room.players[0].name
  });
  showBottomCardsPeekIfPending(room, roomId);

  setTimeout(() => startBurying(room, roomId), 1000);
}

// 发牌结束后超时无人亮牌时，由第一个摸到大王的玩家自动亮牌；若无人有大王则退回到底牌自动定主
function autoFirstJokerDeclare(room, roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'declaring') return;

  // 已经有人正式亮牌了，直接进入 finalize 流程
  if (gs.declarer && typeof gs.declarer.playerIdx === 'number') {
    finalizeDeclare(room, roomId);
    return;
  }

  const idx = gs.firstBigJokerOwner;
  if (idx === null || idx === undefined || !room.players[idx]) {
    // 理论上不会发生；兜底：仍然按底牌自动定主
    autoSetTrump(room, roomId);
    return;
  }

  const player = room.players[idx];
  const hand = player.hand || [];
  const bigCount = hand.filter(c => c.jokerType === 'big').length;
  if (bigCount <= 0) {
    autoSetTrump(room, roomId);
    return;
  }

  // 按该玩家大王后的第一张非王牌确定花色，并把那张牌一并亮出
  const suit = getSuitForNthJoker(player, bigCount) || SUITS[0];
  let autoCard = null;
  const bigIndexes = [];
  for (let i = 0; i < hand.length; i++) {
    if (hand[i].jokerType === 'big') bigIndexes.push(i);
  }
  if (bigIndexes.length > 0) {
    const useIdx = bigIndexes[Math.min(bigCount - 1, bigIndexes.length - 1)];
    for (let j = useIdx + 1; j < hand.length; j++) {
      const c = hand[j];
      if (!c.isJoker) { autoCard = c; break; }
    }
    if (!autoCard) {
      autoCard = hand.find(c => !c.isJoker) || null;
    }
  }

  gs.declarer = { playerIdx: idx, suit, jokerCount: bigCount };
  gs.declarerPlayerIdx = idx;
  gs.trumpSuit = suit;
  gs.bankerIndex = idx;
  gs.pendingDeclarer = null;
  gs._pendingJokerCount = bigCount;

  broadcastToRoom(roomId, {
    type: 'jokerDeclared',
    playerIndex: idx,
    playerName: player.name,
    suit,
    suitName: SUIT_NAMES[suit],
    jokerCount: bigCount,
    canCounter: bigCount < 2,
    autoCard
  });
  // 首次自动亮主：现在允许底牌公开（10秒）
  showBottomCardsPeekIfPending(room, roomId);

  scheduleDeclareFinalize(room, roomId);
}

function handleDeclareJoker(ws, _msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState) return;
  // 只有首局允许亮牌，后续局沿用上一局主花色
  if (!room.persistent.isFirstGame) {
    return sendTo(ws, { type: 'error', message: '本局沿用上一局的主花色，不能重新亮牌' });
  }
  if (room.gameState.phase !== 'declaring' && room.gameState.phase !== 'dealing') return;

  const gs = room.gameState;
  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) return;
  const player = room.players[playerIdx];
  const bigJokerCount = player.hand.filter(c => c.jokerType === 'big').length;
  if (bigJokerCount === 0) return sendTo(ws, { type: 'error', message: '没有大王，无法亮牌' });

  const currentDeclarerIdx = gs.declarerPlayerIdx ?? gs.pendingDeclarer;
  const isSameDeclarer = currentDeclarerIdx === playerIdx;

  // 计算本次亮牌张数
  let declareWithCount;

  if (currentDeclarerIdx !== null && currentDeclarerIdx !== undefined) {
    if (isSameDeclarer) {
      // 同一玩家递增亮牌：每次+1
      const prevCount = gs.declarer ? gs.declarer.jokerCount : (gs._pendingJokerCount || 0);
      declareWithCount = prevCount + 1;
      if (declareWithCount > bigJokerCount) {
        return sendTo(ws, { type: 'error', message: '大王数量不足' });
      }

      if (gs.declarer) {
        // 花色已确定，递增大王数量
        gs.declarer.jokerCount = declareWithCount;
        gs._pendingJokerCount = declareWithCount;

        // 根据第 declareWithCount 张大王后面的那张非王牌，重新确定主花色
        const newSuit = getSuitForNthJoker(player, declareWithCount) || gs.declarer.suit;
        gs.declarer.suit = newSuit;
        gs.trumpSuit = newSuit;

        // 计算当前第 declareWithCount 张大王后面的那张非王牌，用于前端展示
        let autoCard = null;
        const hand = player.hand || [];
        const bigIndexes = [];
        for (let i = 0; i < hand.length; i++) {
          if (hand[i].jokerType === 'big') bigIndexes.push(i);
        }
        if (bigIndexes.length > 0) {
          const useIdx = bigIndexes[Math.min(declareWithCount - 1, bigIndexes.length - 1)];
          for (let j = useIdx + 1; j < hand.length; j++) {
            const c = hand[j];
            if (!c.isJoker) { autoCard = c; break; }
          }
          if (!autoCard) {
            autoCard = hand.find(c => !c.isJoker) || null;
          }
        }

        scheduleDeclareFinalize(room, ws.roomId);

        broadcastToRoom(ws.roomId, {
          type: 'jokerDeclared',
          playerIndex: playerIdx,
          playerName: player.name,
          suit: gs.declarer.suit,
          suitName: SUIT_NAMES[gs.declarer.suit],
          jokerCount: declareWithCount,
          canCounter: false,
          autoCard
        });
        // 首次正式亮主：允许底牌公开（10秒）
        showBottomCardsPeekIfPending(room, ws.roomId);

        // 如果还有更多大王，通知可以继续亮
        if (bigJokerCount > declareWithCount) {
          sendTo(ws, {
            type: 'canDeclare',
            bigJokerCount,
            hasDeclarer: true,
            isSelfDeclarer: true,
            declarerJokerCount: declareWithCount
          });
          if (player.isBot) {
            setTimeout(() => tryBotAutoDeclareJoker(ws.roomId, playerIdx), 0);
          }
        }
        return;
      }

      // 仍在等待花色确定（pendingDeclarer），递增数量
      gs._pendingJokerCount = declareWithCount;
      broadcastToRoom(ws.roomId, {
        type: 'declareStarted',
        playerIndex: playerIdx,
        playerName: player.name,
        jokerCount: declareWithCount
      });
      return;
    } else {
      // 其他玩家反亮：需要2张大王
      if (bigJokerCount < 2) {
        return sendTo(ws, { type: 'error', message: '需要2张大王才能反亮牌' });
      }
      declareWithCount = 2;
      gs.declarer = null;
      gs.declarerPlayerIdx = null;
      gs.trumpSuit = null;
      gs.bankerIndex = -1;
      gs.pendingDeclarer = null;
      gs._pendingJokerCount = 0;
      clearDeclareTimer(gs);

      broadcastToRoom(ws.roomId, {
        type: 'counterDeclareStarted',
        playerIndex: playerIdx,
        playerName: player.name,
        jokerCount: declareWithCount
      });
    }
  } else {
    // 首次亮牌：用1张
    declareWithCount = 1;
    broadcastToRoom(ws.roomId, {
      type: 'declareStarted',
      playerIndex: playerIdx,
      playerName: player.name,
      jokerCount: declareWithCount
    });
  }

  gs._pendingJokerCount = declareWithCount;

  if (gs.phase === 'dealing') {
    gs.pendingDeclarer = playerIdx;
  } else {
    // 发牌已结束：根据第 declareWithCount 张大王后的第一张非王牌确定花色
    const suit = getSuitForNthJoker(player, declareWithCount) || SUITS[0];

    gs.declarer = { playerIdx, suit, jokerCount: declareWithCount };
    gs.declarerPlayerIdx = playerIdx;
    gs.trumpSuit = suit;
    gs.bankerIndex = playerIdx;
    gs.pendingDeclarer = null;

    // 计算当前第 declareWithCount 张大王后面的那张非王牌，用于前端展示
    let autoCard = null;
    const hand = player.hand || [];
    const bigIndexes = [];
    for (let i = 0; i < hand.length; i++) {
      if (hand[i].jokerType === 'big') bigIndexes.push(i);
    }
    if (bigIndexes.length > 0) {
      const useIdx = bigIndexes[Math.min(declareWithCount - 1, bigIndexes.length - 1)];
      for (let j = useIdx + 1; j < hand.length; j++) {
        const c = hand[j];
        if (!c.isJoker) { autoCard = c; break; }
      }
      if (!autoCard) {
        autoCard = hand.find(c => !c.isJoker) || null;
      }
    }

    scheduleDeclareFinalize(room, ws.roomId);

    broadcastToRoom(ws.roomId, {
      type: 'jokerDeclared',
      playerIndex: playerIdx,
      playerName: player.name,
      suit,
      suitName: SUIT_NAMES[suit],
      jokerCount: declareWithCount,
      canCounter: declareWithCount < 2,
      autoCard
    });
    // 亮主确定花色后：允许底牌公开（10秒）
    showBottomCardsPeekIfPending(room, ws.roomId);

    // 如果还有更多大王，通知可以继续亮
    if (bigJokerCount > declareWithCount) {
      sendTo(ws, {
        type: 'canDeclare',
        bigJokerCount,
        hasDeclarer: true,
        isSelfDeclarer: true,
        declarerJokerCount: declareWithCount
      });
      if (player.isBot) {
        setTimeout(() => tryBotAutoDeclareJoker(ws.roomId, playerIdx), 0);
      }
    }
  }
}

function finalizeDeclare(room, roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'declaring') return;
  if (gs._declareFinalized) return;
  gs._declareFinalized = true;
  clearDeclareTimer(gs);

  // 首局亮主确定后，保存到 persistent
  if (room.persistent.isFirstGame) {
    room.persistent.trumpSuit = gs.trumpSuit;
    room.persistent.bankerIndex = gs.bankerIndex;
    room.persistent.isFirstGame = false;
  }

  broadcastToRoom(roomId, {
    type: 'declareFinal',
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit],
    bankerIndex: gs.bankerIndex,
    bankerName: room.players[gs.bankerIndex].name
  });
  setTimeout(() => startBurying(room, roomId), 1500);
}

function handleSkipDeclare(ws) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState) return;
  if (room.gameState.phase !== 'declaring' && room.gameState.phase !== 'dealing') return;
  room.gameState.declareCount = (room.gameState.declareCount || 0) + 1;
  if (room.gameState.declareCount >= 4 && !room.gameState.declarer) {
    clearDeclareTimer(room.gameState);
    autoSetTrump(room, ws.roomId);
  }
}

function startBurying(room, roomId) {
  const gs = room.gameState;
  if (!gs) return;
  if (gs._bottomCardsDealt) {
    // 底牌已发过但扣底未完成时，补触发自动扣底（防止卡住）
    if (gs.phase === 'burying') scheduleAutoBuryForBanker(room, roomId);
    return;
  }
  gs._bottomCardsDealt = true;
  gs.phase = 'burying';

  const bankerIdx = gs.bankerIndex;
  const banker = room.players[bankerIdx];
  if (!banker) {
    console.error('开始扣底失败：庄家不存在', { roomId, bankerIndex: bankerIdx });
    return;
  }
  banker.hand.push(...gs.bottomCards);

  sendTo(banker.ws, {
    type: 'startBurying',
    hand: banker.hand,
    trumpSuit: gs.trumpSuit,
    trumpSuitName: SUIT_NAMES[gs.trumpSuit]
  });

  room.players.forEach((p, i) => {
    if (i !== bankerIdx) {
      sendTo(p.ws, {
        type: 'waitingBurying',
        bankerName: banker.name,
        trumpSuit: gs.trumpSuit,
        trumpSuitName: SUIT_NAMES[gs.trumpSuit]
      });
    }
  });

  // 庄家托管或机器人：自动扣底（失败会重试）
  if (banker.isBot || banker.autoPlay) {
    scheduleAutoBuryForBanker(room, roomId);
  }
}

function scheduleAutoBuryForBanker(room, roomId, delayMs = 2000, attempt = 0) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'burying') return;
  const banker = room.players[gs.bankerIndex];
  if (!banker || (!banker.isBot && !banker.autoPlay)) return;

  if (gs._autoBuryTimer) clearTimeout(gs._autoBuryTimer);
  gs._autoBuryTimer = setTimeout(() => {
    gs._autoBuryTimer = null;
    if (!room.gameState || room.gameState.phase !== 'burying') return;
    const ok = tryAutoBuryBanker(room, roomId);
    if (!ok && attempt < 5) {
      console.warn('自动扣底失败，准备重试', { roomId, attempt: attempt + 1 });
      scheduleAutoBuryForBanker(room, roomId, 1500, attempt + 1);
    } else if (!ok) {
      const bankerNow = room.players[room.gameState.bankerIndex];
      console.error('自动扣底失败，已达最大重试', {
        roomId,
        banker: bankerNow && bankerNow.name,
        handSize: bankerNow && bankerNow.hand ? bankerNow.hand.length : 0
      });
    }
  }, delayMs);
}

function tryAutoBuryBanker(room, _roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'burying') return false;
  const banker = room.players[gs.bankerIndex];
  if (!banker || !banker.ws) return false;
  const autoCards = getAutoBuryCards(banker, {
    ...gs,
    aiFlags: gs && gs.aiFlags ? { ...gs.aiFlags } : { ...DEFAULT_AI_FLAGS }
  });
  if (!autoCards || autoCards.length !== 6) return false;
  return handleBuryCards(banker.ws, { cardIds: autoCards });
}

function handleBuryCards(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState || room.gameState.phase !== 'burying') return false;

  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) return false;
  if (playerIdx !== room.gameState.bankerIndex) {
    sendTo(ws, { type: 'error', message: '只有庄家才能扣底牌' });
    return false;
  }

  const { cardIds } = msg || {};
  if (!Array.isArray(cardIds) || cardIds.length !== 6) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_invalid_bury', detail: '扣底张数异常' });
    sendTo(ws, { type: 'error', message: '必须选择6张底牌' });
    return false;
  }
  if (new Set(cardIds).size !== 6) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_invalid_bury', detail: '扣底包含重复牌 ID' });
    sendTo(ws, { type: 'error', message: '底牌选择存在重复，请重新选择' });
    return false;
  }

  const banker = room.players[playerIdx];
  const buryCards = cardIds.map(id => banker.hand.find(c => c.id === id)).filter(Boolean);
  if (buryCards.length !== 6) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_invalid_bury', detail: '扣底牌不在手牌中' });
    sendTo(ws, { type: 'error', message: '无效的牌，请重新选择' });
    return false;
  }

  const beforeLen = banker.hand.length;
  cardIds.forEach(id => {
    const i = banker.hand.findIndex(c => c.id === id);
    if (i !== -1) banker.hand.splice(i, 1);
  });
  if (banker.hand.length !== beforeLen - 6) {
    sendTo(ws, { type: 'error', message: '扣底失败：手牌扣除数量异常，请重新选择' });
    return false;
  }

  // 扣底确认成功后立即隐藏底牌明牌
  try { broadcastToRoom(ws.roomId, { type: 'hideBottomCards' }); } catch (_) {}

  if (room.gameState._autoBuryTimer) {
    clearTimeout(room.gameState._autoBuryTimer);
    room.gameState._autoBuryTimer = null;
  }

  room.gameState.bottomCards = buryCards;
  startJokerClaimPhase(room, ws.roomId);
  return true;
}

function buildJokerClaimStatus(room) {
  const choices = (room.gameState && room.gameState.jokerClaimChoices) || [];
  const decided = [];
  let pending = 0;
  choices.forEach((c, idx) => {
    if (c === null || c === undefined) {
      pending++;
    } else {
      decided.push({
        playerIndex: idx,
        playerName: room.players[idx] && room.players[idx].name
      });
    }
  });
  return { pending, decided };
}

function broadcastJokerClaimUpdate(room, roomId) {
  const status = buildJokerClaimStatus(room);
  broadcastToRoom(roomId, {
    type: 'jokerClaimUpdate',
    pendingCount: status.pending,
    decided: status.decided
  });
}

function scheduleBotJokerClaim(room, roomId, playerIdx) {
  const player = room.players[playerIdx];
  if (!player || (!player.isBot && !player.autoPlay)) return;
  setTimeout(() => {
    const r = rooms[roomId];
    if (!r || !r.gameState || r.gameState.phase !== 'jokerClaim') return;
    const choices = r.gameState.jokerClaimChoices || [];
    if (choices[playerIdx] !== null && choices[playerIdx] !== undefined) return;
    const amBankerTeam = getTeamOfPlayer(r, playerIdx) === getTeamOfPlayer(r, r.gameState.bankerIndex);
    const claimCount = getAutoJokerClaimCount(player, {
      trumpSuit: r.gameState.trumpSuit,
      currentLevel: r.gameState.currentLevel
    }, { amBankerTeam });
    applyJokerClaimChoice(r, roomId, playerIdx, claimCount, player.ws);
  }, 400 + playerIdx * 200);
}

function startJokerClaimPhase(room, roomId) {
  const gs = room.gameState;
  if (!gs) return;

  gs.phase = 'jokerClaim';
  gs.jokerClaimChoices = [null, null, null, null];
  // 庄家刚完成扣底，不再询问扣王，自动视为不扣
  if (gs.bankerIndex >= 0 && gs.bankerIndex < 4) {
    gs.jokerClaimChoices[gs.bankerIndex] = 0;
  }
  gs.currentTurn = gs.bankerIndex;
  gs.roundPlays = [];
  gs.playerRoundScores = gs.playerRoundScores || [0, 0, 0, 0];
  gs.playerScoreCards = gs.playerScoreCards || [[], [], [], []];

  const handCounts = room.players.map(p => p.hand.length);
  const status = buildJokerClaimStatus(room);

  const pending = gs.jokerClaimChoices.filter(c => c === null || c === undefined).length;
  if (pending === 0) {
    finalizeJokerClaimPhase(room, roomId);
    return;
  }

  room.players.forEach((p, i) => {
    sendTo(p.ws, {
      type: 'jokerClaimStart',
      bankerIndex: gs.bankerIndex,
      bankerName: room.players[gs.bankerIndex]?.name,
      hand: p.hand,
      trumpSuit: gs.trumpSuit,
      trumpSuitName: SUIT_NAMES[gs.trumpSuit],
      currentLevel: gs.currentLevel,
      playerRoundScores: gs.playerRoundScores,
      handCounts,
      ...bottomCardsClientPayload(gs, i),
      bigJokerCount: countBigJokersInHand(p),
      pendingCount: status.pending,
      decided: status.decided,
      bankerSkipsJokerClaim: true
    });
    if (i !== gs.bankerIndex) {
      scheduleBotJokerClaim(room, roomId, i);
    }
  });
}

function applyJokerClaimChoice(room, roomId, playerIdx, count, ws) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'jokerClaim') return false;

  if (!gs.jokerClaimChoices) gs.jokerClaimChoices = [null, null, null, null];
  if (gs.jokerClaimChoices[playerIdx] !== null && gs.jokerClaimChoices[playerIdx] !== undefined) {
    if (ws) sendTo(ws, { type: 'error', message: '您已选择过扣王' });
    return false;
  }

  if (playerIdx === gs.bankerIndex) {
    if (ws) sendTo(ws, { type: 'error', message: '庄家无需选择扣王' });
    return false;
  }

  const player = room.players[playerIdx];
  const bigCount = countBigJokersInHand(player);
  const n = Math.floor(Number(count));
  if (!Number.isFinite(n) || n < 0 || n > bigCount) {
    if (ws) sendTo(ws, { type: 'error', message: '扣王张数不正确' });
    return false;
  }

  gs.jokerClaimChoices[playerIdx] = n;
  broadcastJokerClaimUpdate(room, roomId);

  const pending = gs.jokerClaimChoices.filter(c => c === null || c === undefined).length;
  if (pending > 0) return true;

  finalizeJokerClaimPhase(room, roomId);
  return true;
}

function handleJokerClaimChoice(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState || room.gameState.phase !== 'jokerClaim') {
    return sendTo(ws, { type: 'error', message: '当前不在扣王阶段' });
  }

  const playerIdx = room.players.findIndex(p => p.ws === ws || p.playerId === ws.playerId);
  if (playerIdx === -1) {
    return sendTo(ws, { type: 'error', message: '未在房间中' });
  }

  const count = msg && msg.count !== undefined ? msg.count : 0;
  applyJokerClaimChoice(room, ws.roomId, playerIdx, count, ws);
}

function finalizeJokerClaimPhase(room, roomId) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'jokerClaim') return;

  let bottom = [...(gs.bottomCards || [])];
  const results = [];

  for (let i = 0; i < room.players.length; i++) {
    const requested = gs.jokerClaimChoices[i] || 0;
    if (requested <= 0) continue;

    const player = room.players[i];
    const { taken, remaining } = pickCardsFromBottomForJokerClaim(
      bottom,
      requested,
      gs.trumpSuit,
      gs.currentLevel
    );
    bottom = remaining;
    if (taken.length > 0) {
      player.hand.push(...taken);
    }

    const jokersToBottom = takeBigJokersFromHand(player, requested);
    if (jokersToBottom.length > 0) {
      bottom.push(...jokersToBottom);
    }

    results.push({
      playerIndex: i,
      playerName: player?.name,
      requested,
      taken: taken.length,
      jokersToBottom: jokersToBottom.length
    });
  }

  gs.bottomCards = bottom;
  gs.phase = 'playing';
  gs.currentTurn = gs.bankerIndex;

  // Stage 93: 创建复盘记录（发牌定庄完成后）
  try {
    gs._replayRecord = replayStore.createMatchRecord({
      players: room.players.map((p, i) => ({
        seat: i,
        name: p.name || `Bot${i}`,
        isBot: !!p.isBot
      })),
      bankerSeat: gs.bankerIndex >= 0 ? gs.bankerIndex : 0,
      trumpSuit: gs.trumpSuit || '',
      trumpRank: gs.currentLevel || '',
      bottomCards: gs.bottomCards || [],
      initialHands: room.players.map(p => Array.isArray(p.hand) ? p.hand.slice() : []),
      roomId: roomId
    });
  } catch (err) {
    console.error('[replay] createMatchRecord 失败:', err.message || err);
    gs._replayRecord = null;
  }

  const handCounts = room.players.map(p => p.hand.length);

  room.players.forEach((p, i) => {
    sendTo(p.ws, {
      type: 'jokerClaimDone',
      results,
      bankerIndex: gs.bankerIndex,
      bankerName: room.players[gs.bankerIndex]?.name,
      currentTurn: gs.bankerIndex,
      hand: p.hand,
      trumpSuit: gs.trumpSuit,
      trumpSuitName: SUIT_NAMES[gs.trumpSuit],
      currentLevel: gs.currentLevel,
      playerRoundScores: gs.playerRoundScores,
      handCounts,
      ...bottomCardsClientPayload(gs, i)
    });
  });

  const firstTurnIdx = gs.currentTurn;
  const firstToPlay = room.players[firstTurnIdx];
  if (firstToPlay && (firstToPlay.isBot || firstToPlay.autoPlay)) {
    setTimeout(() => {
      const r = rooms[roomId];
      const g = r && r.gameState;
      if (!g || g.phase !== 'playing' || g.currentTurn !== firstTurnIdx) return;
      executeAutoPlay(r, roomId, firstTurnIdx);
    }, 1000);
  } else {
    schedulePlayTurnTimer(room, roomId);
  }
}

// 公开房单手出牌倒计时（默认 30 秒，超时自动托管出牌防恶意卡桌；熟人私人房不限时）
const HUOLONG_TURN_TIMEOUT_SEC = Math.max(0, parseInt(process.env.HUOLONG_TURN_TIMEOUT_SEC ?? '30', 10) || 0);

function clearPlayTurnTimer(gs) {
  if (gs && gs._playTurnTimer) {
    clearTimeout(gs._playTurnTimer);
    gs._playTurnTimer = null;
  }
}

function schedulePlayTurnTimer(room, roomId) {
  const gs = room && room.gameState;
  if (!gs) return;
  clearPlayTurnTimer(gs);
  if (HUOLONG_TURN_TIMEOUT_SEC <= 0 || room.isPrivate || gs.phase !== 'playing') return;
  const turnIdx = gs.currentTurn;
  const target = room.players[turnIdx];
  if (!target || target.isBot || target.autoPlay) return;

  broadcastToRoom(roomId, {
    type: 'turnTimer',
    currentTurn: turnIdx,
    timeoutSec: HUOLONG_TURN_TIMEOUT_SEC
  });

  gs._playTurnTimer = setTimeout(() => {
    const r = rooms[roomId];
    const g = r && r.gameState;
    if (!g || g.phase !== 'playing' || g.currentTurn !== turnIdx) return;
    const p = r.players[turnIdx];
    if (!p || p.isBot) return;
    p.autoPlay = true;
    sendTo(p.ws, { type: 'autoPlayToggle', enabled: true });
    addServerLog(r, roomId, `${p.name} 出牌超时，已自动托管`);
    executeAutoPlay(r, roomId, turnIdx);
  }, HUOLONG_TURN_TIMEOUT_SEC * 1000);
  gs._playTurnTimer.unref?.();
}

// ===================== 出牌逻辑 =====================
function handlePlayCards(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room || !room.gameState || room.gameState.phase !== 'playing') return;

  const playerIdx = room.players.findIndex(p => p.ws === ws);
  if (playerIdx !== room.gameState.currentTurn) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_out_of_turn', detail: '非当前回合尝试出牌' });
    return sendTo(ws, { type: 'error', message: '还没到您的回合' });
  }

  const { cardIds } = msg || {};
  if (!Array.isArray(cardIds) || cardIds.length === 0) return sendTo(ws, { type: 'error', message: '请选择要出的牌' });
  if (new Set(cardIds).size !== cardIds.length) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_dup_cards', detail: '出牌包含重复牌 ID' });
    return sendTo(ws, { type: 'error', message: '出牌包含重复牌张，请重新选择' });
  }

  const player = room.players[playerIdx];
  const cards = cardIds.map(id => player.hand.find(c => c.id === id)).filter(Boolean);
  if (cards.length !== cardIds.length) {
    antiCheat?.recordViolation({ username: ws.playerName, game: GAME, type: 'huolong_card_not_in_hand', detail: '尝试打出不在手牌中的牌' });
    return sendTo(ws, { type: 'error', message: '牌不在手中' });
  }

  const gs = room.gameState;

  // 首家出牌验证：多张必须同花色同点数
  if (gs.roundPlays.length === 0 && cards.length > 1) {
    const first = cards[0];
    const allSame = cards.every(c => c.suit === first.suit && c.value === first.value);
    if (!allSame) {
      return sendTo(ws, { type: 'error', message: '首家出多张牌必须是相同花色和点数（如：两个红桃7）' });
    }
    if (cards.length > 3) {
      return sendTo(ws, { type: 'error', message: '最多出3张相同的牌' });
    }
  }

  // 跟牌张数验证
  if (gs.roundPlays.length > 0) {
    const firstCount = gs.roundPlays[0].cards.length;
    if (cards.length !== firstCount) {
      return sendTo(ws, { type: 'error', message: `需要出${firstCount}张牌` });
    }

    // 有相同花色必须出相同花色
    const leadCard = gs.roundPlays[0].cards[0];
    const leadIsMain = isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
    const leadSuit = leadIsMain ? '__main__' : leadCard.suit;

    const handMatchCards = player.hand.filter(c => {
      const isMain = isMainCard(c, gs.trumpSuit, gs.currentLevel);
      return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
    });

    if (handMatchCards.length > 0) {
      const playMatchCards = cards.filter(c => {
        const isMain = isMainCard(c, gs.trumpSuit, gs.currentLevel);
        return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
      });
      if (playMatchCards.length < Math.min(handMatchCards.length, cards.length)) {
        return sendTo(ws, { type: 'error', message: `有${leadIsMain ? '主牌' : SUIT_NAMES[leadSuit]}必须先出` });
      }
    }
  }

  // 所有合法性校验通过后再清除出牌倒计时，防止非法出牌误消计时器
  clearPlayTurnTimer(gs);

  // 从手牌移除
  cardIds.forEach(id => {
    const i = player.hand.findIndex(c => c.id === id);
    if (i !== -1) player.hand.splice(i, 1);
  });

  gs.roundPlays.push({ playerIndex: playerIdx, playerName: player.name, position: player.position, cards });
  recordPlayedHistory(gs, playerIdx, player, cards);

  room.players.forEach(p => {
    sendTo(p.ws, {
      type: 'cardsPlayed',
      playerIndex: playerIdx,
      playerName: player.name,
      position: player.position,
      cards,
      handCount: player.hand.length,
      roundCount: gs.roundPlays.length
    });
  });

  if (gs.roundPlays.length === 4) {
    setTimeout(() => {
      if (room.gameState !== gs) return;
      endRound(room, ws.roomId);
    }, 800);
  } else {
    // 出牌顺序：上家 → 左家 → 下家 → 右家（按物理座位顺序）
    gs.currentTurn = getNextPlayerBySeat(room, playerIdx);
    broadcastToRoom(ws.roomId, {
      type: 'nextTurn',
      currentTurn: gs.currentTurn,
      playerName: room.players[gs.currentTurn].name
    });

    // 如果下一个玩家已开启托管，自动出牌
    const nextPlayer = room.players[gs.currentTurn];
    if (nextPlayer && nextPlayer.autoPlay) {
      setTimeout(() => {
        if (room.gameState === gs && gs.phase === 'playing' && gs.currentTurn === room.players.indexOf(nextPlayer)) {
          executeAutoPlay(room, ws.roomId, gs.currentTurn);
        }
      }, 1000);
    } else {
      schedulePlayTurnTimer(room, ws.roomId);
    }
  }
}

// ===================== 托管自动出牌 =====================
function handleAutoPlay(ws) {
  const room = rooms[ws.roomId];
  if (!room) return;
  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  player.autoPlay = !player.autoPlay;
  sendTo(ws, { type: 'autoPlayToggle', enabled: player.autoPlay });

  if (player.autoPlay) {
    addServerLog(room, ws.roomId, `${player.name} 开启了托管`);
    const gs = room.gameState;
    if (gs && gs.phase === 'burying' && room.players.indexOf(player) === gs.bankerIndex) {
      scheduleAutoBuryForBanker(room, ws.roomId, 800);
    } else if (gs && gs.phase === 'playing') {
      const playerIdx = room.players.indexOf(player);
      if (gs.currentTurn === playerIdx) {
        setTimeout(() => {
          if (room.gameState === gs && gs.phase === 'playing' && gs.currentTurn === playerIdx) {
            executeAutoPlay(room, ws.roomId, playerIdx);
          }
        }, 800);
      }
    }
  } else {
    addServerLog(room, ws.roomId, `${player.name} 取消了托管`);
  }
}

function addServerLog(room, roomId, message) {
  broadcastToRoom(roomId, { type: 'chat', playerName: '系统', message });
}

// ===================== AI 全局事件循环监控与两级降级阀 =====================
const _monitorEventLoopDelay = typeof monitorEventLoopDelay === 'function'
  ? monitorEventLoopDelay
  : require('perf_hooks').monitorEventLoopDelay;
const eventLoopHistogram = _monitorEventLoopDelay({ resolution: 20 });
eventLoopHistogram.enable();
let aiLoadLevel = 0; // 0=正常 1=轻度降级 2=重度降级
let aiLoadLowStreak = 0;
const lastEventLoopLagMsRef = { value: 0 }; // 最近一次 1s 窗口 P95 事件循环延迟，供 hint-ai Stage90 降级阀使用

function getEffectiveAiBudget(role) {
  const level = aiLoadLevel;
  if (role === 'bot') {
    if (level >= 2) return { isVip: false, worldCount: 0, maxThinkMs: 0 };
    if (level === 1) return { isVip: true, worldCount: 4, maxThinkMs: 4 };
    return { isVip: true, worldCount: 10, maxThinkMs: 8 };
  }
  if (level >= 2) return { isVip: true, worldCount: 4, maxThinkMs: 4 };
  if (level === 1) return { isVip: true, worldCount: 8, maxThinkMs: 8 };
  return { isVip: true, worldCount: 18, maxThinkMs: 18 };
}

const aiLoadTimer = setInterval(() => {
  const elLagMs = eventLoopHistogram.percentile(95) / 1e6;
  lastEventLoopLagMsRef.value = Number.isFinite(elLagMs) ? Math.max(0, elLagMs) : 0;
  eventLoopHistogram.reset();
  if (elLagMs >= 80) {
    aiLoadLevel = 2;
    aiLoadLowStreak = 0;
  } else if (elLagMs >= 40) {
    aiLoadLevel = Math.max(aiLoadLevel, 1);
    aiLoadLowStreak = 0;
  } else if (elLagMs < 25) {
    aiLoadLowStreak++;
    if (aiLoadLowStreak >= 3 && aiLoadLevel > 0) {
      aiLoadLevel--;
      aiLoadLowStreak = 0;
    }
  } else {
    aiLoadLowStreak = 0;
  }
}, 1000);
aiLoadTimer.unref?.();

function executeAutoPlay(room, roomId, playerIdx) {
  const gs = room.gameState;
  if (!gs || gs.phase !== 'playing' || gs.currentTurn !== playerIdx) return;
  clearPlayTurnTimer(gs);

  const player = room.players[playerIdx];
  if (!player || player.hand.length === 0) return;

  const hintGs = buildPublicHintGs(room, gs, playerIdx);
  let cardIds = getHintCards(player, hintGs, getEffectiveAiBudget('bot')).cardIds;
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    cardIds = getAutoPlayCards(player, gs);
  }
  if (!cardIds || cardIds.length === 0) return;

  // 模拟出牌（复用 handlePlayCards 的内部逻辑）
  const cards = cardIds.map(id => player.hand.find(c => c.id === id)).filter(Boolean);
  cardIds.forEach(id => {
    const i = player.hand.findIndex(c => c.id === id);
    if (i !== -1) player.hand.splice(i, 1);
  });

  gs.roundPlays.push({ playerIndex: playerIdx, playerName: player.name, position: player.position, cards });
  recordPlayedHistory(gs, playerIdx, player, cards);

  room.players.forEach(p => {
    sendTo(p.ws, {
      type: 'cardsPlayed',
      playerIndex: playerIdx,
      playerName: player.name,
      position: player.position,
      cards,
      handCount: player.hand.length,
      roundCount: gs.roundPlays.length
    });
  });

  if (gs.roundPlays.length === 4) {
    setTimeout(() => {
      if (room.gameState !== gs) return;
      _callEndRound(room, roomId);
    }, 800);
  } else {
    // 使用与正常出牌相同的物理座位顺序（固定逆时针）
    gs.currentTurn = getNextPlayerBySeat(room, playerIdx);
    broadcastToRoom(roomId, {
      type: 'nextTurn',
      currentTurn: gs.currentTurn,
      playerName: room.players[gs.currentTurn].name
    });

    const nextPlayer = room.players[gs.currentTurn];
    if (nextPlayer && nextPlayer.autoPlay) {
      setTimeout(() => {
        if (room.gameState === gs && gs.phase === 'playing' && gs.currentTurn === room.players.indexOf(nextPlayer)) {
          executeAutoPlay(room, roomId, gs.currentTurn);
        }
      }, 1000);
    } else {
      schedulePlayTurnTimer(room, roomId);
    }
  }
}

// 每墩与单局结算已拆至 ./settlement.js
const { endRound } = createSettlementHandlers({
  GAME,
  userStore,
  broadcastToRoom,
  broadcastRoomList,
  mapPlayersForClient,
  clearPlayTurnTimer,
  schedulePlayTurnTimer,
  executeAutoPlay,
  replayStore  // Stage 93: 复盘存储
});

function handleChat(ws, msg) {
  const room = rooms[ws.roomId];
  if (!room) return;
  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  const text = String((msg && msg.message) || '').trim().slice(0, 80);
  if (!text) return;

  const now = Date.now();
  if (player._lastChatAt && (now - player._lastChatAt) < 1500) return;
  player._lastChatAt = now;

  broadcastToRoom(ws.roomId, {
    type: 'chat',
    playerName: player.name || ws.playerName || '匿名',
    message: text
  });
}

function handleQuickChat(ws, data) {
  const room = rooms[ws.roomId];
  if (!room) return;
  const phraseId = String((data && data.phraseId) || '').trim();
  if (!Object.prototype.hasOwnProperty.call(QUICK_CHAT_PHRASES, phraseId)) return;
  const now = Date.now();

  if (ws.isSpectator) {
    const spec = Array.isArray(room.spectators) ? room.spectators.find(s => s && s.ws === ws) : null;
    if (!spec) return;
    if (spec.lastQuickChatAt && (now - spec.lastQuickChatAt) < 3000) return;
    spec.lastQuickChatAt = now;
    broadcastToRoom(ws.roomId, {
      type: 'quickChat',
      position: 'top',
      playerName: `[观战] ${spec.name}`,
      isSpectator: true,
      phraseId,
      text: QUICK_CHAT_PHRASES[phraseId]
    });
    return;
  }

  const player = room.players.find(p => p.ws === ws || p.playerId === ws.playerId);
  if (!player) return;

  if (player._lastQuickChatAt && (now - player._lastQuickChatAt) < 3000) return;
  player._lastQuickChatAt = now;

  broadcastToRoom(ws.roomId, {
    type: 'quickChat',
    position: player.position,
    playerName: player.name,
    phraseId,
    text: QUICK_CHAT_PHRASES[phraseId]
  });
}

function recordPlayedHistory(gs, playerIdx, player, cards) {
  if (!gs || !Array.isArray(cards) || cards.length === 0) return;
  gs.playedHistory = gs.playedHistory || [];
  const leadCard = (gs.roundPlays && gs.roundPlays[0] && gs.roundPlays[0].cards && gs.roundPlays[0].cards[0]) || cards[0];
  const leadIsMain = isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
  gs.playedHistory.push({
    playerIndex: playerIdx,
    position: player && player.position ? player.position : '',
    leadSuit: leadIsMain ? '__main__' : leadCard.suit,
    leadIsMain,
    leadCount: (gs.roundPlays && gs.roundPlays[0] && gs.roundPlays[0].cards) ? gs.roundPlays[0].cards.length : cards.length,
    cards: cards.map(c => ({ id: c.id, suit: c.suit, value: c.value, score: c.score, isJoker: c.isJoker, jokerType: c.jokerType }))
  });
}

const { DEFAULT_AI_FLAGS } = require('./ai/card-utils');

function buildPublicHintGs(room, gs, playerIdx) {
  // 严格仅传入公开牌桌与玩家本人合法可见的信息，杜绝透视他人手牌或隐藏底牌
  const bottomPayload = bottomCardsClientPayload(gs, playerIdx);
  const handCounts = {};
  room.players.forEach((p) => {
    if (p && p.position) handCounts[p.position] = Array.isArray(p.hand) ? p.hand.length : 0;
  });
  const bankerPlayer = (typeof gs.bankerIndex === 'number' && gs.bankerIndex >= 0) ? room.players[gs.bankerIndex] : null;
  return {
    trumpSuit: gs.trumpSuit,
    currentLevel: gs.currentLevel,
    roundPlays: gs.roundPlays,
    playedHistory: gs.playedHistory || [],
    idleScore: gs.idleScore || 0,
    bankerPosition: bankerPlayer ? bankerPlayer.position : null,
    handCounts,
    eventLoopLagMs: Number.isFinite(lastEventLoopLagMsRef.value) ? lastEventLoopLagMsRef.value : 0,
    aiFlags: { ...DEFAULT_AI_FLAGS },
    visibleBottomCards: bottomPayload.bottomVisible ? bottomPayload.peekBottomCards : null,
    bottomBigJokers: bottomPayload.bottomVisible && Array.isArray(bottomPayload.peekBottomCards)
      ? bottomPayload.peekBottomCards.filter(c => c && c.jokerType === 'big').length
      : 0
  };
}


  return {
    startGame,
    showBottomCardsPeekIfPending,
    tryBotAutoDeclareJoker,
    clearDeclareTimer,
    scheduleDeclareFinalize,
    scheduleAutoFirstJokerDeclare,
    dealNextRound,
    autoSetTrump,
    autoFirstJokerDeclare,
    handleDeclareJoker,
    finalizeDeclare,
    handleSkipDeclare,
    startBurying,
    scheduleAutoBuryForBanker,
    tryAutoBuryBanker,
    handleBuryCards,
    buildJokerClaimStatus,
    broadcastJokerClaimUpdate,
    scheduleBotJokerClaim,
    startJokerClaimPhase,
    applyJokerClaimChoice,
    handleJokerClaimChoice,
    finalizeJokerClaimPhase,
    clearPlayTurnTimer,
    schedulePlayTurnTimer,
    handlePlayCards,
    handleAutoPlay,
    addServerLog,
    getEffectiveAiBudget,
    executeAutoPlay,
    handleChat,
    handleQuickChat,
    recordPlayedHistory,
    buildPublicHintGs
  };
}

module.exports = { createTurnFlow };
