/**
 * 攉龙复盘存储模块（Stage 93 任务 2）
 * 复用 match_records 表（game='huolong'），moves_json 存 replay_data
 * 导出 3 个轻量接口供 index.js 调用：
 *   - createMatchRecord(meta): 创建对局记录，返回 record 对象
 *   - appendTrick(record, trickSnapshot): 追加墩快照到 record
 *   - finalizeAndSaveMatch(db, record, settlement): 终局落库，返回 replayId
 * 任何落库异常仅打日志绝不中断正常对局
 */

const REPLAY_VERSION = 1;

/**
 * 创建对局记录（发牌定庄后调用）
 * @param {object} meta - 对局元数据
 * @param {Array} meta.players - [{seat, name, isBot}]
 * @param {number} meta.bankerSeat - 庄家座位
 * @param {string} meta.trumpSuit - 主花色
 * @param {string} meta.trumpRank - 级牌
 * @param {Array} meta.bottomCards - 底牌
 * @param {Array} meta.initialHands - 初始手牌 [[...x4]]
 * @param {number} [meta.roomId] - 房间 ID
 * @returns {object} record - 对局记录对象（内存中，未落库）
 */
function createMatchRecord(meta) {
  const players = Array.isArray(meta.players) ? meta.players.map(p => ({
    seat: Number(p.seat) || 0,
    name: String(p.name || ''),
    isBot: !!p.isBot
  })) : [];

  return {
    _replayData: {
      version: REPLAY_VERSION,
      players,
      bankerSeat: Number(meta.bankerSeat) || 0,
      trumpSuit: meta.trumpSuit || '',
      trumpRank: meta.trumpRank || '',
      bottomCards: Array.isArray(meta.bottomCards) ? meta.bottomCards.map(cardToCompact) : [],
      initialHands: Array.isArray(meta.initialHands) ? meta.initialHands.map(h => Array.isArray(h) ? h.map(cardToCompact) : []) : [[], [], [], []],
      tricks: []
    },
    roomId: meta.roomId != null ? Number(meta.roomId) : null,
    createdAt: Date.now()
  };
}

/**
 * 追加墩快照（每墩结算后调用）
 * @param {object} record - createMatchRecord 返回的记录
 * @param {object} trickSnapshot - 墩快照
 * @param {number} trickSnapshot.index - 墩序号（0-based）
 * @param {number} trickSnapshot.leader - 领出座位
 * @param {Array} trickSnapshot.plays - [{seat, cards}]
 * @param {number} trickSnapshot.winner - 赢家座位
 * @param {number} trickSnapshot.trickPoints - 本墩分数
 * @param {number} trickSnapshot.idleScoreAfter - 闲家累计得分
 */
function appendTrick(record, trickSnapshot) {
  if (!record || !record._replayData) return;
  const tricks = record._replayData.tricks;
  tricks.push({
    index: Number(trickSnapshot.index) || tricks.length,
    leader: Number(trickSnapshot.leader) || 0,
    plays: Array.isArray(trickSnapshot.plays) ? trickSnapshot.plays.map(p => ({
      seat: Number(p.seat) || 0,
      cards: Array.isArray(p.cards) ? p.cards.map(cardToCompact) : []
    })) : [],
    winner: Number(trickSnapshot.winner) || 0,
    trickPoints: Number(trickSnapshot.trickPoints) || 0,
    idleScoreAfter: Number(trickSnapshot.idleScoreAfter) || 0
  });
}

/**
 * 终局落库（gameOver 时调用）
 * @param {object} db - 数据库 store 实例
 * @param {object} record - createMatchRecord 返回的记录
 * @param {object} settlement - 结算数据
 * @param {number} settlement.idleScore - 闲家最终得分
 * @param {number} settlement.bottomPoints - 底牌分数
 * @param {number} settlement.bottomMult - 抠底倍数
 * @param {boolean} settlement.bankerWin - 庄家是否获胜
 * @param {number} settlement.levelDelta - 级牌变化
 * @param {string} [settlement.winner] - 胜出方描述
 * @param {object} [settlement.scoreChanges] - 分数变化 {username: delta}
 * @returns {number|null} replayId - 复盘 ID，失败返回 null
 */
function finalizeAndSaveMatch(db, record, settlement) {
  if (!record || !record._replayData) return null;
  if (!db || typeof db.addMatchRecord !== 'function') {
    console.warn('[replay-store] db.addMatchRecord 不可用');
    return null;
  }

  // 补充 settlement 到 replayData
  record._replayData.settlement = {
    idleScore: Number(settlement.idleScore) || 0,
    bottomPoints: Number(settlement.bottomPoints) || 0,
    bottomMult: Number(settlement.bottomMult) || 1,
    bankerWin: !!settlement.bankerWin,
    levelDelta: Number(settlement.levelDelta) || 0
  };

  const replayData = record._replayData;
  const players = replayData.players;
  const scoreChanges = settlement.scoreChanges || {};

  // 确定 winner
  const winner = settlement.winner || (settlement.bankerWin ? 'banker' : 'idle');

  try {
    const matchId = db.addMatchRecord({
      game: 'huolong',
      roomId: record.roomId,
      winner,
      players: players.map(p => ({ name: p.name, isBot: p.isBot, seat: p.seat })),
      scoreChanges,
      moves: replayData,
      endedAt: new Date().toISOString()
    });

    // 清理内存记录
    delete record._replayData;
    delete record.createdAt;

    return matchId;
  } catch (err) {
    console.error('[replay-store] 落库失败:', err.message || err);
    return null;
  }
}

/**
 * 从数据库读取复盘数据
 * @param {object} db - 数据库 store 实例
 * @param {number} replayId - 复盘 ID
 * @returns {object|null} replayData - 复盘数据，不存在返回 null
 */
function loadReplayData(db, replayId) {
  if (!db || typeof db.getMatchRecordById !== 'function') return null;
  const record = db.getMatchRecordById(replayId);
  if (!record || record.game !== 'huolong') return null;
  return record.replay || null;
}

/**
 * 将牌转为紧凑格式（存储用）
 * @param {object} card - 牌对象
 * @returns {object} 紧凑格式 {s, v} 或原值
 */
function cardToCompact(card) {
  if (!card) return null;
  // 已经是紧凑格式
  if (card.s && card.v) return card;
  // 完整格式转紧凑
  if (card.suit && card.value) {
    return { s: card.suit, v: card.value };
  }
  return card;
}

/**
 * 将紧凑格式还原为完整牌对象
 * @param {object} compact - 紧凑格式 {s, v}
 * @returns {object} 完整牌对象
 */
function cardFromCompact(compact) {
  if (!compact) return null;
  if (compact.suit && compact.value) return compact;
  if (compact.s && compact.v) {
    return { suit: compact.s, value: compact.v };
  }
  return compact;
}

module.exports = {
  createMatchRecord,
  appendTrick,
  finalizeAndSaveMatch,
  loadReplayData,
  cardToCompact,
  cardFromCompact,
  REPLAY_VERSION
};
