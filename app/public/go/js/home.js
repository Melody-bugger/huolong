// 围棋大厅（复用公共棋类大厅底座 + KataGo 模型与配置管理）
let adminPanelLoaded = false;

function syncAdminEnginePanel() {
  const panel = document.getElementById('adminEnginePanel');
  const isSuper = typeof getSuperAdminEnabledFromSession === 'function' && getSuperAdminEnabledFromSession();
  if (panel) panel.style.display = isSuper ? '' : 'none';
  if (isSuper && !adminPanelLoaded) {
    adminPanelLoaded = true;
    loadSavedConfig();
    loadModelList();
    checkEngineStatus();
  }
}

initBoardGameHome({
  game: 'go',
  prefix: 'go',
  cap: 'Go',
  socketName: 'GoSocket',
  selectErrorMsg: '请选择黑棋或白棋席位',
  seats: [
    { pos: 'black', char: '黑', fullText: '黑棋席位已满', enterText: '点击进入 · 黑棋' },
    { pos: 'white', char: '白', fullText: '白棋席位已满', enterText: '点击进入 · 白棋' }
  ],
  onSocketOpen: () => syncAdminEnginePanel()
});

window.addEventListener('DOMContentLoaded', () => {
  syncAdminEnginePanel();
  authFetch('/api/profile')
    .then(r => r.json())
    .then(data => {
      if (data && data.ok && data.user) {
        setSiteUser(data.user);
        syncAdminEnginePanel();
      }
    })
    .catch(() => {});
});

async function loadModelList() {
  const select = document.getElementById('modelSelect');
  const desc = document.getElementById('modelDesc');
  if (!select) return;

  try {
    const res = await authFetch('/api/go/katago/models');
    const data = await res.json();
    if (data.ok && data.models) {
      const escOpt = typeof escapeHtml === 'function' ? escapeHtml : (s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
      select.innerHTML = data.models.map(m =>
        `<option value="${escOpt(m.name)}">${escOpt(m.label)}</option>`
      ).join('');

      const savedModel = sessionStorage.getItem('go_katago_model');
      if (savedModel && data.models.some(m => m.name === savedModel)) {
        select.value = savedModel;
      } else if (data.current) {
        select.value = data.current;
      }

      const currentModel = data.models.find(m => m.name === select.value);
      if (currentModel && desc) desc.textContent = currentModel.desc;
    } else {
      select.innerHTML = '<option value="">无可用模型</option>';
    }
  } catch (e) {
    select.innerHTML = '<option value="">加载失败</option>';
  }
}

function onModelChanged(modelName) {
  if (!modelName) return;
  sessionStorage.setItem('go_katago_model', modelName);

  const desc = document.getElementById('modelDesc');
  if (desc) desc.textContent = '';

  authFetch('/api/go/katago/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ modelName })
  })
    .then(r => r.json())
    .then(data => {
      if (data.ok) {
        goShowNotification(`已切换到: ${modelName}`, 'success', 2000);
      } else {
        goShowNotification(data.message || '切换失败', 'error');
      }
    })
    .catch(() => goShowNotification('切换模型失败', 'error'));
}

const CONFIG_PRESETS = {
  fast: { maxVisits: 100, timeout: 5, threads: 4, label: '快速对局' },
  normal: { maxVisits: 200, timeout: 10, threads: 4, label: '正常对局' },
  strong: { maxVisits: 800, timeout: 30, threads: 8, label: '强力对局' }
};

function applyPreset(preset) {
  const config = CONFIG_PRESETS[preset];
  if (!config) return;
  document.getElementById('maxVisits').value = config.maxVisits;
  document.getElementById('timeout').value = config.timeout;
  document.getElementById('threads').value = config.threads;
  applyCustomConfig(config.label);
}

async function applyCustomConfig(presetLabel) {
  const maxVisits = parseInt(document.getElementById('maxVisits').value);
  const timeout = parseInt(document.getElementById('timeout').value);
  const threads = parseInt(document.getElementById('threads').value);

  if (maxVisits < 10 || maxVisits > 2000) {
    goShowNotification('搜索次数必须在 10-2000 之间', 'error');
    return;
  }
  if (timeout < 1 || timeout > 60) {
    goShowNotification('思考时间必须在 1-60 秒之间', 'error');
    return;
  }
  if (threads < 1 || threads > 16) {
    goShowNotification('线程数必须在 1-16 之间', 'error');
    return;
  }

  try {
    const res = await authFetch('/api/go/katago/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxVisits, timeoutSec: timeout, threads })
    });
    const data = await res.json();
    if (data.ok) {
      const msg = presetLabel
        ? `已应用 ${presetLabel} 配置`
        : `已更新配置: 搜索${maxVisits}次 · ${timeout}秒 · ${threads}线程`;
      goShowNotification(msg, 'success', 2000);
      sessionStorage.setItem('go_katago_config', JSON.stringify({ maxVisits, timeout, threads }));
    } else {
      goShowNotification(data.message || '配置失败', 'error');
    }
  } catch (e) {
    goShowNotification('网络错误', 'error');
  }
}

function loadSavedConfig() {
  try {
    const saved = sessionStorage.getItem('go_katago_config');
    if (saved) {
      const config = JSON.parse(saved);
      document.getElementById('maxVisits').value = config.maxVisits || 200;
      document.getElementById('timeout').value = config.timeout || 15;
      document.getElementById('threads').value = config.threads || 2;
    }
  } catch (e) {}
}

async function checkEngineStatus() {
  const statusEl = document.getElementById('engineStatus');
  if (!statusEl) return;

  try {
    const res = await authFetch('/api/go/katago/status');
    const data = await res.json();
    if (data.ok) {
      if (data.ready) {
        statusEl.textContent = '引擎已就绪';
        statusEl.className = 'engine-status ready';
      } else {
        statusEl.textContent = 'KataGo 正在初始化，请耐心等待...';
        statusEl.className = 'engine-status loading';
        setTimeout(checkEngineStatus, 3000);
      }
    }
  } catch (e) {
    statusEl.textContent = '状态查询失败';
    statusEl.className = 'engine-status error';
  }
}

window.onModelChanged = onModelChanged;
window.applyPreset = applyPreset;
window.applyCustomConfig = applyCustomConfig;
