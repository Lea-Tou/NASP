// renderer.js – Logic giao dien Renderer Process
'use strict';

const api = window.electronAPI;

// ─── DOM Elements ────────────────────────────────────────────────────────────
const urlBar            = document.getElementById('url-bar');
const urlForm           = document.getElementById('url-form');
const btnBack           = document.getElementById('btn-back');
const btnForward        = document.getElementById('btn-forward');
const btnReload         = document.getElementById('btn-reload');
const btnHome           = document.getElementById('btn-home');
const resetBtn          = document.getElementById('reset-btn');
const resetBtnText      = document.getElementById('reset-btn-text');
const pageProgress      = document.getElementById('page-progress');

const statusIP          = document.getElementById('status-ip');
const statusIPDot       = document.getElementById('status-ip-dot');
const statusUA          = document.getElementById('status-ua');
const statusProxy       = document.getElementById('status-proxy');
const statusProxyCount  = document.getElementById('status-proxy-count');

const proxyToggleBtn    = document.getElementById('proxy-toggle-btn');
const proxyPanel        = document.getElementById('proxy-panel');
const proxyPanelClose   = document.getElementById('proxy-panel-close');
const proxyTextarea     = document.getElementById('proxy-textarea');
const saveProxyBtn      = document.getElementById('save-proxy-btn');
const fetchFreeProxyBtn = document.getElementById('fetch-free-proxy-btn');
const testIPBtn         = document.getElementById('test-ip-btn');
const panelProxyTotal   = document.getElementById('panel-proxy-total');
const panelProxyCurrent = document.getElementById('panel-proxy-current');

const resetOverlay      = document.getElementById('reset-overlay');
const overlayStep       = document.getElementById('overlay-step');
const overlayBar        = document.getElementById('overlay-progress-bar');
const overlayPercent    = document.getElementById('overlay-percent');
const overlayEta        = document.getElementById('overlay-eta');
const resetConsole      = document.getElementById('reset-console');

const warmupTicker      = document.getElementById('warmup-ticker');
const warmupTickerText  = document.getElementById('warmup-ticker-text');
const warmupTickerPct   = document.getElementById('warmup-ticker-pct');

// Countdown banner elements
const errorCountdown    = document.getElementById('error-countdown');
const countdownText     = document.getElementById('countdown-text');
const countdownTimer    = document.getElementById('countdown-timer');
const countdownBar      = document.getElementById('countdown-bar');

// ─── Trang thai ──────────────────────────────────────────────────────────────
let isResetting    = false;
let isLoading      = false;
let resetStartTime = 0;
let etaInterval    = null;
let lastPercent    = 0;

// Smooth progress animation state
let currentAnimatedPercent = 0;
let progressAnimFrame      = null;
let microProgressInterval  = null;

// Auto-retry countdown state
let countdownTimeout   = null;
let countdownInterval  = null;
let lastAutoRetryTime  = 0;
const AUTO_RETRY_COOLDOWN = 20000; // 20s cooldown giua cac lan auto-retry

// ─── Helpers ─────────────────────────────────────────────────────────────────
function showToast(message, type = 'info', duration = 3000) {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const icons = { success: '✅', error: '❌', info: '💡' };
  toast.innerHTML = `<span>${icons[type] || '💡'}</span><span>${message}</span>`;
  container.appendChild(toast);
  setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, duration);
}

function abbreviateUA(ua) {
  if (!ua) return '–';
  const m = ua.match(/(Chrome|Firefox|Safari|Edg)[\/  ](\\d+)/);
  if (m) return `${m[1]} ${m[2]}`;
  return ua.slice(0, 20) + '...';
}

function abbreviateProxy(proxy) {
  if (!proxy || proxy === 'Ket noi truc tiep' || proxy === 'Kết nối trực tiếp') return 'Truc tiep';
  return proxy.replace(/:([^@:]+)@/, ':***@').slice(0, 30) + (proxy.length > 30 ? '...' : '');
}

function updateStatus({ ip, ua, proxy, proxyCount, warmCount }) {
  if (ip !== undefined) {
    statusIP.textContent = ip || 'Dang kiem tra...';
    statusIPDot.classList.toggle('inactive', !ip);
  }
  if (ua !== undefined) {
    statusUA.textContent = abbreviateUA(ua);
    statusUA.title = ua;
  }
  if (proxy !== undefined) {
    statusProxy.textContent = abbreviateProxy(proxy);
    statusProxy.title = proxy;
  }
  if (proxyCount !== undefined) {
    statusProxyCount.textContent = proxyCount;
    panelProxyTotal.textContent  = proxyCount;
  }
}

