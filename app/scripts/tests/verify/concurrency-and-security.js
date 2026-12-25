/**
 * verify-all 套件 3：并发竞争、安全审计、好友观战成就与登出清理
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');

async function run(ctx) {
  const {
    ROOT, PORT, fail, assert, request, connectWs, registerAndLogin, tempDb, shared
  } = ctx;
  void fail;
  const { suffix, u1Name, u2Name, u3Name, u4Name, siteUtilsAllTxt } = shared;
  let { u1, u2, u3, u4, reLogin4, siteUtilsTxtRes } = shared;
  console.log('\n=== 10. 多人并发在线与网络竞争场景 ===');
  // 10.1 并发读写 users.json（4 账号同时高频修改偏好）
  {
    const u4Auth = { Authorization: `Bearer ${reLogin4.json.token}` };
    const reqs = [];
    const modes = ['dark', 'light', 'eye', 'yellow'];
    for (let round = 0; round < 5; round++) {
      reqs.push(request('POST', '/api/huolong/theme', { headers: u1.headers, body: { mode: modes[round % 4] } }));
      reqs.push(request('POST', '/api/huolong/theme', { headers: u2.headers, body: { mode: modes[(round + 1) % 4] } }));
      reqs.push(request('POST', '/api/huolong/cardStyle', { headers: u3.headers, body: { mode: round % 2 ? 'dogs' : 'dora2' } }));
      reqs.push(request('POST', '/api/huolong/theme', { headers: u4Auth, body: { mode: 'dark' } }));
    }
    const results = await Promise.all(reqs);
    assert(results.every(r => r.status === 200 && r.json?.ok === true), '20 并发偏好写入全部成功无损坏');
    const lb = await request('GET', '/api/leaderboard', { headers: u1.headers });
    assert(lb.status === 200 && Array.isArray(lb.json?.leaderboard) && lb.json.leaderboard.some(u => u.username === u1Name) && lb.json.leaderboard.some(u => u.username === u4Name), '并发写入后持久化存储完整且排行榜返回正常');
    const recs = await request('GET', '/api/records', { headers: u1.headers });
    assert(recs.status === 200 && Array.isArray(recs.json?.records), 'GET /api/records 战绩查询接口正常');
  }

  // 10.2 3 人同时抢同一五子棋房间（上限 2 人）
  {
    const [a, b, c] = await Promise.all([
      connectWs('/ws/gomoku', u1.token),
      connectWs('/ws/gomoku', u2.token),
      connectWs('/ws/gomoku', u3.token)
    ]);
    a.sendJson({ type: 'identify', playerId: 'race_1', name: u1Name });
    b.sendJson({ type: 'identify', playerId: 'race_2', name: u2Name });
    c.sendJson({ type: 'identify', playerId: 'race_3', name: u3Name });
    await Promise.all([
      a.waitFor(m => m.type === 'identified', 3000),
      b.waitFor(m => m.type === 'identified', 3000),
      c.waitFor(m => m.type === 'identified', 3000)
    ]);
    // 同时发 joinRoom(5)
    a.sendJson({ type: 'joinRoom', roomId: 5 });
    b.sendJson({ type: 'joinRoom', roomId: 5 });
    c.sendJson({ type: 'joinRoom', roomId: 5 });
    const raceRes = await Promise.all([
      a.waitFor(m => m.type === 'joinedRoom' || m.type === 'error', 3000),
      b.waitFor(m => m.type === 'joinedRoom' || m.type === 'error', 3000),
      c.waitFor(m => m.type === 'joinedRoom' || m.type === 'error', 3000)
    ]);
    const joinedCnt = raceRes.filter(r => r.type === 'joinedRoom').length;
    const errCnt = raceRes.filter(r => r.type === 'error').length;
    assert(joinedCnt === 2 && errCnt === 1, `3人并发抢2人房：恰好 2 人成功、1 人被拒 (joined=${joinedCnt}, err=${errCnt})`);

    // 清理
    for (const s of [a, b, c]) { s.sendJson({ type: 'leaveRoom' }); s.close(); }
    await new Promise(r => setTimeout(r, 100));
  }

  // 10.3 多房间跨游戏同时在线并发对局 + 对局中断线重连恢复
  {
    const [gk1, gk2, xq1, xq2] = await Promise.all([
      connectWs('/ws/gomoku', u1.token),
      connectWs('/ws/gomoku', u2.token),
      connectWs('/ws/xiangqi', u3.token),
      connectWs('/ws/xiangqi', reLogin4.json.token)
    ]);
    gk1.sendJson({ type: 'identify', playerId: 'multi_gk1', name: u1Name });
    gk2.sendJson({ type: 'identify', playerId: 'multi_gk2', name: u2Name });
    xq1.sendJson({ type: 'identify', playerId: 'multi_xq1', name: u3Name });
    xq2.sendJson({ type: 'identify', playerId: 'multi_xq2', name: u4Name });
    await Promise.all([
      gk1.waitFor(m => m.type === 'identified', 3000),
      gk2.waitFor(m => m.type === 'identified', 3000),
      xq1.waitFor(m => m.type === 'identified', 3000),
      xq2.waitFor(m => m.type === 'identified', 3000)
    ]);
    gk1.sendJson({ type: 'joinRoom', roomId: 6 });
    gk2.sendJson({ type: 'joinRoom', roomId: 6 });
    xq1.sendJson({ type: 'joinRoom', roomId: 7 });
    xq2.sendJson({ type: 'joinRoom', roomId: 7 });
    await Promise.all([
      gk1.waitFor(m => m.type === 'joinedRoom', 3000),
      gk2.waitFor(m => m.type === 'joinedRoom', 3000),
      xq1.waitFor(m => m.type === 'joinedRoom', 3000),
      xq2.waitFor(m => m.type === 'joinedRoom', 3000)
    ]);
    gk1.sendJson({ type: 'ready' });
    gk2.sendJson({ type: 'ready' });
    xq1.sendJson({ type: 'ready' });
    xq2.sendJson({ type: 'ready' });
    const [gkStart, xqStart] = await Promise.all([
      gk1.waitFor(m => m.type === 'gameStarted', 3000),
      xq1.waitFor(m => m.type === 'gameStarted', 3000)
    ]);
    assert(gkStart.type === 'gameStarted' && xqStart.type === 'gameStarted', '五子棋与象棋多桌同时开局互不干扰');

    // 五子棋落一子后，玩家1模拟网络断线并重连
    const firstGk = (gkStart.gameState?.currentTurnIndex ?? 0) === 0 ? gk1 : gk2;
    const secondGk = firstGk === gk1 ? gk2 : gk1;
    const firstIsGk1 = firstGk === gk1;
    firstGk.sendJson({ type: 'placeStone', row: 6, col: 6 });
    await secondGk.waitFor(m => m.type === 'stonePlaced' && m.row === 6 && m.col === 6, 3000);

    // 断开 gk1 连接
    gk1.terminate();
    const discNotice = await gk2.waitFor(m => m.type === 'playerDisconnected', 3000, 'playerDisconnected');
    assert(discNotice.playerName === u1Name, '玩家断线后同桌对手即时收到 playerDisconnected 通知');

    // gk1 重连并恢复牌局
    const gk1Re = await connectWs('/ws/gomoku', u1.token);
    gk1Re.sendJson({ type: 'identify', playerId: 'multi_gk1_new', name: u1Name });
    const reMsg = await gk1Re.waitFor(m => m.type === 'reconnected', 3000, 'reconnected');
    assert(reMsg.roomInfo?.id === 6 && reMsg.gameState?.board?.[6]?.[6] === 1, '断线玩家重连后完整恢复房间与棋盘状态');

    // 重连后仍可正常继续落子（确保另一个玩家下完后重连玩家能收到）
    const nextMover = firstIsGk1 ? gk2 : gk1Re;
    const nextWaiter = firstIsGk1 ? gk1Re : gk2;
    nextMover.sendJson({ type: 'placeStone', row: 6, col: 7 });
    const afterReMove = await nextWaiter.waitFor(m => m.type === 'stonePlaced' && m.row === 6 && m.col === 7, 3000);
    assert(afterReMove.gameState?.board?.[6]?.[7] === 2, '断线重连后双方可继续正常对局同步');

    // 清理
    for (const s of [gk1Re, gk2, xq1, xq2]) { s.sendJson({ type: 'leaveRoom' }); s.close(); }
    await new Promise(r => setTimeout(r, 100));
  }

  // 10.3.5 攉龙熟人密码房创建/校验/加入/自动销毁 + 快速匹配 + WS 频率限流
  {
    const createRes = await request('POST', '/api/huolong/rooms/create', { headers: u1.headers, body: { password: '888' } });
    assert(createRes.status === 200 && createRes.json?.ok && createRes.json?.roomId >= 100000 && createRes.json?.token, '创建 6 位攉龙熟人密码房成功');
    const privId = createRes.json.roomId;

    // 私人房不暴露在公开大厅 10 间列表中
    const pubLobby = await request('GET', '/api/lobby/huolong/rooms', { headers: u1.headers });
    assert(pubLobby.json?.rooms?.length === 10 && !pubLobby.json.rooms.some(r => r.id === privId), '私人房不泄露到公开大厅列表');

    // 密码错误被拒绝 403，密码正确放行 200
    const badJoin = await request('POST', '/api/huolong/rooms/join', { headers: u2.headers, body: { roomId: privId, password: 'wrong' } });
    assert(badJoin.status === 403, '加入密码房密码错误返回 403');
    const okJoin = await request('POST', '/api/huolong/rooms/join', { headers: u2.headers, body: { roomId: privId, password: '888' } });
    assert(okJoin.status === 200 && okJoin.json?.token, '加入密码房密码正确返回 200 与令牌');

    // WS 进入私人房后离开，确认空私人房自动销毁
    const pWs = await connectWs('/ws/huolong', u1.token);
    pWs.sendJson({ type: 'identify', playerId: 'priv_u1', name: u1Name });
    await pWs.waitFor(m => m.type === 'identified', 3000);
    pWs.sendJson({ type: 'joinRoom', roomId: privId });
    const pJoined = await pWs.waitFor(m => m.type === 'joinedRoom', 3000);
    assert(pJoined.roomId === privId, 'WS 成功进入 6 位私人房');
    pWs.sendJson({ type: 'leaveRoom' });
    await new Promise(r => setTimeout(r, 150));
    const afterCleanup = await request('POST', '/api/huolong/rooms/join', { headers: u2.headers, body: { roomId: privId, password: '888' } });
    assert(afterCleanup.status === 404, '私人房无人后自动回收销毁 (404)');

    // 一键快速匹配
    const qm = await request('POST', '/api/huolong/rooms/quickMatch', { headers: u1.headers });
    assert(qm.status === 200 && qm.json?.roomId >= 1 && qm.json?.roomId <= 10 && qm.json?.token, '攉龙一键快速匹配返回有效公开房与令牌');

    // WS 高频发包触发限流保护
    for (let i = 0; i < 45; i++) pWs.sendJson({ type: 'clientPing' });
    const rlErr = await pWs.waitFor(m => m.type === 'error' && String(m.message || '').includes('频繁'), 3000, 'rate limit error');
    assert(rlErr.type === 'error', 'WS 高频刷包触发单连接限流保护');
    pWs.close();

    // WS 超大帧（> 64KB）防 OOM 断连保护
    const bigWs = await connectWs('/ws/huolong', u1.token);
    const bigClosed = new Promise((resolve) => {
      bigWs.once('close', (code) => resolve(code));
      setTimeout(() => resolve(-1), 3000);
    });
    bigWs.send('x'.repeat(80 * 1024));
    const closeCode = await bigClosed;
    assert(closeCode === 1009, `WS 超大帧 (>64KB) 触发 1009 断连防 OOM (code=${closeCode})`);
  }

  // 10.4 重置会话踢掉在线 WS 连接
  {
    const wsKick = await connectWs('/ws/go', u2.token);
    wsKick.sendJson({ type: 'identify', playerId: 'kick_u2', name: u2Name });
    await wsKick.waitFor(m => m.type === 'identified', 3000);
    const kickP = wsKick.waitFor(m => m.type === 'forcedLogout', 3000, 'forcedLogout');
    const resetRes = await request('POST', '/api/resetSession', { body: { username: u2Name, password: 'pass1234' } });
    const kickMsg = await kickP;
    assert(resetRes.status === 200 && kickMsg.type === 'forcedLogout', '重置会话可准确踢掉在线用户的 WebSocket 会话');
    wsKick.close();
  }

  // 10.5 棋类机器人与 AI 提示 VIP 专属拦截及多棋类人机验证
  {
    const profNonVip = await request('GET', '/api/profile', { headers: u3.headers });
    assert(
      profNonVip.json?.user?.vip === false &&
      profNonVip.json?.user?.aiHelp === undefined &&
      profNonVip.json?.user?.allowedGames === undefined &&
      profNonVip.json?.user?.vipOnlyGames === undefined &&
      profNonVip.json?.user?.botAccess === undefined &&
      profNonVip.json?.user?.cardCounter === undefined,
      '用户资料已移除冗余 aiHelp/allowedGames/vipOnlyGames/botAccess/cardCounter 字段'
    );

    // 普通用户尝试在攉龙中添加机器人被拦截
    {
      const wsHlNonVip = await connectWs('/ws/huolong', u3.token);
      wsHlNonVip.sendJson({ type: 'identify', playerId: 'nv_huolong', name: u3Name });
      await wsHlNonVip.waitFor(m => m.type === 'identified', 3000);
      wsHlNonVip.sendJson({ type: 'joinRoom', roomId: 8, playerName: u3Name });
      await wsHlNonVip.waitFor(m => m.type === 'joinedRoom', 3000);
      wsHlNonVip.sendJson({ type: 'addBot' });
      const hlErr = await wsHlNonVip.waitFor(m => m.type === 'error', 3000, 'huolong non-vip bot error');
      assert(String(hlErr.message || '').includes('VIP'), '非 VIP 用户在 huolong 添加机器人被拦截');
      wsHlNonVip.sendJson({ type: 'leaveRoom' });
      wsHlNonVip.close();
    }

    // 普通用户尝试在五子棋/象棋/围棋三款棋类中添加机器人均被拦截
    const boardSpecs = [
      { game: 'gomoku', roomId: 8, myPos: 'black', botPos: 'white', hintReq: 'requestAiHint', hintRes: 'aiHint' },
      { game: 'xiangqi', roomId: 8, myPos: 'red', botPos: 'black', hintReq: 'requestHint', hintRes: 'hint' },
      { game: 'go', roomId: 8, myPos: 'black', botPos: 'white', hintReq: 'requestAiHint', hintRes: 'aiHint' }
    ];
    for (const sp of boardSpecs) {
      const ws = await connectWs(`/ws/${sp.game}`, u3.token);
      ws.sendJson({ type: 'identify', playerId: `nv_${sp.game}`, name: u3Name });
      await ws.waitFor(m => m.type === 'identified', 3000);
      ws.sendJson({ type: 'joinRoom', roomId: sp.roomId, position: sp.myPos });
      await ws.waitFor(m => m.type === 'joinedRoom', 3000);
      ws.sendJson({ type: 'addBotToSeat', position: sp.botPos });
      const err = await ws.waitFor(m => m.type === 'error', 3000, `${sp.game} non-vip bot error`);
      assert(String(err.message || '').includes('VIP'), `非 VIP 用户在 ${sp.game} 添加机器人被拦截`);
      ws.sendJson({ type: 'leaveRoom' });
      ws.close();
    }

    // 通过 admin-user.js 在线为 u1 开通 VIP，验证即时生效、机器人增删、人机开局与 AI 提示
    execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'admin-user.js'), 'set-vip', u1Name, 'on'], {
      cwd: ROOT,
      env: { ...process.env, DB_FILE: tempDb },
      stdio: 'ignore'
    });
    const profVip = await request('GET', '/api/profile', { headers: u1.headers });
    assert(profVip.json?.user?.vip === true, 'CLI 开通 VIP 后在线服务即时读取生效');

    // VIP 用户在攉龙中可成功添加机器人
    {
      const wsHlVip = await connectWs('/ws/huolong', u1.token);
      wsHlVip.sendJson({ type: 'identify', playerId: 'vip_huolong', name: u1Name });
      await wsHlVip.waitFor(m => m.type === 'identified', 3000);
      wsHlVip.sendJson({ type: 'joinRoom', roomId: 9, playerName: u1Name });
      await wsHlVip.waitFor(m => m.type === 'joinedRoom', 3000);
      wsHlVip.sendJson({ type: 'addBot', count: 1 });
      const hlBotJoined = await wsHlVip.waitFor(m => m.type === 'playerJoined' && String(m.playerName || '').includes('机器人'), 3000, 'huolong vip bot joined');
      assert(String(hlBotJoined.playerName || '').includes('机器人'), 'VIP 用户可在 huolong 成功添加机器人');
      wsHlVip.sendJson({ type: 'leaveRoom' });
      wsHlVip.close();
    }

    for (const sp of boardSpecs) {
      const ws = await connectWs(`/ws/${sp.game}`, u1.token);
      ws.sendJson({ type: 'identify', playerId: `vip_${sp.game}`, name: u1Name });
      await ws.waitFor(m => m.type === 'identified', 3000);
      ws.sendJson({ type: 'joinRoom', roomId: 9, position: sp.myPos });
      await ws.waitFor(m => m.type === 'joinedRoom', 3000);
      ws.sendJson({ type: 'addBotToSeat', position: sp.botPos });
      const botJoined = await ws.waitFor(m => m.type === 'playerJoined' && String(m.playerName || '').includes('机器人'), 3000, `${sp.game} vip bot joined`);
      assert(botJoined.position === sp.botPos, `VIP 用户可在 ${sp.game} 成功添加机器人`);
      ws.sendJson({ type: 'removeBot', position: sp.botPos });
      const botLeft = await ws.waitFor(m => m.type === 'playerLeft' && m.position === sp.botPos, 3000, `${sp.game} vip bot removed`);
      assert(botLeft.position === sp.botPos, `VIP 用户可在 ${sp.game} 成功移除机器人`);

      // 重新添加机器人并准备开局，验证 VIP 在先手回合可正常获取 AI 提示
      ws.sendJson({ type: 'addBotToSeat', position: sp.botPos });
      await ws.waitFor(m => m.type === 'playerJoined' && String(m.playerName || '').includes('机器人'), 3000);
      ws.sendJson({ type: 'ready' });
      await ws.waitFor(m => m.type === 'gameStarted', 3000, `${sp.game} vip bot gameStarted`);
      ws.sendJson({ type: sp.hintReq });
      const hintRes = await ws.waitFor(m => m.type === sp.hintRes, 6000, `${sp.game} vip hint`);
      const validHint = sp.game === 'xiangqi'
        ? !!(hintRes.move && Number.isFinite(hintRes.move.from?.row) && Number.isFinite(hintRes.move.to?.row))
        : (Number.isFinite(hintRes.row) && Number.isFinite(hintRes.col));
      assert(validHint, `VIP 用户可在 ${sp.game} 正常获取对局 AI 提示`);

      ws.sendJson({ type: 'leaveRoom' });
      ws.close();
    }

    const raDynBoard = await request('POST', '/api/roomAccess', {
      headers: u1.headers,
      body: { game: 'gomoku', target: 'room', roomId: 15 }
    });
    assert(raDynBoard.status === 200 && raDynBoard.json?.token, '棋类动态扩容房号 (11~100) 令牌签发正常');

    // 验证 SQLite WAL 热备份脚本在服务运行期间生成一致快照
    const tmpBackupDir = path.join(ROOT, 'data', `verify-bak-${Date.now()}`);
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'app', 'scripts', 'backup-db.js'), tmpBackupDir, '1'], {
        cwd: ROOT,
        env: { ...process.env, DB_FILE: tempDb },
        stdio: 'ignore'
      });
      const bakFiles = fs.readdirSync(tmpBackupDir).filter(f => f.endsWith('.db'));
      assert(bakFiles.length === 1 && fs.statSync(path.join(tmpBackupDir, bakFiles[0])).size > 4096, 'SQLite VACUUM INTO 运行期热备份成功');
    } finally {
      try { fs.rmSync(tmpBackupDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  // 10.6 阶段 38：每日签到并发防双领、段位双榜、全站公告、运营概览与账号封禁矩阵
  {
    const u4Auth = { Authorization: `Bearer ${reLogin4.json.token}` };

    // 1) 每日签到状态与 6 并发防双领
    const ckBefore = await request('GET', '/api/checkin/status', { headers: u3.headers });
    const scoreBefore = Number(ckBefore.json?.score) || 0;
    assert(
      ckBefore.status === 200 &&
      ckBefore.json?.ok === true &&
      ckBefore.json?.checkedInToday === false &&
      Array.isArray(ckBefore.json?.rewards) && ckBefore.json.rewards.length === 7 &&
      typeof ckBefore.json?.rank?.name === 'string' && typeof ckBefore.json?.rank?.tier === 'number',
      'GET /api/checkin/status 返回未签状态、7 天奖励表与段位对象'
    );

    const ckReqs = Array.from({ length: 6 }, () => request('POST', '/api/checkin', { headers: u3.headers }));
    const ckResults = await Promise.all(ckReqs);
    const ckOkList = ckResults.filter(r => r.status === 200 && r.json?.ok === true);
    const ckDupList = ckResults.filter(r => r.status === 409 && r.json?.alreadyCheckedIn === true);
    assert(
      ckOkList.length === 1 &&
      ckDupList.length === 5 &&
      ckOkList[0].json?.bonus === 5 &&
      Number(ckOkList[0].json?.score) === scoreBefore + 5,
      `并发 6 次每日签到恰好 1 次成功 (+5) 且 5 次 409 拦截 (ok=${ckOkList.length}, dup=${ckDupList.length})`
    );

    const ckAfter = await request('GET', '/api/checkin/status', { headers: u3.headers });
    assert(
      ckAfter.status === 200 &&
      ckAfter.json?.checkedInToday === true &&
      Number(ckAfter.json?.streak) >= 1 &&
      Number(ckAfter.json?.score) === scoreBefore + 5,
      '签到后 /api/checkin/status 正确更新为已签、streak>=1 且积分严格 +5'
    );

    // 2) 段位与总榜/周榜双榜排行榜
    const lbAll = await request('GET', '/api/leaderboard?range=all', { headers: u3.headers });
    const lbWeek = await request('GET', '/api/leaderboard?range=week', { headers: u3.headers });
    const allValid = lbAll.status === 200 && lbAll.json?.range === 'all' &&
      Array.isArray(lbAll.json?.leaderboard) && lbAll.json.leaderboard.length > 0 &&
      lbAll.json.leaderboard.every(item => typeof item.rank?.name === 'string' && typeof item.rank?.tier === 'number');
    const weekValid = lbWeek.status === 200 && lbWeek.json?.range === 'week' &&
      Array.isArray(lbWeek.json?.leaderboard) &&
      lbWeek.json.leaderboard.every(item => typeof item.rank?.name === 'string' && typeof item.rank?.tier === 'number');
    assert(allValid && weekValid, 'GET /api/leaderboard?range=all|week 双榜返回 200 且条目含 rank.name/tier');

    // 3) 全站实时公告与运营概览（含权限拦截与状态还原）
    const pubAnn = await request('GET', '/api/announcement');
    const userAnnDeny = await request('POST', '/api/admin/announcement', { headers: u3.headers, body: { enabled: true, text: '越权测试' } });
    const userStatsDeny = await request('GET', '/api/admin/stats', { headers: u3.headers });
    assert(
      pubAnn.status === 200 && pubAnn.json?.ok === true &&
      userAnnDeny.status === 403 && userStatsDeny.status === 403,
      '公开 GET /api/announcement 返回 200，普通用户访问公告修改与运营概览返回 403'
    );

    let annUpdatedOk = false;
    let annRestoredOk = false;
    try {
      const setAnn = await request('POST', '/api/admin/announcement', {
        headers: u4Auth,
        body: { enabled: true, text: '阶段38自动化测试公告' }
      });
      const readAnn = await request('GET', '/api/announcement');
      annUpdatedOk = setAnn.status === 200 &&
        readAnn.status === 200 &&
        readAnn.json?.announcement?.enabled === true &&
        readAnn.json?.announcement?.text === '阶段38自动化测试公告';
    } finally {
      const offAnn = await request('POST', '/api/admin/announcement', {
        headers: u4Auth,
        body: { enabled: false, text: '' }
      });
      const afterOff = await request('GET', '/api/announcement');
      annRestoredOk = offAnn.status === 200 && afterOff.json?.announcement?.enabled === false;
    }
    assert(annUpdatedOk && annRestoredOk, '管理员发布全站公告立即生效并可正常还原关闭');

    const adminStats = await request('GET', '/api/admin/stats', { headers: u4Auth });
    const st = adminStats.json?.stats;
    assert(
      adminStats.status === 200 && adminStats.json?.ok === true &&
      typeof st?.onlineWs === 'number' &&
      typeof st?.totalUsers === 'number' && st.totalUsers >= 4 &&
      typeof st?.todayNewUsers === 'number' &&
      typeof st?.todayMatches === 'number' &&
      st?.games && typeof st.games === 'object',
      '管理员 GET /api/admin/stats 返回 200 且包含完整运营概览指标'
    );

    // 4) 账号封禁权限矩阵与强踢拦截
    const banUserName = `_vt_ban_${suffix}`;
    const banTarget = await registerAndLogin(banUserName, `${banUserName}@example.com`, 'pass1234');
    let banWs = null;
    try {
      // 临时将 u3 与 u1 提升为普通管理员，验证普通管理员禁止封禁任何账号（含普通用户/管理员/超管）
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u3Name, role: 'admin' } });
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u1Name, role: 'admin' } });

      const banPeerAdmin = await request('POST', '/api/admin/user', { headers: u3.headers, body: { username: u1Name, banned: true } });
      const banSuper = await request('POST', '/api/admin/user', { headers: u3.headers, body: { username: u4Name, banned: true } });
      const banUserDenied = await request('POST', '/api/admin/user', { headers: u3.headers, body: { username: banUserName, banned: true } });
      assert(banPeerAdmin.status === 403 && banSuper.status === 403 && banUserDenied.status === 403, '普通管理员尝试封禁普通用户/其他管理员/超级管理员均返回 403');

      // 被封禁普通账号先连上 WS，由超级管理员执行封禁
      banWs = await connectWs('/ws/gomoku', banTarget.token);
      banWs.sendJson({ type: 'identify', playerId: 'ban_ws_1', name: banUserName });
      await banWs.waitFor(m => m.type === 'identified', 3000, 'banTarget identified');

      const kickP = banWs.waitFor(m => m.type === 'forcedLogout', 3000, 'banTarget forcedLogout');
      const banOk = await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: banUserName, banned: true } });
      const kickMsg = await kickP;

      const recAfterBan = await request('GET', '/api/records', { headers: banTarget.headers });
      const loginAfterBan = await request('POST', '/api/login', { body: { username: banUserName, password: 'pass1234' } });
      const lbAfterBan = await request('GET', '/api/leaderboard?range=all', { headers: u4Auth });
      const hiddenInLb = !(lbAfterBan.json?.leaderboard || []).some(u => u.username === banUserName);

      assert(
        banOk.status === 200 && banOk.json?.user?.banned === true &&
        kickMsg.type === 'forcedLogout' &&
        recAfterBan.status === 401 &&
        loginAfterBan.status === 403 &&
        hiddenInLb,
        '封禁普通账号触发在线 WS 强踢、旧 token 401、重登 403 且排行榜隐藏'
      );
    } finally {
      if (banWs) {
        try { banWs.close(); } catch (_) {}
      }
      const unbanRes = await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: banUserName, banned: false } });
      const loginAfterUnban = await request('POST', '/api/login', { body: { username: banUserName, password: 'pass1234' } });
      assert(
        unbanRes.status === 200 && unbanRes.json?.user?.banned === false &&
        loginAfterUnban.status === 200 && loginAfterUnban.json?.ok === true,
        '解封测试账号后恢复正常登录 (200)'
      );
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u3Name, role: 'user' } });
      await request('POST', '/api/admin/user', { headers: u4Auth, body: { username: u1Name, role: 'user' } });
    }
  }

  // 10.7 阶段 39：棋类步时倒计时与双人真人求和全流程（以五子棋验证）
  {
    const prof1Before = await request('GET', '/api/profile', { headers: u1.headers });
    const prof3Before = await request('GET', '/api/profile', { headers: u3.headers });
    const score1Before = Number(prof1Before.json?.user?.score) || 0;
    const score3Before = Number(prof3Before.json?.user?.score) || 0;

    const wA = await connectWs('/ws/gomoku', u1.token);
    const wB = await connectWs('/ws/gomoku', u3.token);
    try {
      wA.sendJson({ type: 'identify', playerId: 'gk_draw_A', name: u1Name });
      wB.sendJson({ type: 'identify', playerId: 'gk_draw_B', name: u3Name });
      await Promise.all([
        wA.waitFor(m => m.type === 'identified', 3000, 'draw A identified'),
        wB.waitFor(m => m.type === 'identified', 3000, 'draw B identified')
      ]);

      wA.sendJson({ type: 'joinRoom', roomId: 10 });
      await wA.waitFor(m => m.type === 'joinedRoom', 3000, 'draw A joinedRoom');
      wB.sendJson({ type: 'joinRoom', roomId: 10 });
      await wB.waitFor(m => m.type === 'joinedRoom', 3000, 'draw B joinedRoom');

      const startedP = wA.waitFor(m => m.type === 'gameStarted', 3000, 'draw gameStarted');
      const timerP = wA.waitFor(m => m.type === 'turnTimer', 3000, 'draw turnTimer');
      wA.sendJson({ type: 'ready' });
      wB.sendJson({ type: 'ready' });
      const [started, timerMsg] = await Promise.all([startedP, timerP]);

      const nowMs = Date.now();
      assert(
        started.type === 'gameStarted' &&
        Number(timerMsg.turnTimeoutSec) > 0 &&
        Number(timerMsg.turnDeadlineAt) > nowMs,
        '五子棋双人真人开局正确下发步时倒计时 turnTimeoutSec 与 turnDeadlineAt'
      );

      // 第 10 手前发起求和应被拦截
      wA.sendJson({ type: 'offerDraw' });
      const earlyErr = await wA.waitFor(m => m.type === 'error', 3000, 'early offerDraw error');
      assert(
        earlyErr.type === 'error' && String(earlyErr.message || '').includes('10 手'),
        '第 10 手前发起 offerDraw 被拦截并提示至少对弈满 10 手'
      );

      // 双方交替下满 10 手不连五的合法棋子（间隔一格永不连五）
      const turnIdx = started.gameState?.currentTurnIndex ?? 0;
      const firstWs = turnIdx === 0 ? wA : wB;
      const secondWs = turnIdx === 0 ? wB : wA;
      const firstMoves = [[0, 0], [0, 2], [0, 4], [0, 6], [0, 8]];
      const secondMoves = [[1, 0], [1, 2], [1, 4], [1, 6], [1, 8]];
      for (let i = 0; i < 5; i++) {
        const [r1, c1] = firstMoves[i];
        firstWs.sendJson({ type: 'placeStone', row: r1, col: c1 });
        await secondWs.waitFor(m => m.type === 'stonePlaced' && m.row === r1 && m.col === c1, 3000, `draw move 1-${i}`);
        const [r2, c2] = secondMoves[i];
        secondWs.sendJson({ type: 'placeStone', row: r2, col: c2 });
        await firstWs.waitFor(m => m.type === 'stonePlaced' && m.row === r2 && m.col === c2, 3000, `draw move 2-${i}`);
      }

      // 满 10 手后 A 发起求和：A 收到 drawOfferSent(remainChances=2)，B 收到 drawOffered
      const sentAP = wA.waitFor(m => m.type === 'drawOfferSent', 3000, 'drawOfferSent A');
      const offeredBP = wB.waitFor(m => m.type === 'drawOffered', 3000, 'drawOffered B');
      wA.sendJson({ type: 'offerDraw' });
      const [sentA, offeredB] = await Promise.all([sentAP, offeredBP]);
      assert(
        sentA.remainChances === 2 && offeredB.fromName === u1Name,
        '满 10 手后 A 发起 offerDraw，A 收到 drawOfferSent(remainChances=2) 且 B 收到 drawOffered'
      );

      // B 拒绝求和：广播 drawDeclined(reason='rejected')，A 立刻再求被 30 秒冷却拦截
      const decAP = wA.waitFor(m => m.type === 'drawDeclined', 3000, 'drawDeclined A');
      const decBP = wB.waitFor(m => m.type === 'drawDeclined', 3000, 'drawDeclined B');
      wB.sendJson({ type: 'respondDraw', accept: false });
      const [decA, decB] = await Promise.all([decAP, decBP]);
      wA.sendJson({ type: 'offerDraw' });
      const coolErr = await wA.waitFor(m => m.type === 'error', 3000, 'offerDraw cooldown error');
      assert(
        decA.reason === 'rejected' && decB.reason === 'rejected' &&
        coolErr.type === 'error' && String(coolErr.message || '').includes('秒'),
        'B 拒绝求和广播 drawDeclined(rejected)，且 A 立刻再次求和触发 30 秒冷却拦截'
      );

      // 改由 B 发起求和，A 同意：双方收到 gameEnd(draw_agreed, winner=null, winnerColor=0) 且双方积分无变动
      const offeredAP = wA.waitFor(m => m.type === 'drawOffered', 3000, 'drawOffered A');
      wB.sendJson({ type: 'offerDraw' });
      await offeredAP;

      const endAP = wA.waitFor(m => m.type === 'gameEnd', 3000, 'draw gameEnd A');
      const endBP = wB.waitFor(m => m.type === 'gameEnd', 3000, 'draw gameEnd B');
      wA.sendJson({ type: 'respondDraw', accept: true });
      const [endA, endB] = await Promise.all([endAP, endBP]);

      const prof1After = await request('GET', '/api/profile', { headers: u1.headers });
      const prof3After = await request('GET', '/api/profile', { headers: u3.headers });
      const score1After = Number(prof1After.json?.user?.score) || 0;
      const score3After = Number(prof3After.json?.user?.score) || 0;

      assert(
        endA.reason === 'draw_agreed' && endA.winner === null && endA.winnerColor === 0 &&
        endB.reason === 'draw_agreed' && endB.winner === null && endB.winnerColor === 0 &&
        score1After === score1Before && score3After === score3Before,
        `B 发起求和且 A 同意后双方收到 gameEnd(draw_agreed, winner=null, winnerColor=0) 且积分无变动 (reason=${endA.reason}/${endB.reason}, s1=${score1Before}->${score1After}, s3=${score3Before}->${score3After})`
      );

      // 10.8 阶段 40：棋类棋谱落库与回放接口权限校验（复用 10.7 刚写入的五子棋对局）
      const matchId = endA.matchId;
      assert(
        Number.isInteger(matchId) && matchId > 0 && endB.matchId === matchId,
        '五子棋和棋 gameEnd 消息携带正整数 matchId'
      );

      const recAfterDraw = await request('GET', '/api/records', { headers: u1.headers });
      const drawRec = (recAfterDraw.json?.records || []).find(r => r.id === matchId);
      assert(
        recAfterDraw.status === 200 && !!drawRec &&
        drawRec.hasReplay === true &&
        Number(drawRec.moveCount) >= 10 &&
        drawRec.moves_json === undefined && drawRec.replay === undefined,
        'GET /api/records 该局记录包含 hasReplay=true 与 moveCount>=10 且不膨胀返回原始棋谱'
      );

      const replaySelf = await request('GET', `/api/records/${matchId}/replay`, { headers: u1.headers });
      assert(
        replaySelf.status === 200 && replaySelf.json?.ok === true &&
        Array.isArray(replaySelf.json?.match?.replay?.moves) &&
        replaySelf.json.match.replay.moves.length >= 10 &&
        replaySelf.json?.match?.replay?.boardSize === 15,
        '参战玩家 GET /api/records/:id/replay 返回 200 且含完整 15 路棋谱 (>=10 手)'
      );

      const u2Relogin = await request('POST', '/api/login', { body: { username: u2Name, password: 'pass1234' } });
      const u2NewAuth = { Authorization: `Bearer ${u2Relogin.json?.token || ''}` };
      const replayOther = await request('GET', `/api/records/${matchId}/replay`, { headers: u2NewAuth });
      assert(replayOther.status === 403, '非参战普通用户访问他人棋谱返回 403 权限拦截');

      const u4ReplayAuth = { Authorization: `Bearer ${reLogin4.json.token}` };
      try {
        await request('POST', '/api/admin/user', { headers: u4ReplayAuth, body: { username: u2Name, role: 'admin' } });
        const replayAdminDenied = await request('GET', `/api/records/${matchId}/replay`, { headers: u2NewAuth });
        assert(replayAdminDenied.status === 403, '非参战普通管理员访问他人棋谱返回 403 权限拦截');
      } finally {
        await request('POST', '/api/admin/user', { headers: u4ReplayAuth, body: { username: u2Name, role: 'user' } });
      }

      const replayAdmin = await request('GET', `/api/records/${matchId}/replay`, { headers: u4ReplayAuth });
      assert(
        replayAdmin.status === 200 && replayAdmin.json?.ok === true &&
        Array.isArray(replayAdmin.json?.match?.replay?.moves),
        '超级管理员访问任意对局 GET /api/records/:id/replay 返回 200'
      );

      if (
        fs.existsSync(path.join(ROOT, 'app', 'public', 'replay.html')) &&
        fs.existsSync(path.join(ROOT, 'app', 'public', 'js', 'replay.js'))
      ) {
        const [repHtml, repJs] = await Promise.all([
          request('GET', '/replay.html'),
          request('GET', '/js/replay.js')
        ]);
        assert(repHtml.status === 200 && repJs.status === 200, '前端棋谱复盘页面 /replay.html 与 /js/replay.js 均返回 200');
      }
    } finally {
      try { wA.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { wB.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { wA.close(); } catch (_) {}
      try { wB.close(); } catch (_) {}
    }
  }

  // 10.6 战绩按游戏筛选与参数边界回归
  {
    const recUnauth = await request('GET', '/api/records');
    assert(recUnauth.status === 401, '未登录访问 GET /api/records 返回 401');

    const [recGomoku, recInvalid, recBigLim] = await Promise.all([
      request('GET', '/api/records?game=gomoku&limit=30', { headers: u1.headers }),
      request('GET', '/api/records?game=invalid_xxx', { headers: u1.headers }),
      request('GET', '/api/records?limit=9999', { headers: u1.headers })
    ]);
    assert(
      recGomoku.status === 200 && recGomoku.json?.ok === true && recGomoku.json?.game === 'gomoku' &&
      Array.isArray(recGomoku.json?.records) && recGomoku.json.records.length >= 1 &&
      recGomoku.json.records.every(r => r.game === 'gomoku'),
      'GET /api/records?game=gomoku 仅返回五子棋战绩'
    );
    assert(
      recInvalid.status === 200 && recInvalid.json?.ok === true && recInvalid.json?.game === 'all' &&
      Array.isArray(recInvalid.json?.records),
      'GET /api/records?game=invalid_xxx 非法筛选参数安全降级返回全量战绩'
    );
    assert(
      recBigLim.status === 200 && Array.isArray(recBigLim.json?.records) && recBigLim.json.records.length <= 100,
      'GET /api/records?limit=9999 安全截断上限不超过 100'
    );
  }

  // 10.7 棋类双人并发抢同一席位防重占验证
  {
    const c1 = await connectWs('/ws/gomoku', u1.token);
    const c2 = await connectWs('/ws/gomoku', u3.token);
    try {
      c1.sendJson({ type: 'identify', playerId: `race_g1_${Date.now()}`, name: u1Name });
      c2.sendJson({ type: 'identify', playerId: `race_g2_${Date.now()}`, name: u3Name });
      await Promise.all([
        c1.waitFor(m => m.type === 'identified'),
        c2.waitFor(m => m.type === 'identified')
      ]);

      await Promise.all([
        (async () => {
          c1.sendJson({ type: 'joinRoom', roomId: 8, position: 'black' });
        })(),
        (async () => {
          c2.sendJson({ type: 'joinRoom', roomId: 8, position: 'black' });
        })()
      ]);

      const [r1, r2] = await Promise.all([
        c1.waitFor(m => m.type === 'joinedRoom' || m.type === 'error'),
        c2.waitFor(m => m.type === 'joinedRoom' || m.type === 'error')
      ]);
      const joinedCount = [r1, r2].filter(m => m.type === 'joinedRoom').length;
      const errCount = [r1, r2].filter(m => m.type === 'error').length;
      assert(joinedCount === 1 && errCount === 1, `五子棋并发抢黑棋同一席位仅 1 人成功占座 (成功=${joinedCount}, 拦截=${errCount})`);
    } finally {
      try { c1.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { c2.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { c1.close(); } catch (_) {}
      try { c2.close(); } catch (_) {}
    }
  }

  // 10.8 移动端 375px 画面与视口响应式规范校验
  {
    const [loginHtmlRes, replayHtmlRes, boardCssTxtRes] = await Promise.all([
      request('GET', '/login.html'),
      request('GET', '/replay.html'),
      request('GET', '/css/board-common.css')
    ]);
    assert(
      loginHtmlRes.status === 200 &&
      loginHtmlRes.raw.includes('<meta name="viewport"') &&
      loginHtmlRes.raw.includes('max-height: 92dvh') &&
      loginHtmlRes.raw.includes('@media (max-width: 480px)'),
      '/login.html 包含 viewport、92dvh 弹窗防截断与 480px 移动端适配规则'
    );
    assert(
      replayHtmlRes.status === 200 &&
      replayHtmlRes.raw.includes('<meta name="viewport"') &&
      replayHtmlRes.raw.includes('max-width: 920px') &&
      replayHtmlRes.raw.includes('overflow-x: hidden'),
      '/replay.html 包含 viewport 与防 375px 水平溢出规则'
    );
    assert(
      boardCssTxtRes.status === 200 &&
      boardCssTxtRes.raw.includes('.room-wrap { padding: 14px 10px; }'),
      '/css/board-common.css 包含 520px 移动端房间紧凑适配规则'
    );
    assert(
      siteUtilsAllTxt.includes('.site-stats-box { max-height:90dvh; }'),
      '/js/site-utils.js 与 /js/site-utils-extra.js 包含移动端弹窗 90dvh 防截断适配'
    );

    for (const g of ['huolong', 'gomoku', 'xiangqi', 'go']) {
      const raGame = await request('POST', '/api/roomAccess', {
        headers: u1.headers,
        body: { game: g, roomId: 1, target: 'game' }
      });
      const gamePage = await request('GET', `/${g}/game.html?roomId=1&t=${encodeURIComponent(raGame.json?.token || '')}`, { headers: u1.headers });
      assert(
        gamePage.status === 200 &&
        gamePage.raw.includes('<meta name="viewport"') &&
        gamePage.raw.includes('user-scalable=yes') &&
        gamePage.raw.includes('@media') &&
        gamePage.raw.includes('100dvh') &&
        (g !== 'huolong' || gamePage.raw.includes('pinch-zoom')),
        `/${g}/game.html 包含 viewport、允许双指缩放与 100dvh 移动端适配规则`
      );
    }
  }

  // 10.9 上线级网络安全与反外挂端到端回归
  {
    // 1) 畸形 JSON 统一返回 400 纯 JSON 且不泄露堆栈
    const badJsonRes = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: PORT,
        path: '/api/login',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': 9 }
      }, (res) => {
        let raw = '';
        res.on('data', c => { raw += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(raw); } catch (_) {}
          resolve({ status: res.statusCode, raw, json });
        });
      });
      req.on('error', reject);
      req.write('{bad_json');
      req.end();
    });
    assert(
      badJsonRes.status === 400 && badJsonRes.json?.ok === false && !badJsonRes.raw.includes('SyntaxError:'),
      `畸形 JSON 请求返回 400 纯 JSON 错误且不泄露堆栈 (status=${badJsonRes.status}, body=${badJsonRes.raw.slice(0, 80)})`
    );

    // 2) 短密码注册拦截
    const shortPwdReg = await request('POST', '/api/register', {
      body: { username: `sp_${Date.now().toString().slice(-6)}`, email: 'sp@test.com', password: '123' }
    });
    assert(shortPwdReg.status === 400, '短密码 (<6 位) 注册被服务端拒绝 (400)');

    // 3) 伪造图片魔数上传拦截
    const fakeImgRes = await request('POST', '/api/huolong/feedback', {
      headers: u1.headers,
      body: {
        message: '安全测试：伪造图片魔数拦截',
        images: [{ dataUrl: 'data:image/png;base64,PGh0bWw+PC9odG1sPg==' }]
      }
    });
    assert(
      fakeImgRes.status === 200 && fakeImgRes.json?.ok === true && fakeImgRes.json?.rejectedImages === 1,
      '反馈接口成功拦截伪造 PNG 魔数头的恶意内容 (rejectedImages=1)'
    );

    // 4) 跨站 Origin WebSocket 劫持 (CSWSH) 403 拦截
    const cswshBlocked = await new Promise((resolve) => {
      const wsBad = new WebSocket(`ws://127.0.0.1:${PORT}/ws/huolong?token=${encodeURIComponent(u1.token)}`, {
        perMessageDeflate: false,
        headers: { Origin: 'https://evil.attacker.example' }
      });
      wsBad.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode === 403);
        try { wsBad.terminate(); } catch (_) {}
      });
      wsBad.once('open', () => {
        resolve(false);
        try { wsBad.close(); } catch (_) {}
      });
      wsBad.once('error', () => resolve(true));
      setTimeout(() => resolve(false), 3000);
    });
    assert(cswshBlocked, '跨站恶意 Origin 发起 WS 升级被 403 拦截 (防 CSWSH)');

    // 5) 管理后台安全审计接口权限隔离与事件入库验证
    const secUnauth = await request('GET', '/api/admin/security', { headers: u1.headers });
    assert(secUnauth.status === 403, '普通用户访问 /api/admin/security 返回 403');
    const secAdminAuth = { Authorization: `Bearer ${reLogin4.json.token}` };
    const secAdmin = await request('GET', '/api/admin/security', { headers: secAdminAuth });
    assert(
      secAdmin.status === 200 && secAdmin.json?.ok === true &&
      secAdmin.json?.security?.totalEvents >= 2 &&
      Array.isArray(secAdmin.json?.security?.recentEvents) &&
      secAdmin.json.security.recentEvents.some(e => e.type === 'invalid_upload_magic'),
      '管理员 GET /api/admin/security 返回 200 且已实时记录安全/反外挂事件'
    );

    // 6) 五子棋 VIP AI 提示 3 秒冷却防刷验证
    const gm1 = await connectWs('/ws/gomoku', u1.token);
    const gm2 = await connectWs('/ws/gomoku', u3.token);
    try {
      gm1.sendJson({ type: 'identify', playerId: `sec_gm1_${Date.now()}`, name: u1Name });
      gm2.sendJson({ type: 'identify', playerId: `sec_gm2_${Date.now()}`, name: u3Name });
      await Promise.all([gm1.waitFor(m => m.type === 'identified'), gm2.waitFor(m => m.type === 'identified')]);
      gm1.sendJson({ type: 'joinRoom', roomId: 9, position: 'black' });
      gm2.sendJson({ type: 'joinRoom', roomId: 9, position: 'white' });
      await Promise.all([gm1.waitFor(m => m.type === 'joinedRoom'), gm2.waitFor(m => m.type === 'joinedRoom')]);
      gm1.sendJson({ type: 'ready' });
      gm2.sendJson({ type: 'ready' });
      await Promise.all([gm1.waitFor(m => m.type === 'gameStarted'), gm2.waitFor(m => m.type === 'gameStarted')]);

      gm1.sendJson({ type: 'requestAiHint' });
      await gm1.waitFor(m => m.type === 'aiHint', 5000);
      gm1.sendJson({ type: 'requestAiHint' });
      const hintSpamErr = await gm1.waitFor(m => m.type === 'error' && String(m.message || '').includes('冷却'), 2000);
      assert(hintSpamErr && hintSpamErr.type === 'error', '棋类连续刷 AI 提示触发 3 秒防刷算力冷却拦截');

      // NF-2：精彩对局列表与五子棋实时观战只读拦截
      const featRes = await request('GET', '/api/spectate/featured', { headers: u4.headers });
      assert(
        featRes.status === 200 && featRes.json?.ok && Array.isArray(featRes.json.matches) &&
        featRes.json.matches.some(m => m.game === 'gomoku' && m.roomId === 9),
        'GET /api/spectate/featured 正确返回正在进行的五子棋房间 9'
      );
      const specWs = await connectWs('/ws/gomoku', u4.token);
      try {
        specWs.sendJson({ type: 'identify', playerId: `spec_gm_${Date.now()}`, name: u4Name });
        await specWs.waitFor(m => m.type === 'identified');
        specWs.sendJson({ type: 'spectateRoom', roomId: 9 });
        const specOk = await specWs.waitFor(m => m.type === 'spectating', 3000);
        assert(
          specOk && specOk.roomId === 9 && specOk.gameState && specOk.gameState.isSpectator === true &&
          Array.isArray(specOk.gameState.board),
          '棋类观战 WS 成功接收公开棋盘快照（isSpectator=true）'
        );
        specWs.sendJson({ type: 'placeStone', row: 7, col: 7 });
        const specErr = await specWs.waitFor(m => m.type === 'error' && String(m.message || '').includes('观战'), 2000);
        assert(specErr && specErr.type === 'error', '棋类观战者尝试落子被服务端拦截');
      } finally {
        try { specWs.sendJson({ type: 'leaveSpectate' }); } catch (_) {}
        try { specWs.close(); } catch (_) {}
      }
    } finally {
      try { gm1.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { gm2.sendJson({ type: 'leaveRoom' }); } catch (_) {}
      try { gm1.close(); } catch (_) {}
      try { gm2.close(); } catch (_) {}
    }
  }

  // NF-1：好友系统与约战接口端到端校验（含越权拦截）
  {
    const noAuthFr = await request('GET', '/api/friends');
    assert(noAuthFr.status === 401, '未登录访问 GET /api/friends 返回 401');

    const nonFriSum = await request('GET', `/api/friends/${encodeURIComponent(u4Name)}/summary`, { headers: u1.headers });
    assert(nonFriSum.status === 403, '非好友查看他人公开战绩摘要返回 403 越权拦截');

    const req1 = await request('POST', '/api/friends/request', { headers: u1.headers, body: { target: u4Name } });
    assert(req1.status === 200 && req1.json?.ok, 'POST /api/friends/request 发送好友请求成功');

    const listU4 = await request('GET', '/api/friends', { headers: u4.headers });
    assert(listU4.status === 200 && listU4.json?.pendingCount >= 1 && listU4.json.incoming.some(r => r.username === u1Name), '对方好友列表正确收到待处理请求红点');

    const accRes = await request('POST', '/api/friends/respond', { headers: u4.headers, body: { from: u1Name, action: 'accept' } });
    assert(accRes.status === 200 && accRes.json?.accepted === true, '对方同意好友请求成功');

    const friSum = await request('GET', `/api/friends/${encodeURIComponent(u4Name)}/summary`, { headers: u1.headers });
    assert(friSum.status === 200 && friSum.json?.summary && !('email' in friSum.json.summary), '好友可查看对方公开战绩摘要且无邮箱泄露');

    const rmRes = await request('POST', '/api/friends/remove', { headers: u1.headers, body: { target: u4Name } });
    assert(rmRes.status === 200 && rmRes.json?.removed === true, 'POST /api/friends/remove 删除好友成功');

    // 前端公共模块断言
    const [suRes, suExtraRes, suSocialRes] = await Promise.all([
      request('GET', '/js/site-utils.js'),
      request('GET', '/js/site-utils-extra.js'),
      request('GET', '/js/site-utils-social.js')
    ]);
    const suAll = `${suRes.raw}\n${suExtraRes.raw}\n${suSocialRes.raw}`;
    assert(
      suRes.status === 200 &&
      suExtraRes.status === 200 &&
      suSocialRes.status === 200 &&
      suAll.includes('openFriendsModal') &&
      suAll.includes('openSpectateFeaturedModal') &&
      suAll.includes('enterSpectateRoom') &&
      suAll.includes('openAvatarPickerModal') &&
      suAll.includes('openAchievementsModal'),
      '/js/site-utils.js 与 /js/site-utils-extra.js、/js/site-utils-social.js 包含好友系统、观战、头像选择与成就徽章公共入口'
    );

    // UX-3 头像接口校验（未登录 401、非法预设 400、合法保存生效）
    const avNoAuth = await request('POST', '/api/user/avatar', { body: { avatar: 'dragon' } });
    assert(avNoAuth.status === 401, '未登录修改头像返回 401');
    const avBad = await request('POST', '/api/user/avatar', { headers: u1.headers, body: { avatar: 'evil_xss' } });
    assert(avBad.status === 400, '非法头像预设被服务端白名单拦截 (400)');
    const avOk = await request('POST', '/api/user/avatar', { headers: u1.headers, body: { avatar: 'dragon' } });
    assert(avOk.status === 200 && avOk.json?.avatar === 'dragon', 'POST /api/user/avatar 合法保存成功');
    const profAv = await request('GET', '/api/profile', { headers: u1.headers });
    assert(profAv.status === 200 && profAv.json?.user?.avatar === 'dragon', 'GET /api/profile 返回已持久化头像');

    // NF-3 成就接口校验（同意好友后自动解锁「以牌会友」成就）
    const achNoAuth = await request('GET', '/api/achievements');
    assert(achNoAuth.status === 401, '未登录访问 GET /api/achievements 返回 401');
    const achOk = await request('GET', '/api/achievements', { headers: u1.headers });
    assert(
      achOk.status === 200 && achOk.json?.ok && achOk.json.total === 18 &&
      achOk.json.items.some(a => a.key === 'social_friend_1' && a.unlocked === true),
      'GET /api/achievements 返回 18 枚成就且已自动解锁 social_friend_1'
    );

    // 约战全流程回归（双账号好友互发约战 + 接受/拒绝）
    // 先重新加为好友
    const reFriendReq = await request('POST', '/api/friends/request', { headers: u1.headers, body: { target: u4Name } });
    assert(reFriendReq.status === 200 && reFriendReq.json?.ok, '约战回归：重新发送好友请求');
    const reFriendAcc = await request('POST', '/api/friends/respond', { headers: u4.headers, body: { from: u1Name, action: 'accept' } });
    assert(reFriendAcc.status === 200 && reFriendAcc.json?.accepted === true, '约战回归：重新同意好友请求');

    // 失效 Bearer + 有效 Cookie 回退测试（需目标好友 u4 在线）
    const wsU4Online = await connectWs('/ws/gomoku', u4.token);
    try {
      wsU4Online.sendJson({ type: 'identify', playerId: 'inv_u4_online', name: u4Name });
      await wsU4Online.waitFor(m => m.type === 'identified', 3000, 'u4 online identified');

      const cookieHeader = { Cookie: `site_token=${u4.token}`, Authorization: 'Bearer invalid_expired_token' };
      const battleInvite = await request('POST', '/api/friends/invite', {
        headers: u1.headers,
        body: { target: u4Name, game: 'gomoku' }
      });
      assert(
        battleInvite.status === 200 && battleInvite.json?.ok === true && !!battleInvite.json?.inviteId,
        'POST /api/friends/invite 发送好友约战成功'
      );
      // 携带失效 Bearer + 有效 Cookie，应回退到 Cookie 认证成功
      const fallbackRes = await request('POST', '/api/friends/invite/respond', {
        headers: cookieHeader,
        body: { inviteId: battleInvite.json.inviteId, accept: true }
      });
      assert(
        fallbackRes.status === 200 && fallbackRes.json?.ok === true && fallbackRes.json?.accepted === true,
        '携带失效 Bearer + 有效 Cookie 回退成功接受约战'
      );

      // 正常约战拒绝流程
      const battleInvite2 = await request('POST', '/api/friends/invite', {
        headers: u1.headers,
        body: { target: u4Name, game: 'gomoku' }
      });
      assert(
        battleInvite2.status === 200 && battleInvite2.json?.ok === true && !!battleInvite2.json?.inviteId,
        'POST /api/friends/invite 发送第二次好友约战成功'
      );
      const rejectRes = await request('POST', '/api/friends/invite/respond', {
        headers: u4.headers,
        body: { inviteId: battleInvite2.json.inviteId, accept: false }
      });
      assert(
        rejectRes.status === 200 && rejectRes.json?.ok === true && rejectRes.json?.accepted === false,
        '正常约战拒绝流程通过'
      );
    } finally {
      wsU4Online.close();
    }
  }

  console.log('\n=== 11. 登出与会话清理 ===');
  const outRes = await request('POST', '/api/logout', { headers: u1.headers });
  assert(outRes.status === 200 && outRes.json?.ok === true, 'POST /api/logout 成功');
  const afterOut = await request('GET', '/api/session', { headers: u1.headers });
  assert(afterOut.status === 401, '登出后旧 token 失效返回 401');
  Object.assign(shared, { u1, u2, u3, u4, reLogin4, siteUtilsTxtRes });

}

module.exports = { run };
