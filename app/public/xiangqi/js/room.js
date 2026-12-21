// 中国象棋房间（复用公共棋类房间底座 + 阶段 84 自选单步限时胶囊）
(function () {
  'use strict';
  var TC_PRESETS = [30, 60, 120, 0];
  var capturedSocket = null;
  var lastRoomInfo = null;
  var OrigSocket = window.XiangqiSocket;

  if (typeof OrigSocket === 'function') {
    window.XiangqiSocket = class extends OrigSocket {
      constructor(onMessage, onOpen, onClose) {
        super(function (msg) {
          try { handleRoomMessage(msg); } catch (_) {}
          if (typeof onMessage === 'function') onMessage(msg);
        }, onOpen, onClose);
        capturedSocket = this;
      }
    };
  }

  function presetPills() {
    return Array.prototype.slice.call(document.querySelectorAll('#timeControlPills .tc-pill[data-sec]'));
  }

  function handleRoomMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.roomInfo) {
      lastRoomInfo = msg.roomInfo;
      updateTimeControlUI(msg.roomInfo);
    } else if (msg.type === 'error' && lastRoomInfo) {
      updateTimeControlUI(lastRoomInfo);
    }
  }

  function updateTimeControlUI(info) {
    var bar = document.getElementById('timeControlBar');
    if (!bar) return;
    var sec = info && typeof info.turnTimeoutSec === 'number' && Number.isFinite(info.turnTimeoutSec) ? info.turnTimeoutSec : null;
    var waiting = !info || !info.status || info.status === 'waiting';
    bar.classList.toggle('is-locked', !waiting);
    var matched = false;
    presetPills().forEach(function (btn) {
      var on = sec !== null && Number(btn.dataset.sec) === sec;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.disabled = !waiting;
      if (on) matched = true;
    });
    var def = document.getElementById('timeControlDefault');
    if (def) {
      if (sec !== null && !matched) {
        def.textContent = '默认 ' + sec + 's';
        def.classList.remove('hidden');
        def.classList.add('active');
      } else {
        def.textContent = '';
        def.classList.add('hidden');
        def.classList.remove('active');
      }
    }
    bar.dataset.currentSec = sec === null ? '' : String(sec);
  }

  function bindTimeControl() {
    var wrap = document.getElementById('timeControlPills');
    if (!wrap) return;
    var def = document.createElement('span');
    def.id = 'timeControlDefault';
    def.className = 'tc-pill tc-default-pill hidden';
    wrap.appendChild(def);
    presetPills().forEach(function (btn) {
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        var sec = Number(btn.dataset.sec);
        if (!TC_PRESETS.includes(sec)) return;
        presetPills().forEach(function (b) {
          var on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        });
        def.textContent = '';
        def.classList.add('hidden');
        def.classList.remove('active');
        if (capturedSocket) capturedSocket.send('setTimeControl', { turnTimeoutSec: sec });
      });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindTimeControl);
  else bindTimeControl();

  initBoardGameRoom({
    game: 'xiangqi',
    prefix: 'xq',
    cap: 'Xq',
    socketName: 'XiangqiSocket',
    seats: [
      { pos: 'black', label: '黑方' },
      { pos: 'red', label: '红方' }
    ]
  });
})();