// ─── Smooth Progress Animation ───────────────────────────────────────────────
// Noi suy (tween) tu gia tri hien tai len gia tri moi, tranh nhay dot ngot
function animateProgressTo(targetPercent) {
  if (progressAnimFrame) cancelAnimationFrame(progressAnimFrame);

  const startPercent = currentAnimatedPercent;
  const startTime = performance.now();
  const duration = 500; // ms

  function step(now) {
    const elapsed = now - startTime;
    const t = Math.min(1, elapsed / duration);
    // Ease-out cubic
    const eased = 1 - Math.pow(1 - t, 3);
    currentAnimatedPercent = startPercent + (targetPercent - startPercent) * eased;

    overlayBar.style.width = currentAnimatedPercent + '%';
    overlayPercent.textContent = Math.round(currentAnimatedPercent) + '%';

    if (t < 1) {
      progressAnimFrame = requestAnimationFrame(step);
    } else {
      currentAnimatedPercent = targetPercent;
    }
  }
  progressAnimFrame = requestAnimationFrame(step);
}

// Micro-progress: tang nhe % giua cac buoc de thanh progress luon chuyen dong
function startMicroProgress() {
  stopMicroProgress();
  microProgressInterval = setInterval(() => {
    if (lastPercent >= 100 || lastPercent <= 0) return;
    // Chi tang nhe neu dang gan voi gia tri da nhan (khong vuot qua)
    const cap = Math.min(lastPercent + 2, 99);
    if (currentAnimatedPercent < cap) {
      const bump = 0.3 + Math.random() * 0.5;
      const next = Math.min(currentAnimatedPercent + bump, cap);
      animateProgressTo(next);
    }
  }, 700);
}

function stopMicroProgress() {
  if (microProgressInterval) { clearInterval(microProgressInterval); microProgressInterval = null; }
}

// ─── ETA logic ───────────────────────────────────────────────────────────────
function startETATimer() {
  if (etaInterval) clearInterval(etaInterval);
  etaInterval = setInterval(() => {
    if (lastPercent <= 0 || lastPercent >= 100) return;
    const elapsed = Date.now() - resetStartTime;
    const totalEst = (elapsed / lastPercent) * 100;
    const remaining = Math.max(0, totalEst - elapsed);
    const secs = Math.ceil(remaining / 1000);
    if (overlayEta) overlayEta.textContent = `Du kien con lai: ~${secs}s`;
  }, 500);
}

function stopETATimer(finalMsg) {
  if (etaInterval) { clearInterval(etaInterval); etaInterval = null; }
  if (overlayEta) overlayEta.textContent = finalMsg || '';
}

// ─── Smart scroll: chi auto-scroll khi user dang o cuoi console ──────────────
function appendLog(msg, logType, percent) {
  if (!msg) return;
  const line = document.createElement('div');
  line.className = `console-line ${logType || 'normal'}`;
  const time = new Date().toLocaleTimeString('en-US', { hour12: false });
  const pctTag = (percent !== undefined && percent > 0) ? ` [${percent}%]` : '';
  line.textContent = `[${time}]${pctTag} ${msg}`;

  // Smart scroll: chi auto-scroll neu user dang o gan cuoi (< 50px tu bottom)
  const isNearBottom = resetConsole.scrollHeight - resetConsole.scrollTop - resetConsole.clientHeight < 50;

  resetConsole.appendChild(line);

  if (isNearBottom) {
    resetConsole.scrollTop = resetConsole.scrollHeight;
  }
}

// ─── URL Bar ─────────────────────────────────────────────────────────────────
urlForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const url = urlBar.value.trim();
  if (url) { api.navigate(url); urlBar.blur(); }
});
urlBar.addEventListener('focus', () => urlBar.select());

// ─── Nut dieu huong ──────────────────────────────────────────────────────────
btnBack.addEventListener('click',    () => api.goBack());
btnForward.addEventListener('click', () => api.goForward());
btnReload.addEventListener('click',  () => { if (isLoading) api.stopLoad(); else api.reload(); });
btnHome.addEventListener('click', () => { api.goHome(); urlBar.value = 'https://www.google.com'; });

// ─── Loading state ────────────────────────────────────────────────────────────
api.onLoadStart(() => {
  isLoading = true;
  pageProgress.classList.add('loading');
  btnReload.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/></svg>`;
  btnReload.title = 'Dung tai';
});

api.onLoadEnd(({ url }) => {
  isLoading = false;
  pageProgress.classList.remove('loading');
  if (url && !url.startsWith('data:')) urlBar.value = url;
  btnReload.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>`;
  btnReload.title = 'Tai lai';
});

api.onNavigated(({ url }) => {
  if (url && url !== 'about:blank' && !url.startsWith('data:')) urlBar.value = url;
});

