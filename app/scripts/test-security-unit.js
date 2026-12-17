/**
 * 网络安全与反外挂核心模块（app/shared/security.js）单元测试
 * 用法：node app/scripts/test-security-unit.js
 */
const assert = require('assert');
const {
  verifyImageMagicBytes,
  isAllowedWsOrigin,
  createIpConnLimiter,
  createSlidingWindowLimiter,
  createAntiCheatGuard
} = require('../shared/security');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('\n=== 网络安全与反外挂单元测试 ===');

test('verifyImageMagicBytes：合法 PNG / JPG / WEBP 放行', () => {
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]);
  const jpg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]);

  assert.strictEqual(verifyImageMagicBytes(png, 'png'), true);
  assert.strictEqual(verifyImageMagicBytes(jpg, 'jpg'), true);
  assert.strictEqual(verifyImageMagicBytes(jpg, 'jpeg'), true);
  assert.strictEqual(verifyImageMagicBytes(webp, 'webp'), true);
});

test('verifyImageMagicBytes：拦截伪造图片魔数的 HTML/脚本内容', () => {
  const fake = Buffer.from('<html><script>alert(1)</script></html>');
  assert.strictEqual(verifyImageMagicBytes(fake, 'png'), false);
  assert.strictEqual(verifyImageMagicBytes(fake, 'jpg'), false);
  assert.strictEqual(verifyImageMagicBytes(fake, 'webp'), false);
  assert.strictEqual(verifyImageMagicBytes(Buffer.from('tiny'), 'png'), false);
});

test('isAllowedWsOrigin：无 Origin、同源放行与跨站 CSWSH 拦截', () => {
  assert.strictEqual(isAllowedWsOrigin({ headers: { host: 'localhost:3000' } }), true);
  assert.strictEqual(
    isAllowedWsOrigin({ headers: { host: 'example.com:3000', origin: 'https://example.com:3000' } }),
    true
  );
  assert.strictEqual(
    isAllowedWsOrigin({ headers: { host: 'example.com', origin: 'https://evil.attacker.com' } }),
    false
  );
  assert.strictEqual(
    isAllowedWsOrigin({ headers: { host: 'example.com', origin: 'not-a-valid-url' } }),
    false
  );
});

test('isAllowedWsOrigin：支持 ALLOWED_ORIGINS 白名单放行反代域名', () => {
  const prev = process.env.ALLOWED_ORIGINS;
  process.env.ALLOWED_ORIGINS = 'https://play.huolong.cn, https://cdn.huolong.cn';
  try {
    assert.strictEqual(
      isAllowedWsOrigin({ headers: { host: '127.0.0.1:3000', origin: 'https://play.huolong.cn' } }),
      true
    );
    assert.strictEqual(
      isAllowedWsOrigin({ headers: { host: '127.0.0.1:3000', origin: 'https://evil.com' } }),
      false
    );
  } finally {
    if (prev === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = prev;
  }
});

test('createIpConnLimiter：单 IP 并发连接限制与释放回收', () => {
  const lim = createIpConnLimiter(2);
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, true);
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, true);
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, false);
  assert.strictEqual(lim.tryAcquire('5.6.7.8').ok, true);

  lim.release('1.2.3.4');
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, true);
  assert.strictEqual(lim.getStats().totalConnections, 3);
});

test('createSlidingWindowLimiter：滑动窗口频控准确拦截', () => {
  const limiter = createSlidingWindowLimiter({ windowMs: 10000, maxHits: 3 });
  assert.strictEqual(limiter.check('userA').ok, true);
  assert.strictEqual(limiter.check('userA').ok, true);
  assert.strictEqual(limiter.check('userA').ok, true);
  const blocked = limiter.check('userA');
  assert.strictEqual(blocked.ok, false);
  assert.ok(blocked.retryAfterMs > 0);
  assert.strictEqual(limiter.check('userB').ok, true);
});

test('createAntiCheatGuard：风险分累计、高危名单排序与达阈值自动强踢', () => {
  const kicked = [];
  const guard = createAntiCheatGuard({
    kickThreshold: 80,
    autoKick: true,
    onAutoKick(username, reason) {
      kicked.push({ username, reason });
    }
  });

  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'huolong_dup_cards', detail: '第1次' });
  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'huolong_dup_cards', detail: '第2次' });
  assert.strictEqual(kicked.length, 0); // 30+30=60 < 80

  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'huolong_card_not_in_hand', detail: '第3次' });
  assert.strictEqual(kicked.length, 1); // 60+25=85 >= 80 触发自动强踢
  assert.strictEqual(kicked[0].username, 'cheater1');

  // 同一用户 60s 内不重复计数强踢
  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'ws_oversize_frame', detail: '第4次' });
  assert.strictEqual(kicked.length, 1);

  const snap = guard.getSecuritySnapshot();
  assert.strictEqual(snap.kickedCount, 1);
  assert.strictEqual(snap.totalEvents, 4);
  assert.strictEqual(snap.highRiskUsers[0].username, 'cheater1');
  assert.strictEqual(snap.highRiskUsers[0].score, 125);
  assert.strictEqual(snap.recentEvents.length, 4);
});

console.log(`\n网络安全与反外挂单元测试完成: 通过 ${passed} 项\n`);
