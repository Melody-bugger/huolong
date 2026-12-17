/**
 * 攉龙高潮视觉反馈特效模块（window.HuolongFX）
 * - 非阻塞固定层 #hlFxLayer（pointer-events: none; z-index: 9000）
 * - 纯 CSS transform / opacity GPU 动画，尊重 prefers-reduced-motion
 * - 连续触发自动替换旧横幅不堆叠，彩屑粒子 animationend 自动清理零泄漏
 */
(function (global) {
  'use strict';

  var activeBanner = null;
  var activeBannerTimer = null;
  var activeFloat = null;
  var activeFloatTimer = null;

  function esc(str) {
    if (typeof global.escapeHtml === 'function') {
      return global.escapeHtml(str);
    }
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isReducedMotion() {
    try {
      return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      return false;
    }
  }

  function playSfx(method) {
    try {
      if (global.SoundFX && typeof global.SoundFX[method] === 'function') {
        global.SoundFX[method]();
      }
    } catch (_) {}
  }

  function ensureLayer() {
    var doc = global.document;
    if (!doc || !doc.body) return null;
    var layer = doc.getElementById('hlFxLayer');
    if (!layer) {
      layer = doc.createElement('div');
      layer.id = 'hlFxLayer';
      layer.className = 'hl-fx-layer';
      layer.setAttribute('aria-hidden', 'true');
      doc.body.appendChild(layer);
    }
    return layer;
  }

  function clearBanner() {
    if (activeBannerTimer) {
      clearTimeout(activeBannerTimer);
      activeBannerTimer = null;
    }
    if (activeBanner && activeBanner.parentNode) {
      activeBanner.parentNode.removeChild(activeBanner);
    }
    activeBanner = null;
  }

  function showBanner(opts) {
    var layer = ensureLayer();
    if (!layer) return;
    clearBanner();

    var variant = (opts && opts.variant) || 'gold';
    var title = esc((opts && opts.title) || '');
    var subtitle = esc((opts && opts.subtitle) || '');
    var duration = Number(opts && opts.duration) || 1500;

    var el = global.document.createElement('div');
    el.className = 'hl-fx-banner hl-fx-' + variant;
    el.innerHTML =
      '<div class="hl-fx-title">' + title + '</div>' +
      (subtitle ? '<div class="hl-fx-sub">' + subtitle + '</div>' : '');

    layer.appendChild(el);
    activeBanner = el;

    activeBannerTimer = setTimeout(function () {
      if (activeBanner !== el) return;
      el.classList.add('leaving');
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
        if (activeBanner === el) activeBanner = null;
      }, 240);
    }, Math.max(400, duration));
  }

  function showFloatTip(text, variant, duration) {
    var layer = ensureLayer();
    if (!layer) return;
    if (activeFloatTimer) {
      clearTimeout(activeFloatTimer);
      activeFloatTimer = null;
    }
    if (activeFloat && activeFloat.parentNode) {
      activeFloat.parentNode.removeChild(activeFloat);
    }
    activeFloat = null;

    var el = global.document.createElement('div');
    el.className = 'hl-fx-float hl-fx-float-' + (variant || 'score');
    el.innerHTML = esc(text || '');
    layer.appendChild(el);
    activeFloat = el;

    activeFloatTimer = setTimeout(function () {
      if (activeFloat !== el) return;
      el.classList.add('leaving');
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
        if (activeFloat === el) activeFloat = null;
      }, 220);
    }, Math.max(500, duration || 1300));
  }

  function spawnConfetti(count) {
    if (isReducedMotion()) return;
    var layer = ensureLayer();
    if (!layer) return;

    var total = Math.min(20, Math.max(8, Number(count) || 16));
    var colors = ['#ffd54f', '#ff7043', '#66bb6a', '#42a5f5', '#ab47bc', '#fff176'];

    for (var i = 0; i < total; i++) {
      var piece = global.document.createElement('span');
      piece.className = 'hl-fx-confetti';
      var leftPct = 8 + Math.random() * 84;
      var driftX = Math.round((Math.random() - 0.5) * 140);
      var rot = Math.round(180 + Math.random() * 540);
      var delayMs = Math.round(Math.random() * 260);
      var durMs = Math.round(1250 + Math.random() * 650);
      var color = colors[i % colors.length];

      piece.style.left = leftPct.toFixed(1) + '%';
      piece.style.backgroundColor = color;
      piece.style.setProperty('--fx-drift', driftX + 'px');
      piece.style.setProperty('--fx-rot', rot + 'deg');
      piece.style.animationDuration = durMs + 'ms';
      piece.style.animationDelay = delayMs + 'ms';

      (function attachCleanup(node, maxWait) {
        var cleaned = false;
        var cleanup = function () {
          if (cleaned) return;
          cleaned = true;
          if (node.parentNode) node.parentNode.removeChild(node);
        };
        node.addEventListener('animationend', cleanup, { once: true });
        setTimeout(cleanup, maxWait);
      })(piece, durMs + delayMs + 250);

      layer.appendChild(piece);
    }
  }

  // 1. 亮主 / 反亮定主（鎏金横幅，1.5s）
  function showDeclare(opts) {
    var o = opts || {};
    var isCounter = !!o.isCounter;
    var pName = o.playerName || '玩家';
    var suitName = o.suitName || '';
    var jokerCount = Number(o.jokerCount) || 1;
    var title = isCounter
      ? '⚡ ' + pName + ' 反亮定主！'
      : '✨ ' + pName + ' 亮牌定主！';
    var subParts = [];
    if (jokerCount >= 2) subParts.push(jokerCount + ' 张大王');
    if (suitName) subParts.push('主花色：' + suitName);
    showBanner({
      variant: isCounter ? 'counter-gold' : 'gold',
      title: title,
      subtitle: subParts.join(' · '),
      duration: 1500
    });
  }

  // 2. 大王扣底换牌（紫金横幅，1.4s）
  function showJokerClaim(opts) {
    var o = opts || {};
    showBanner({
      variant: 'purple-gold',
      title: '🃏 大王扣底换牌！',
      subtitle: o.summary || '底牌已更新，准备开打',
      duration: 1400
    });
  }

  // 3. 单墩高分揽分（roundScore >= 25，轻飘字 + 金币音效，1.3s）
  function showScoreBurst(opts) {
    var o = opts || {};
    var score = Number(o.roundScore) || 0;
    if (score < 25) return;
    var who = o.winnerName ? (o.winnerName + ' ') : '';
    showFloatTip('🔥 ' + who + '揽分 +' + score + '！', 'score', 1300);
    playSfx('playScoreBurst');
  }

  // 4. 闲家抠底成功（震撼横幅 + 低沉和弦，1.2s）
  function showKouDi(opts) {
    var o = opts || {};
    var parts = [];
    if (o.bottomScore > 0) parts.push('底牌分 +' + o.bottomScore);
    if (o.bottomBigJokers > 0) parts.push('底牌含 ' + o.bottomBigJokers + ' 张大王');
    if (o.levelUp > 0) parts.push('升 ' + o.levelUp + ' 级');
    showBanner({
      variant: 'koudi',
      title: '💥 闲家抠底成功！',
      subtitle: parts.join(' · ') || '底牌翻倍计分',
      duration: 1200
    });
    playSfx('playKouDi');
  }

  // 5. 打通或连升 >=3 级（流光横幅 + 16 枚纯 CSS 彩屑 + 凯旋和弦）
  function showBlowout(opts) {
    var o = opts || {};
    showBanner({
      variant: 'blowout',
      title: o.title || '🏆 势如破竹！',
      subtitle: o.subtitle || '',
      duration: 1800
    });
    spawnConfetti(16);
    playSfx('playBlowout');
  }

  global.HuolongFX = {
    showBanner: showBanner,
    showFloatTip: showFloatTip,
    spawnConfetti: spawnConfetti,
    showDeclare: showDeclare,
    showJokerClaim: showJokerClaim,
    showScoreBurst: showScoreBurst,
    showKouDi: showKouDi,
    showBlowout: showBlowout,
    clearBanner: clearBanner
  };
})(window);
