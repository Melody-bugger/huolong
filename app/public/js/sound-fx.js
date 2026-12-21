/**
 * 全站零依赖 Web Audio API 合成音效模块
 * - 零外部音频文件、零 CDN 流量消耗
 * - 不支持 AudioContext 的环境自动静默降级
 * - 开关持久化到 localStorage（huolong_sound_enabled，默认开启 '1'）
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'huolong_sound_enabled';
  var audioCtx = null;
  var noiseBuffer = null;
  var unlocked = false;
  var boundButtons = [];

  function readEnabled() {
    try {
      var val = global.localStorage && global.localStorage.getItem(STORAGE_KEY);
      if (val === '0') return false;
      return true;
    } catch (_) {
      return true;
    }
  }

  var enabled = readEnabled();

  function saveEnabled(flag) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(STORAGE_KEY, flag ? '1' : '0');
      }
    } catch (_) {}
  }

  function getAudioContext() {
    if (audioCtx) return audioCtx;
    try {
      var Ctx = global.AudioContext || global.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
      return audioCtx;
    } catch (_) {
      return null;
    }
  }

  function unlock() {
    var ctx = getAudioContext();
    if (!ctx) return false;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(function () {});
      }
      unlocked = true;
      return true;
    } catch (_) {
      return false;
    }
  }

  function onFirstGesture() {
    unlock();
    try {
      global.removeEventListener('pointerdown', onFirstGesture, true);
      global.removeEventListener('keydown', onFirstGesture, true);
    } catch (_) {}
  }

  try {
    global.addEventListener('pointerdown', onFirstGesture, { passive: true, capture: true });
    global.addEventListener('keydown', onFirstGesture, { passive: true, capture: true });
  } catch (_) {}

  function ensureReadyCtx() {
    if (!enabled) return null;
    var ctx = getAudioContext();
    if (!ctx) return null;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        ctx.resume().catch(function () {});
      }
    } catch (_) {}
    return ctx;
  }

  function getNoiseBuffer(ctx) {
    if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
      return noiseBuffer;
    }
    var len = Math.floor(ctx.sampleRate * 0.12);
    var buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = buffer.getChannelData(0);
    for (var i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    noiseBuffer = buffer;
    return buffer;
  }

  /**
   * 播放单个柔和音符（带极短起音与指数衰减，避免爆音）
   */
  function playTone(ctx, opts) {
    var now = ctx.currentTime + (opts.delay || 0);
    var dur = opts.duration || 0.14;
    var peak = opts.gain || 0.12;
    var osc = ctx.createOscillator();
    var gainNode = ctx.createGain();

    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(opts.freq, now);
    if (opts.freqEnd && opts.freqEnd !== opts.freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), now + dur);
    }

    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(peak, now + Math.min(0.012, dur * 0.25));
    gainNode.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(gainNode);
    gainNode.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /**
   * 播放带通滤波短噪声（模拟扑克纸面/木质轻敲质感）
   */
  function playNoiseBurst(ctx, opts) {
    var now = ctx.currentTime + (opts.delay || 0);
    var dur = opts.duration || 0.05;
    var src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);

    var filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(opts.freq || 1800, now);
    filter.Q.setValueAtTime(opts.q || 1.4, now);

    var gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(opts.gain || 0.1, now + 0.006);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(ctx.destination);
    src.start(now);
    src.stop(now + dur + 0.015);
  }

  function safePlay(fn) {
    var ctx = ensureReadyCtx();
    if (!ctx) return;
    try {
      fn(ctx);
    } catch (_) {}
  }

  // 出牌：清脆柔和的扑克刷牌声 + 轻微桌面触碰
  function playCard() {
    safePlay(function (ctx) {
      playNoiseBurst(ctx, { freq: 2200, q: 1.2, duration: 0.055, gain: 0.11 });
      playTone(ctx, { type: 'triangle', freq: 260, freqEnd: 130, duration: 0.055, gain: 0.08 });
    });
  }

  // 轮到自己：温和悦耳的双音提示（C5 -> E5）
  function playTurn() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'sine', freq: 523.25, duration: 0.13, gain: 0.11, delay: 0 });
      playTone(ctx, { type: 'sine', freq: 659.25, duration: 0.18, gain: 0.11, delay: 0.09 });
    });
  }

  // 亮主 / 扣王：清亮温暖的三和弦上行（C5 -> E5 -> G5）
  function playDeclare() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'triangle', freq: 523.25, duration: 0.15, gain: 0.11, delay: 0 });
      playTone(ctx, { type: 'triangle', freq: 659.25, duration: 0.16, gain: 0.11, delay: 0.08 });
      playTone(ctx, { type: 'triangle', freq: 783.99, duration: 0.24, gain: 0.12, delay: 0.16 });
    });
  }

  // 读秒最后 10 秒：极短促轻柔滴答（阶段 83：freq 880 / duration 0.035 / gain 0.045，遵循静音开关）
  function playTick() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'sine', freq: 880, duration: 0.035, gain: 0.045 });
    });
  }

  // 胜利：欢快温和的 C 大调上行琶音（C5 -> E5 -> G5 -> C6）
  function playWin() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'triangle', freq: 523.25, duration: 0.16, gain: 0.11, delay: 0 });
      playTone(ctx, { type: 'triangle', freq: 659.25, duration: 0.16, gain: 0.11, delay: 0.1 });
      playTone(ctx, { type: 'triangle', freq: 783.99, duration: 0.18, gain: 0.12, delay: 0.2 });
      playTone(ctx, { type: 'sine', freq: 1046.5, duration: 0.36, gain: 0.13, delay: 0.3 });
    });
  }

  // 失败：平和轻缓的下行双音（E4 -> C4）
  function playLose() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'sine', freq: 392.0, duration: 0.2, gain: 0.1, delay: 0 });
      playTone(ctx, { type: 'sine', freq: 329.63, duration: 0.22, gain: 0.1, delay: 0.16 });
      playTone(ctx, { type: 'sine', freq: 261.63, duration: 0.34, gain: 0.1, delay: 0.34 });
    });
  }

  // 快捷语聊天气泡：轻快气泡啵音
  function playChat() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'sine', freq: 580, freqEnd: 920, duration: 0.085, gain: 0.095 });
    });
  }

  // 棋类落子：温润木质落子声
  function playMove() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'triangle', freq: 310, freqEnd: 115, duration: 0.055, gain: 0.13 });
      playNoiseBurst(ctx, { freq: 1600, q: 2.0, duration: 0.025, gain: 0.08 });
    });
  }

  // 选牌：极轻哒声
  function playCardSelect() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'sine', freq: 620, freqEnd: 840, duration: 0.032, gain: 0.055 });
    });
  }

  // 单墩高分（>=25分）：清脆金币上升音
  function playScoreBurst() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'sine', freq: 659.25, duration: 0.09, gain: 0.1, delay: 0 });
      playTone(ctx, { type: 'sine', freq: 880.0, duration: 0.1, gain: 0.11, delay: 0.065 });
      playTone(ctx, { type: 'triangle', freq: 1108.73, duration: 0.12, gain: 0.11, delay: 0.13 });
      playTone(ctx, { type: 'sine', freq: 1318.51, duration: 0.22, gain: 0.12, delay: 0.195 });
    });
  }

  // 闲家抠底成功：低沉震撼和弦
  function playKouDi() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'triangle', freq: 130.81, freqEnd: 65.41, duration: 0.28, gain: 0.16, delay: 0 });
      playNoiseBurst(ctx, { freq: 420, q: 0.9, duration: 0.09, gain: 0.11, delay: 0 });
      playTone(ctx, { type: 'triangle', freq: 146.83, duration: 0.42, gain: 0.11, delay: 0.06 });
      playTone(ctx, { type: 'triangle', freq: 220.0, duration: 0.42, gain: 0.1, delay: 0.09 });
      playTone(ctx, { type: 'sine', freq: 293.66, duration: 0.46, gain: 0.1, delay: 0.12 });
    });
  }

  // 打通 / 连升 >=3 级：凯旋风扇和弦
  function playBlowout() {
    safePlay(function (ctx) {
      playTone(ctx, { type: 'triangle', freq: 523.25, duration: 0.14, gain: 0.11, delay: 0 });
      playTone(ctx, { type: 'triangle', freq: 659.25, duration: 0.14, gain: 0.11, delay: 0.08 });
      playTone(ctx, { type: 'triangle', freq: 783.99, duration: 0.16, gain: 0.12, delay: 0.16 });
      playTone(ctx, { type: 'triangle', freq: 1046.5, duration: 0.48, gain: 0.13, delay: 0.25 });
      playTone(ctx, { type: 'sine', freq: 659.25, duration: 0.46, gain: 0.09, delay: 0.25 });
      playTone(ctx, { type: 'sine', freq: 783.99, duration: 0.46, gain: 0.09, delay: 0.25 });
    });
  }

  function updateButtonEl(btn, opts) {
    if (!btn) return;
    var onLabel = (opts && opts.onLabel) || '🔊 音效';
    var offLabel = (opts && opts.offLabel) || '🔇 静音';
    btn.textContent = enabled ? onLabel : offLabel;
    btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    btn.title = enabled ? '点击关闭音效' : '点击开启音效';
    if (btn.classList) {
      btn.classList.toggle('sound-muted', !enabled);
    }
  }

  function refreshBoundButtons() {
    for (var i = boundButtons.length - 1; i >= 0; i--) {
      var item = boundButtons[i];
      if (!item || !item.el) {
        boundButtons.splice(i, 1);
        continue;
      }
      updateButtonEl(item.el, item.opts);
    }
  }

  function isEnabled() {
    return enabled;
  }

  function setEnabled(bool) {
    enabled = Boolean(bool);
    saveEnabled(enabled);
    if (enabled) unlock();
    refreshBoundButtons();
    return enabled;
  }

  function toggle() {
    return setEnabled(!enabled);
  }

  function bindToggleButton(btnOrId, opts) {
    var el = typeof btnOrId === 'string' ? global.document && global.document.getElementById(btnOrId) : btnOrId;
    if (!el) return null;
    updateButtonEl(el, opts);
    boundButtons.push({ el: el, opts: opts || {} });
    el.addEventListener('click', function () {
      var nowOn = toggle();
      if (nowOn) playChat();
    });
    return el;
  }

  global.SoundFX = {
    isEnabled: isEnabled,
    setEnabled: setEnabled,
    toggle: toggle,
    unlock: unlock,
    bindToggleButton: bindToggleButton,
    playCard: playCard,
    playTurn: playTurn,
    playDeclare: playDeclare,
    playTick: playTick,
    playWin: playWin,
    playLose: playLose,
    playChat: playChat,
    playMove: playMove,
    playCardSelect: playCardSelect,
    playScoreBurst: playScoreBurst,
    playKouDi: playKouDi,
    playBlowout: playBlowout
  };
})(window);