// ─── Proxy Panel ──────────────────────────────────────────────────────────────
proxyToggleBtn.addEventListener('click', () => {
  proxyPanel.classList.toggle('open');
  if (proxyPanel.classList.contains('open')) {
    api.getProxyList().then(text => { if (text) proxyTextarea.value = text; });
  }
});
proxyPanelClose.addEventListener('click', () => proxyPanel.classList.remove('open'));

saveProxyBtn.addEventListener('click', async () => {
  const result = await api.updateProxyList(proxyTextarea.value);
  if (result.success) {
    updateStatus({ proxyCount: result.count });
    showToast(`Da luu ${result.count} proxy`, 'success');
  } else {
    showToast('Loi khi luu proxy', 'error');
  }
});

fetchFreeProxyBtn.addEventListener('click', async () => {
  fetchFreeProxyBtn.textContent = '⏳ Dang tai...';
  fetchFreeProxyBtn.disabled = true;
  try {
    const result = await api.fetchFreeProxies();
    if (result.success) {
      const text = await api.getProxyList();
      proxyTextarea.value = text;
      updateStatus({ proxyCount: result.count });
      showToast(`Da tai ${result.count} proxy`, 'success');
    } else {
      showToast('Khong the tai proxy', 'error');
    }
  } catch {
    showToast('Loi ket noi khi tai proxy', 'error');
  } finally {
    fetchFreeProxyBtn.disabled = false;
    fetchFreeProxyBtn.textContent = '📥 Tai Proxy Mien Phi (Github)';
  }
});

testIPBtn.addEventListener('click', async () => {
  testIPBtn.textContent = '⏳ Dang kiem tra...';
  testIPBtn.disabled = true;
  const result = await api.checkIP();
  testIPBtn.disabled = false;
  testIPBtn.textContent = '🔍 Kiem tra IP hien tai';
  if (result.ip) { updateStatus({ ip: result.ip }); showToast(`IP: ${result.ip}`, 'info'); }
  else showToast('Khong lay duoc IP', 'error');
});

// ─── Reset & Bypass (trich xuat de tai su dung cho auto-retry) ───────────────
async function triggerReset() {
  if (isResetting) return;
  isResetting = true;

  // Hien overlay NGAY LAP TUC
  resetOverlay.classList.add('active');
  overlayStep.textContent   = 'Bat dau...';
  overlayBar.style.width    = '0%';
  overlayPercent.textContent = '0%';
  resetConsole.innerHTML    = '';
  lastPercent   = 0;
  currentAnimatedPercent = 0;
  resetStartTime = Date.now();
  if (overlayEta) overlayEta.textContent = 'Du kien: Dang tinh...';
  startETATimer();
  startMicroProgress();

  resetBtn.classList.add('resetting');
  resetBtnText.textContent = 'Dang reset...';

  try {
    const result = await api.resetSession();
    if (result.success) {
      updateStatus({ ip: result.ip, ua: result.ua, proxy: result.proxy });
      panelProxyCurrent.textContent = abbreviateProxy(result.proxy);
      showToast(`Reset thanh cong! IP: ${result.ip || 'N/A'}`, 'success');
    } else {
      showToast(`Reset that bai: ${result.reason}`, 'error');
    }
  } catch (e) {
    showToast('Loi khong xac dinh khi reset', 'error');
  } finally {
    stopETATimer('Hoan tat!');
    stopMicroProgress();
    if (progressAnimFrame) { cancelAnimationFrame(progressAnimFrame); progressAnimFrame = null; }

    // An overlay sau 2s
    setTimeout(() => {
      resetOverlay.classList.remove('active');
      overlayStep.textContent    = 'Chuan bi...';
      overlayBar.style.width     = '0%';
      overlayPercent.textContent = '0%';
      lastPercent = 0;
      currentAnimatedPercent = 0;
      if (overlayEta) overlayEta.textContent = 'Du kien: Dang tinh...';
    }, 2000);

    isResetting = false;
    resetBtn.classList.remove('resetting');
    resetBtnText.textContent = 'Reset & Bypass';
  }
}

resetBtn.addEventListener('click', () => triggerReset());

// ─── Auto-retry countdown khi gap loi trang ──────────────────────────────────
function cancelCountdown() {
  if (countdownTimeout) { clearTimeout(countdownTimeout); countdownTimeout = null; }
  if (countdownInterval) { clearInterval(countdownInterval); countdownInterval = null; }
  if (errorCountdown) errorCountdown.classList.remove('active');
  if (countdownBar) {
    countdownBar.style.animation = 'none';
    countdownBar.style.transform = 'scaleX(1)';
  }
}

