/**
 * verify-all 套件 2：WebSocket 未鉴权拦截与四款游戏联机对局回归
 */
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

async function run(ctx) {
  const {
    ROOT, fail, assert, request, connectWs, tempDb, shared
  } = ctx;
  void fail;
  const { u1Name, u2Name, u3Name, u4Name } = shared;
  let { u1, u2, u3, u4, reLogin4, siteUtilsTxtRes } = shared;
  if (ctx.verifyPartition !== 'huolong') {
  console.log('\n=== 5. WebSocket 未鉴权拦截 ===');
  const unauthWs = await connectWs('/ws/huolong', null);
  unauthWs.sendJson({ type: 'identify', playerId: 'bad_id', name: u1Name });
  const errMsg = await unauthWs.waitFor((m) => m.type === 'error', 3000, 'unauth error');
  assert(errMsg.type === 'error', 'WS 未携带令牌 identify 被拒绝');
  unauthWs.close();

  console.log('\n=== 6. 五子棋 WS 完整对局回归 ===');
  {
    const w1 = await connectWs('/ws/gomoku', u1.token);
    const w2 = await connectWs('/ws/gomoku', u2.token);
    w1.sendJson({ type: 'identify', playerId: 'gk_1', name: u1Name });
    w2.sendJson({ type: 'identify', playerId: 'gk_2', name: u2Name });
    await w1.waitFor((m) => m.type === 'identified', 3000, 'gk w1 identified');
    await w2.waitFor((m) => m.type === 'identified', 3000, 'gk w2 identified');

    w1.sendJson({ type: 'joinRoom', roomId: 1 });
    await w1.waitFor((m) => m.type === 'joinedRoom', 3000, 'gk w1 joinedRoom');
    w2.sendJson({ type: 'joinRoom', roomId: 1 });
    await w2.waitFor((m) => m.type === 'joinedRoom', 3000, 'gk w2 joinedRoom');

    w1.sendJson({ type: 'ready' });
    w2.sendJson({ type: 'ready' });
    const started = await w1.waitFor((m) => m.type === 'gameStarted', 3000, 'gk gameStarted');
    assert(started.type === 'gameStarted', '五子棋双方准备后触发 gameStarted');

    w1.sendJson({ type: 'setPage', page: 'game' });
    w2.sendJson({ type: 'setPage', page: 'game' });
    // 黑方（先手）落子天元 (7,7)
    const turnIdx = started.gameState?.currentTurnIndex ?? 0;
    const firstWs = turnIdx === 0 ? w1 : w2;
    const secondWs = turnIdx === 0 ? w2 : w1;
    firstWs.sendJson({ type: 'placeStone', row: 7, col: 7 });
    const moved = await secondWs.waitFor((m) => m.type === 'stonePlaced' && m.row === 7 && m.col === 7, 3000, 'gk move synced');
    assert(moved.gameState?.board?.[7]?.[7] === 1, '五子棋落子状态同步正确');

    // 非 VIP 普通用户请求五子棋 AI 提示应被拦截
    secondWs.sendJson({ type: 'requestAiHint' });
    const hint = await secondWs.waitFor((m) => m.type === 'aiHint' || m.type === 'error', 4000, 'gk aiHint/error');
    assert(hint.type === 'error' && String(hint.message || '').includes('VIP'), '非 VIP 用户请求五子棋 AI 提示被拦截');

    // 五子棋认输验证
    const gkEndP = firstWs.waitFor((m) => m.type === 'gameEnd', 3000, 'gk resign gameEnd');
    secondWs.sendJson({ type: 'resign' });
    const gkEnd = await gkEndP;
    assert(
      gkEnd.reason === 'resign' && (gkEnd.winner === u1Name || gkEnd.winner === u2Name),
      '五子棋认输正确返回胜者用户名并结束对局'
    );

    w1.sendJson({ type: 'leaveRoom' });
    w2.sendJson({ type: 'leaveRoom' });
    w1.close();
    w2.close();
  }

  console.log('\n=== 7. 中国象棋 WS 完整对局回归 ===');
  {
    const w1 = await connectWs('/ws/xiangqi', u1.token);
    const w2 = await connectWs('/ws/xiangqi', u2.token);
    w1.sendJson({ type: 'identify', playerId: 'xq_1', name: u1Name });
    w2.sendJson({ type: 'identify', playerId: 'xq_2', name: u2Name });
    await w1.waitFor((m) => m.type === 'identified', 3000, 'xq w1 identified');
    await w2.waitFor((m) => m.type === 'identified', 3000, 'xq w2 identified');

    w1.sendJson({ type: 'joinRoom', roomId: 2 });
    await w1.waitFor((m) => m.type === 'joinedRoom', 3000, 'xq w1 joinedRoom');
    w2.sendJson({ type: 'joinRoom', roomId: 2 });
    await w2.waitFor((m) => m.type === 'joinedRoom', 3000, 'xq w2 joinedRoom');

    w1.sendJson({ type: 'ready' });
    w2.sendJson({ type: 'ready' });
    const started = await w1.waitFor((m) => m.type === 'gameStarted', 3000, 'xq gameStarted');
    assert(started.type === 'gameStarted', '中国象棋双方准备后触发 gameStarted');

    const b = started.gameState?.board;
    const turnIdx = started.gameState?.currentTurnIndex ?? 0;
    const redWs = turnIdx === 0 ? w1 : w2;
    const blackWs = turnIdx === 0 ? w2 : w1;
    let movedOk = false;
    if (b) {
      const fromRow = b[7]?.[1] === 6 ? 7 : 2;
      redWs.sendJson({ type: 'makeMove', fromRow, fromCol: 1, toRow: fromRow, toCol: 4 });
      const upd = await blackWs.waitFor((m) => m.type === 'moveMade', 3000, 'xq move synced');
      movedOk = upd.fromRow === fromRow && upd.toCol === 4;
    }
    assert(movedOk, '中国象棋红方走棋与同步成功');

    // 非 VIP 普通用户请求中国象棋 AI 提示应被拦截
    blackWs.sendJson({ type: 'requestHint' });
    const xqHintErr = await blackWs.waitFor((m) => m.type === 'hint' || m.type === 'error', 4000, 'xq non-vip hint error');
    assert(xqHintErr.type === 'error' && String(xqHintErr.message || '').includes('VIP'), '非 VIP 用户请求中国象棋 AI 提示被拦截');

    // 黑方认输：验证返回真实胜者用户名且写入象棋战绩
    const xqEndP = redWs.waitFor((m) => m.type === 'gameEnd', 3000, 'xq resign gameEnd');
    blackWs.sendJson({ type: 'resign' });
    const xqEnd = await xqEndP;
    assert(
      xqEnd.reason === 'resign' && (xqEnd.winner === u1Name || xqEnd.winner === u2Name),
      '中国象棋认输正确返回胜者用户名并结束对局'
    );

    // 中国象棋再来一局验证
    const xqRematchP = w1.waitFor((m) => m.type === 'gameStarted', 3000, 'xq rematch gameStarted');
    w1.sendJson({ type: 'rematch' });
    w2.sendJson({ type: 'rematch' });
    const xqRematch = await xqRematchP;
    assert(xqRematch.type === 'gameStarted', '中国象棋双方点击再来一局成功开新局');

    w1.sendJson({ type: 'leaveRoom' });
    w2.sendJson({ type: 'leaveRoom' });
    w1.close();
    w2.close();
  }

  console.log('\n=== 8. 围棋 WS 完整对局回归 ===');
  {
    const w1 = await connectWs('/ws/go', u1.token);
    const w2 = await connectWs('/ws/go', u2.token);
    w1.sendJson({ type: 'identify', playerId: 'go_1', name: u1Name });
    w2.sendJson({ type: 'identify', playerId: 'go_2', name: u2Name });
    await w1.waitFor((m) => m.type === 'identified', 3000, 'go w1 identified');
    await w2.waitFor((m) => m.type === 'identified', 3000, 'go w2 identified');

    w1.sendJson({ type: 'joinRoom', roomId: 3 });
    await w1.waitFor((m) => m.type === 'joinedRoom', 3000, 'go w1 joinedRoom');
    w2.sendJson({ type: 'joinRoom', roomId: 3 });
    await w2.waitFor((m) => m.type === 'joinedRoom', 3000, 'go w2 joinedRoom');

    w1.sendJson({ type: 'ready' });
    w2.sendJson({ type: 'ready' });
    const started = await w1.waitFor((m) => m.type === 'gameStarted', 3000, 'go gameStarted');
    assert(started.type === 'gameStarted', '围棋双方准备后触发 gameStarted');

    const turnIdx = started.gameState?.currentTurnIndex ?? 0;
    const blackWs = turnIdx === 0 ? w1 : w2;
    const whiteWs = turnIdx === 0 ? w2 : w1;
    blackWs.sendJson({ type: 'placeStone', row: 3, col: 3 });
    const moved = await whiteWs.waitFor((m) => m.type === 'stonePlaced' && m.row === 3 && m.col === 3, 3000, 'go move synced');
    assert(moved.gameState?.board?.[3]?.[3] === 1, '围棋落子与状态同步成功');

    // 非 VIP 普通用户请求围棋 AI 提示应被拦截
    whiteWs.sendJson({ type: 'requestAiHint' });
    const goHintErr = await whiteWs.waitFor((m) => m.type === 'aiHint' || m.type === 'error', 4000, 'go non-vip hint error');
    assert(goHintErr.type === 'error' && String(goHintErr.message || '').includes('VIP'), '非 VIP 用户请求围棋 AI 提示被拦截');

    // 白方认输：验证返回真实胜者用户名、重置准备状态并写入围棋战绩
    const goEndP = blackWs.waitFor((m) => m.type === 'gameEnd', 3000, 'go resign gameEnd');
    const goReadyP = blackWs.waitFor((m) => m.type === 'readyUpdate', 3000, 'go resign readyUpdate');
    whiteWs.sendJson({ type: 'resign' });
    const [goEnd, goReady] = await Promise.all([goEndP, goReadyP]);
    assert(
      goEnd.reason === 'resign' && (goEnd.winner === u1Name || goEnd.winner === u2Name) && goReady.type === 'readyUpdate',
      '围棋认输正确返回胜者用户名并广播准备状态重置'
    );

    const recAfterBoard = await request('GET', '/api/records', { headers: u1.headers });
    const gamesRecorded = new Set((recAfterBoard.json?.records || []).map(r => r.game));
    assert(gamesRecorded.has('gomoku') && gamesRecorded.has('xiangqi') && gamesRecorded.has('go'), '五子棋、象棋、围棋三款棋类战绩通过 match_players 索引精准可查');

    // 围棋再来一局验证
    const goRematchP = w1.waitFor((m) => m.type === 'gameStarted', 3000, 'go rematch gameStarted');
    w1.sendJson({ type: 'rematch' });
    w2.sendJson({ type: 'rematch' });
    const goRematch = await goRematchP;
    assert(goRematch.type === 'gameStarted', '围棋双方点击再来一局成功开新局');

    w1.sendJson({ type: 'leaveRoom' });
    w2.sendJson({ type: 'leaveRoom' });
    w1.close();
    w2.close();
  }

  }
  if (ctx.verifyPartition !== 'board') {
  console.log('\n=== 9. 攉龙 WS 四人开局发牌回归 ===');
  {
    const sockets = await Promise.all([
      connectWs('/ws/huolong', u1.token),
      connectWs('/ws/huolong', u2.token),
      connectWs('/ws/huolong', u3.token),
      connectWs('/ws/huolong', reLogin4.json.token)
    ]);
    const names = [u1Name, u2Name, u3Name, u4Name];
    for (let i = 0; i < 4; i++) {
      sockets[i].sendJson({ type: 'identify', playerId: `hl_${i + 1}`, name: names[i] });
      await sockets[i].waitFor((m) => m.type === 'identified', 3000, `hl p${i + 1} identified`);
      sockets[i].sendJson({ type: 'joinRoom', roomId: 4 });
      await sockets[i].waitFor((m) => m.type === 'joinedRoom', 3000, `hl p${i + 1} joinedRoom`);
    }
    for (let i = 0; i < 4; i++) {
      sockets[i].sendJson({ type: 'ready' });
    }
    const hlStart = await sockets[0].waitFor((m) => m.type === 'gameStarted', 4000, 'hl gameStarted');
    assert(hlStart.type === 'gameStarted', '攉龙四人准备后成功开局');

    // 验证断线重连探测在局中有效
    const rcPlaying = await request('POST', '/api/reconnectState', { headers: u1.headers, body: { username: u1Name } });
    assert(rcPlaying.json?.canReconnect === true && rcPlaying.json?.game === 'huolong' && rcPlaying.json?.roomId === 4, '局中 /api/reconnectState 正确识别可重连房间');

    // 9.1 4 人对局单人掉线 -> 其余 3 人实时收到通知 -> 重连完整恢复手牌与座位
    const discAll3 = Promise.all([
      sockets[0].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u2Name, 3000, 'hl p1 sees p2 disc'),
      sockets[2].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u2Name, 3000, 'hl p3 sees p2 disc'),
      sockets[3].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u2Name, 3000, 'hl p4 sees p2 disc')
    ]);
    sockets[1].terminate();
    const discMsgs = await discAll3;
    assert(discMsgs.length === 3, '攉龙 4 人局单人掉线后其余 3 人全部收到 playerDisconnected');

    const reconNoticeP = sockets[0].waitFor((m) => m.type === 'playerReconnected' && m.playerName === u2Name, 3000, 'hl p1 sees p2 recon');
    sockets[1] = await connectWs('/ws/huolong', u2.token);
    sockets[1].sendJson({ type: 'identify', playerId: 'hl_2', name: u2Name, roomId: 4 });
    const hlRecon1 = await sockets[1].waitFor((m) => m.type === 'reconnected', 3000, 'hl p2 reconnected');
    await reconNoticeP;
    assert(
      hlRecon1.roomInfo?.players?.length === 4 && !!hlRecon1.gameState,
      '攉龙单人掉线重连后完整恢复牌局状态与 4 人座位且通知同桌'
    );

    // 9.2 4 人对局双人并发掉线 -> 并发查重连态 -> 分批重连均恢复且不误关房
    const u4AuthHdr = { Authorization: `Bearer ${reLogin4.json.token}` };
    const p3DiscP = sockets[0].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u3Name, 3000, 'hl p3 disc');
    const p4DiscP = sockets[0].waitFor((m) => m.type === 'playerDisconnected' && m.playerName === u4Name, 3000, 'hl p4 disc');
    sockets[2].terminate();
    sockets[3].terminate();
    await Promise.all([p3DiscP, p4DiscP]);

    const [rc3, rc4] = await Promise.all([
      request('POST', '/api/reconnectState', { headers: u3.headers, body: { username: u3Name } }),
      request('POST', '/api/reconnectState', { headers: u4AuthHdr, body: { username: u4Name } })
    ]);
    assert(
      rc3.json?.canReconnect === true && rc3.json?.roomId === 4 &&
      rc4.json?.canReconnect === true && rc4.json?.roomId === 4,
      '双人同时掉线后并发查询 /api/reconnectState 均准确返回原房间'
    );

    sockets[2] = await connectWs('/ws/huolong', u3.token);
    sockets[2].sendJson({ type: 'identify', playerId: 'hl_3', name: u3Name, roomId: 4 });
    const hlRecon3 = await sockets[2].waitFor((m) => m.type === 'reconnected', 3000, 'hl p3 reconnected');

    sockets[3] = await connectWs('/ws/huolong', reLogin4.json.token);
    sockets[3].sendJson({ type: 'identify', playerId: 'hl_4', name: u4Name, roomId: 4 });
    const hlRecon4 = await sockets[3].waitFor((m) => m.type === 'reconnected', 3000, 'hl p4 reconnected');
    assert(
      hlRecon3.roomInfo?.players?.length === 4 && hlRecon4.roomInfo?.players?.length === 4,
      '双人分批重连均恢复牌局且房间保持 4 人不重复占座'
    );

    // 9.3 网络抖动：同一玩家连续 2 次强断重连均稳定恢复
    let flapOk = true;
    for (let flap = 0; flap < 2; flap++) {
      sockets[0].terminate();
      await new Promise(r => setTimeout(r, 120));
      sockets[0] = await connectWs('/ws/huolong', u1.token);
      sockets[0].sendJson({ type: 'identify', playerId: 'hl_1', name: u1Name, roomId: 4 });
      const recFlap = await sockets[0].waitFor((m) => m.type === 'reconnected', 3000, `hl p1 flap ${flap + 1}`);
      if (!recFlap.gameState || recFlap.roomInfo?.players?.length !== 4) flapOk = false;
    }
    assert(flapOk, '同一玩家连续 2 次网络抖动掉线重连均稳定恢复牌局');

    // 9.4 攉龙 2v2 快捷短语广播、3 秒冷却拦截与非法 phraseId 忽略
    {
      const qcAll4 = Promise.all(
        sockets.map((s, idx) =>
          s.waitFor((m) => m.type === 'quickChat' && m.phraseId === '2', 3000, `hl p${idx + 1} quickChat`)
        )
      );
      sockets[0].sendJson({ type: 'quickChat', phraseId: '2' });
      const qcMsgs = await qcAll4;
      assert(
        qcMsgs.length === 4 &&
        qcMsgs.every(m => m.playerName === u1Name && m.phraseId === '2' && m.text === '队友给力！👍' && !!m.position),
        '攉龙 quickChat 合法短语成功广播至全桌 4 人且字段完整'
      );

      // 3 秒冷却期内再次发送应被静默拦截
      sockets[0].sendJson({ type: 'quickChat', phraseId: '3' });
      let coolDownBlocked = false;
      try {
        await sockets[1].waitFor((m) => m.type === 'quickChat' && m.playerName === u1Name && m.phraseId === '3', 400, 'hl quickChat cooldown');
      } catch (_) {
        coolDownBlocked = true;
      }
      assert(coolDownBlocked, '攉龙 quickChat 3 秒冷却期内重复发送被拦截');

      // 无冷却的另一名玩家发送非法 phraseId 应被静默忽略
      sockets[1].sendJson({ type: 'quickChat', phraseId: 'invalid_999' });
      let invalidIgnored = false;
      try {
        await sockets[0].waitFor((m) => m.type === 'quickChat' && m.playerName === u2Name, 400, 'hl quickChat invalid');
      } catch (_) {
        invalidIgnored = true;
      }
      assert(invalidIgnored, '攉龙 quickChat 非法 phraseId 被服务端忽略');
    }

    // 9.5 攉龙推进至出牌阶段（playing），验证智能出牌提示 requestHint / playHint
    {
      let declaredOnce = false;
      const donePromises = sockets.map((s, idx) =>
        s.waitFor((m) => m.type === 'jokerClaimDone', 30000, `hl p${idx + 1} jokerClaimDone`)
      );

      sockets.forEach((s, idx) => {
        s.on('message', (raw) => {
          let m;
          try { m = JSON.parse(raw.toString()); } catch (_) { return; }
          if (m.type === 'canDeclare' && !declaredOnce) {
            declaredOnce = true;
            s.sendJson({ type: 'declareJoker' });
          } else if (m.type === 'startBurying' && Array.isArray(m.hand) && m.hand.length >= 6) {
            s.sendJson({ type: 'buryCards', cardIds: m.hand.slice(0, 6).map(c => c.id) });
          } else if (m.type === 'jokerClaimStart' && idx !== m.bankerIndex) {
            s.sendJson({ type: 'jokerClaimChoice', count: 0 });
          }
        });
      });

      const doneMsgs = await Promise.all(donePromises);
      const noCardsLeak = doneMsgs.every(dm =>
        !Array.isArray(dm.results) || dm.results.every(r => !Object.prototype.hasOwnProperty.call(r, 'cards'))
      );
      assert(noCardsLeak, '攉龙 jokerClaimDone 不泄露其他玩家补牌明牌 (防透视外挂)');
      const turnIdx = doneMsgs[0].currentTurn;
      const otherIdx = (turnIdx + 1) % 4;
      const turnSocket = sockets[turnIdx];
      const otherSocket = sockets[otherIdx];
      const turnName = names[turnIdx];
      const turnHandIds = new Set((doneMsgs[turnIdx].hand || []).map(c => c.id));

      // 非法重复 cardIds 出牌拦截验证（防同牌多出作弊且不取消倒计时）
      const firstCardId = (doneMsgs[turnIdx].hand || [])[0]?.id;
      if (firstCardId) {
        turnSocket.sendJson({ type: 'playCards', cardIds: [firstCardId, firstCardId] });
        const dupPlayErr = await turnSocket.waitFor((m) => m.type === 'error' && String(m.message || '').includes('重复'), 2000, 'hl dup cardIds error');
        assert(dupPlayErr && dupPlayErr.type === 'error', '攉龙出牌包含重复 cardIds 被服务端准确拦截');
      }

      // 非当前回合玩家请求提示应被拒绝/忽略
      otherSocket.sendJson({ type: 'requestHint' });
      let nonTurnIgnored = false;
      try {
        await otherSocket.waitFor((m) => m.type === 'playHint', 400, 'hl non-turn playHint');
      } catch (_) {
        nonTurnIgnored = true;
      }
      assert(nonTurnIgnored, '攉龙非当前回合玩家请求 requestHint 被拒绝/忽略');

      // 当前回合普通用户（非 VIP）请求提示返回 basic 策略与合法手牌（无 VIP analysis）
      turnSocket.sendJson({ type: 'requestHint' });
      const basicHint = await turnSocket.waitFor((m) => m.type === 'playHint', 3000, 'hl basic playHint');
      const basicValid = basicHint.strategy === 'basic' &&
        basicHint.analysis === null &&
        Array.isArray(basicHint.cardIds) &&
        basicHint.cardIds.length > 0 &&
        basicHint.cardIds.every(id => turnHandIds.has(id));
      assert(basicValid, '攉龙当前回合普通用户 requestHint 返回合法 basic 策略 playHint 且不含 VIP analysis');

      // 临时开通 VIP，等待 1 秒冷却后再次请求，验证返回 vip 策略、合法手牌及完整军师分析字段，随后恢复非 VIP
      try {
        execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-vip', turnName, 'on'], {
          cwd: ROOT,
          env: { ...process.env, DB_FILE: tempDb },
          stdio: 'ignore'
        });
        await new Promise(r => setTimeout(r, 1100));
        turnSocket.sendJson({ type: 'requestHint' });
        const vipHint = await turnSocket.waitFor((m) => m.type === 'playHint', 3000, 'hl vip playHint');
        const a = vipHint.analysis;
        const vipValid = vipHint.strategy === 'vip' &&
          Array.isArray(vipHint.cardIds) &&
          vipHint.cardIds.length > 0 &&
          vipHint.cardIds.every(id => turnHandIds.has(id)) &&
          a && typeof a.actionLabel === 'string' &&
          typeof a.situationText === 'string' &&
          typeof a.oppBeatProb === 'number' && a.oppBeatProb >= 0 && a.oppBeatProb <= 100 &&
          typeof a.teamWinProb === 'number' && a.teamWinProb >= 0 && a.teamWinProb <= 100;
        assert(vipValid, '攉龙当前回合 VIP 用户 requestHint 返回合法 vip 策略 playHint 及完整军师分析');
      } finally {
        execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-vip', turnName, 'off'], {
          cwd: ROOT,
          env: { ...process.env, DB_FILE: tempDb },
          stdio: 'ignore'
        });
      }

      // 9.6 攉龙协商散局（被拒+冷却拦截）与本队投降（+10/-10 结算）
      const initiatorS = sockets[turnIdx];
      const rejecterS = sockets[(turnIdx + 1) % 4];
      const voteStartP = rejecterS.waitFor((m) => m.type === 'exitVoteStarted' && m.mode === 'abort', 3000, 'hl abort vote start');
      initiatorS.sendJson({ type: 'requestExitVote', mode: 'abort' });
      const voteStarted = await voteStartP;
      assert(voteStarted.totalRequired === 3, '攉龙协商散局需其余 3 名真人全部同意');

      const voteEndP = initiatorS.waitFor((m) => m.type === 'exitVoteEnded' && m.passed === false, 3000, 'hl abort vote rejected');
      rejecterS.sendJson({ type: 'respondExitVote', agree: false });
      await voteEndP;

      initiatorS.sendJson({ type: 'requestExitVote', mode: 'abort' });
      const voteCdErr = await initiatorS.waitFor((m) => m.type === 'error' && String(m.message || '').includes('冷却'), 2000, 'hl vote cooldown');
      assert(voteCdErr && voteCdErr.type === 'error', '攉龙散局投票被拒后触发 60 秒防骚扰冷却拦截');

      const surrInitiatorIdx = (turnIdx + 1) % 4;
      const surrPartnerIdx = (turnIdx + 3) % 4;
      const surrStartP = sockets[surrPartnerIdx].waitFor((m) => m.type === 'exitVoteStarted' && m.mode === 'surrender', 3000, 'hl surrender start');
      sockets[surrInitiatorIdx].sendJson({ type: 'requestExitVote', mode: 'surrender' });
      const surrStarted = await surrStartP;
      assert(surrStarted.totalRequired === 1, '攉龙本队投降仅需对家 1 人同意');

      const abortedAll4 = Promise.all(
        sockets.map((s, idx) => s.waitFor((m) => m.type === 'gameAborted' && m.reason === 'surrender', 3000, `hl p${idx + 1} surrender aborted`))
      );
      sockets[surrPartnerIdx].sendJson({ type: 'respondExitVote', agree: true });
      const abortedMsgs = await abortedAll4;
      assert(
        abortedMsgs.length === 4 &&
        abortedMsgs[0].scoreChanges &&
        abortedMsgs[0].scoreChanges[names[surrInitiatorIdx]] === -10 &&
        abortedMsgs[0].scoreChanges[names[turnIdx]] === 10,
        '攉龙本队投降对家同意后全桌中止并按胜方 +10 / 负方 -10 结算'
      );
    }

    for (let i = 0; i < 4; i++) {
      sockets[i].sendJson({ type: 'leaveRoom' });
      sockets[i].close();
    }
  }

  }
  Object.assign(shared, { u1, u2, u3, u4, reLogin4, siteUtilsTxtRes });

}

module.exports = { run };
