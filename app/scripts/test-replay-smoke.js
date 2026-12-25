/**
 * Stage 93 复盘存储端到端冒烟测试
 * 测试流程：createMatchRecord → appendTrick x N → finalizeAndSaveMatch → loadReplayData
 */
const path = require('path');
const { createSqliteStore } = require('../shared/db');
const replayStore = require('../games/huolong/replay-store');

// 使用临时数据库文件
const testDbPath = path.join(__dirname, '..', 'data', 'test-replay-smoke.db');
const fs = require('fs');
for (const suffix of ['', '-wal', '-shm']) {
  if (fs.existsSync(testDbPath + suffix)) fs.unlinkSync(testDbPath + suffix);
}

const db = createSqliteStore({ dbFile: testDbPath });
let exitCode = 0;

try {
  console.log('=== Stage 93 复盘存储冒烟测试 ===\n');

  // 1. 创建对局记录
  console.log('1. createMatchRecord...');
  const record = replayStore.createMatchRecord({
    players: [
      { seat: 0, name: '庄家', isBot: false },
      { seat: 1, name: '闲家1', isBot: true },
      { seat: 2, name: '闲家2', isBot: true },
      { seat: 3, name: '闲家3', isBot: true }
    ],
    bankerSeat: 0,
    trumpSuit: 'spade',
    trumpRank: '2',
    bottomCards: [
      { suit: 'heart', value: '5' },
      { suit: 'diamond', value: '10' }
    ],
    initialHands: [
      [{ suit: 'spade', value: '2' }, { suit: 'spade', value: '3' }],
      [{ suit: 'heart', value: 'A' }],
      [{ suit: 'diamond', value: 'K' }],
      [{ suit: 'club', value: 'J' }]
    ],
    roomId: 12345
  });
  console.log('   ✓ 记录创建成功');

  // 2. 追加几墩
  console.log('2. appendTrick...');
  replayStore.appendTrick(record, {
    index: 0,
    leader: 0,
    plays: [
      { seat: 0, cards: [{ suit: 'spade', value: '2' }] },
      { seat: 1, cards: [{ suit: 'spade', value: 'A' }] },
      { seat: 2, cards: [{ suit: 'heart', value: 'K' }] },
      { seat: 3, cards: [{ suit: 'club', value: 'J' }] }
    ],
    winner: 1,
    trickPoints: 15,
    idleScoreAfter: 15
  });
  replayStore.appendTrick(record, {
    index: 1,
    leader: 1,
    plays: [
      { seat: 1, cards: [{ suit: 'heart', value: 'A' }] },
      { seat: 2, cards: [{ suit: 'diamond', value: 'K' }] },
      { seat: 3, cards: [{ suit: 'club', value: 'J' }] },
      { seat: 0, cards: [{ suit: 'spade', value: '3' }] }
    ],
    winner: 1,
    trickPoints: 20,
    idleScoreAfter: 35
  });
  console.log('   ✓ 追加 2 墩成功');

  // 3. 终局落库
  console.log('3. finalizeAndSaveMatch...');
  const replayId = replayStore.finalizeAndSaveMatch(db, record, {
    idleScore: 35,
    bottomPoints: 15,
    bottomMult: 1,
    bankerWin: false,
    levelDelta: 0,
    winner: 'idle',
    scoreChanges: { '庄家': -10, '闲家1': 10 }
  });
  if (!replayId) throw new Error('replayId 为空');
  console.log(`   ✓ 落库成功，replayId = ${replayId}`);

  // 4. 从数据库读回
  console.log('4. loadReplayData...');
  const loaded = replayStore.loadReplayData(db, replayId);
  if (!loaded) throw new Error('读取复盘失败');
  if (loaded.version !== 1) throw new Error('version 不匹配');
  if (loaded.players.length !== 4) throw new Error('players 数量不匹配');
  if (loaded.tricks.length !== 2) throw new Error('tricks 数量不匹配');
  if (loaded.settlement.idleScore !== 35) throw new Error('settlement.idleScore 不匹配');

  // 检查大小
  const jsonStr = JSON.stringify(loaded);
  const sizeKB = (Buffer.byteLength(jsonStr, 'utf8') / 1024).toFixed(2);
  console.log(`   ✓ 读回成功，replay_data 大小 = ${sizeKB} KB`);

  // 5. 验证 /api/huolong/analyze 能读到
  console.log('5. 验证 API 可读取...');
  const record2 = db.getMatchRecordById(replayId);
  if (!record2) throw new Error('getMatchRecordById 失败');
  if (record2.game !== 'huolong') throw new Error('game 字段不匹配');
  if (!record2.replay) throw new Error('replay 数据为空');
  console.log('   ✓ API 可读取已完结复盘');

  console.log('\n=== 全部通过 ===');
} catch (err) {
  console.error('\n!!! 测试失败:', err.message || err);
  exitCode = 1;
} finally {
  // 清理临时数据库（createSqliteStore 返回 close()，兼容 closeStore()）
  try {
    if (typeof db.close === 'function') db.close();
    else if (typeof db.closeStore === 'function') db.closeStore();
  } catch (_) {}
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(testDbPath + suffix)) fs.unlinkSync(testDbPath + suffix);
    } catch (_) {}
  }
}
process.exit(exitCode);