function startAutoRetryCountdown(code, desc) {
  // Khong auto-retry neu dang reset
  if (isResetting) return;

  // Cooldown: tranh auto-retry lien tuc
  const timeSinceLastRetry = Date.now() - lastAutoRetryTime;
  if (timeSinceLastRetry < AUTO_RETRY_COOLDOWN) return;

  // Huy countdown cu (neu co)
  cancelCountdown();

  // Hien banner
  if (countdownText) countdownText.textContent = `Loi: ${desc} (${code})`;
  if (countdownTimer) countdownTimer.textContent = 'Tu dong retry sau 2s...';

  // Bat dau animation thanh countdown (2s shrink)
  if (countdownBar) {
    countdownBar.style.animation = 'none';
    // Force reflow de reset animation
    void countdownBar.offsetWidth;
    countdownBar.style.animation = 'countdownShrink 2s linear forwards';
  }

  errorCountdown.classList.add('active');

  // Dem nguoc tung giay
  let remaining = 2;
  countdownInterval = setInterval(() => {
    remaining--;
    if (remaining > 0) {
      if (countdownTimer) countdownTimer.textContent = `Tu dong retry sau ${remaining}s...`;
    } else {
      if (countdownTimer) countdownTimer.textContent = 'Dang retry...';
    }
  }, 1000);

  // Sau 2s, tu dong trigger Reset & Bypass
  countdownTimeout = setTimeout(() => {
    cancelCountdown();
    lastAutoRetryTime = Date.now();
    triggerReset();
  }, 2000);
}

api.onPageError(({ code, desc }) => {
  startAutoRetryCountdown(code, desc);
});

// ─── Nhan reset-progress tu main ─────────────────────────────────────────────
api.onResetProgress(({ step, message, percent, log, logType }) => {
  if (message) overlayStep.textContent = message;

  if (percent !== undefined) {
    lastPercent = percent;

    // Dung smooth animation thay vi set truc tiep
    animateProgressTo(percent);

    // Cap nhat ETA ngay khi nhan percent
    if (percent > 0 && percent < 100) {
      const elapsed  = Date.now() - resetStartTime;
      const totalEst = (elapsed / percent) * 100;
      const remaining = Math.max(0, totalEst - elapsed);
      const secs = Math.ceil(remaining / 1000);
      if (overlayEta) overlayEta.textContent = `Du kien con lai: ~${secs}s`;
    } else if (percent >= 100) {
      stopETATimer('Hoan tat!');
      stopMicroProgress();
    }
  }

  appendLog(log, logType, percent);
});

// ─── Nhan status-update tu main ──────────────────────────────────────────────
api.onStatusUpdate((data) => {
  updateStatus(data);
  if (data.proxy) panelProxyCurrent.textContent = abbreviateProxy(data.proxy);
  if (data.url && !data.url.startsWith('data:')) urlBar.value = data.url;
});

// ─── Nhan warmup-progress tu main ────────────────────────────────────────────
api.onWarmupProgress(({ message, percent, log, logType }) => {
  if (!warmupTicker) return;

  // Hien ticker o cuoi man hinh
  warmupTicker.style.display = 'flex';

  if (message && warmupTickerText) warmupTickerText.textContent = message;
  if (percent !== undefined && warmupTickerPct) {
    warmupTickerPct.textContent = percent >= 100 ? '✅ San sang!' : `${percent}%`;
  }

  // An ticker khi xong
  if (percent >= 100) {
    setTimeout(() => {
      if (warmupTicker) warmupTicker.style.display = 'none';
    }, 4000);
  }
});

// ─── Khoi tao ───────────────────────────────────────────────────────────────
async function init() {
  // Hien thi "Dang kiem tra..." ngay lap tuc de user khong thay thanh trang
  statusIP.textContent = 'Dang kiem tra...';
  
  try {
    const status = await api.getStatus();
    updateStatus({ ua: status.ua, proxy: status.proxy, proxyCount: status.proxyCount });
  } catch (e) {
    console.error('[Renderer] Init error:', e);
  }
  
  // Lay IP ngay lap tuc
  refreshIP();
  
  // Tu dong lam moi IP moi 30 giay de luon hien thi IP hien tai
  setInterval(refreshIP, 30000);
}

async function refreshIP() {
  try {
    const result = await api.checkIP();
    if (result.ip) {
      updateStatus({ ip: result.ip });
    } else {
      // Neu khong lay duoc IP, giu lai gia tri cu, chi cap nhat neu dang la placeholder
      if (statusIP.textContent === 'Dang kiem tra...' || statusIP.textContent === '\u2013') {
        statusIP.textContent = 'Khong ro';
      }
    }
  } catch {
    // Loi mang, giu nguyen gia tri cu
  }
}

// ─── Phim tat ────────────────────────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'l') { e.preventDefault(); urlBar.focus(); urlBar.select(); }
  if ((e.ctrlKey || e.metaKey) && e.key === 'r') { e.preventDefault(); api.reload(); }
  if (e.key === 'Escape') {
    proxyPanel.classList.remove('open');
    // Cho phep huy countdown bang Escape
    cancelCountdown();
  }
});

init();
