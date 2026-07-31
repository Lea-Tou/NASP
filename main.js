// main.js – Main Process cua Electron App
'use strict';

const { app, BrowserWindow, BrowserView, ipcMain, session } = require('electron');
const path = require('path');
const net  = require('net');          // Cho raw TCP CONNECT test
const axios = require('axios');
const proxyManager = require('./proxy-manager');
const sessionManager = require('./session-manager');
const uaGenerator = require('./ua-generator');

// ─── Logging helper (ASCII-safe cho PowerShell/CMD) ─────────────────────────
function log(tag, msg) {
  const now = new Date().toLocaleTimeString('en-US', { hour12: false });
  process.stdout.write(`[${now}] [${tag}] ${msg}\n`);
}
function logOK(tag, msg)   { process.stdout.write(`[OK ] [${tag}] ${msg}\n`); }
function logWARN(tag, msg) { process.stdout.write(`[!!!] [${tag}] ${msg}\n`); }
function logERR(tag, msg)  { process.stderr.write(`[ERR] [${tag}] ${msg}\n`); }

// ─── Lam sach URL ────────────────────────────────────────────────────────────
function sanitizeUrl(rawUrl) {
  if (!rawUrl || rawUrl === 'about:blank' || rawUrl === 'about:newtab') return null;
  try {
    const u = new URL(rawUrl);
    ['sg_ss', 'sei', 'ved', 'source', 'sca_esv'].forEach(p => u.searchParams.delete(p));
    return u.toString();
  } catch {
    return rawUrl;
  }
}

// ─── Load URL an toan voi timeout thuc su (khong dung webContents.stop tu setTimeout) ──
//
// FIX QUAN TRONG: Chromium co the ban 'did-finish-load' hoac 'did-stop-loading'
// gan nhu CUNG LUC voi 'did-fail-load' (dac biet voi loi ket noi qua proxy nhu
// ERR_EMPTY_RESPONSE, ERR_CONNECTION_REFUSED...). Vi Promise chi nhan gia tri
// resolve() DAU TIEN, neu su kien "thanh cong" toi truoc du chi vai mili-giay,
// loi se bi "nuot" mat va flow Reset&Bypass se bao BYPASS OK trong khi trang
// thuc te khong tai duoc.
//
// Cach xu ly: moi lan dinh resolve THANH CONG, tri hoan 1 tick (setImmediate)
// de cho xem co su kien LOI nao den ngay sau khong. Loi thi luon uu tien va
// resolve ngay lap tuc (khong tri hoan).
function safeLoadURL(webContents, url) {
  return new Promise((resolve) => {
    if (!webContents || webContents.isDestroyed()) { resolve({ success: false, code: -1, desc: 'webContents khong hop le' }); return; }

    let settled = false;
    let timeoutId = null;
    let failInfo = null; // duoc set boi onFail neu la loi that (khac ERR_ABORTED -3)

    const settle = () => {
      if (settled) return;
      settled = true;
      if (timeoutId) clearTimeout(timeoutId);
      webContents.removeListener('did-finish-load', onFinish);
      webContents.removeListener('did-fail-load', onFail);
      webContents.removeListener('did-stop-loading', onStop);
    };

    const finishResolve = (result) => {
      if (settled) return;
      settle();
      resolve(result);
    };

    const showError = (errMsg) => {
      if (webContents.isDestroyed()) return;
      const html = `<body style="margin:0;background:#0f0f1a;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;flex-direction:column;gap:12px;">
        <div style="font-size:40px">⚠️</div>
        <h2 style="color:#f87171;margin:0">Khong the tai trang</h2>
        <p style="color:#94a3b8;text-align:center;max-width:420px">${errMsg}</p>
        <p style="color:#64748b;font-size:13px">Nhan Reset &amp; Bypass de doi sang Proxy khac</p>
      </body>`;
      webContents.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
    };

    // Goi khi co su kien "thanh cong" (did-finish-load / did-stop-loading).
    // KHONG resolve ngay - tri hoan 1 tick de cho did-fail-load co co hoi chay truoc.
    const scheduleSuccess = () => {
      if (settled) return;
      setImmediate(() => {
        if (settled) return;
        finishResolve(failInfo || { success: true });
      });
    };

    const onFinish = () => scheduleSuccess();
    const onStop   = () => scheduleSuccess();

    const onFail = (event, errCode, errDesc, validatedURL, isMainFrame) => {
      // Bo qua loi cua subframe (quang cao, tracker...) - khong lam hong ket qua trang chinh
      if (isMainFrame === false) return;

      if (errCode === -3) {
        // ERR_ABORTED - thuong la redirect binh thuong, khong tinh la loi that
        finishResolve({ success: false, code: errCode, desc: errDesc });
        return;
      }

      logERR('Nav', `Load failed [${errCode}] ${errDesc} -> ${validatedURL || url}`);
      showError(`Loi: ${errDesc} (${errCode})`);
      // Gui thong bao loi den renderer de auto-retry countdown
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('page-error', { code: errCode, desc: errDesc });
      }
      failInfo = { success: false, code: errCode, desc: errDesc };
      finishResolve(failInfo);
    };

    webContents.once('did-finish-load', onFinish);
    webContents.once('did-fail-load', onFail);
    webContents.once('did-stop-loading', onStop);

    // Timeout 15 giay – chi ghi log, KHONG goi webContents.stop() vi no bi block
    timeoutId = setTimeout(() => {
      log('Nav', `Timeout 15s: ${url.slice(0, 80)} – cho did-stop-loading...`);
      showError('Trang qua cham (>15s). Co the Proxy da chet.');
      // Gui thong bao loi den renderer de auto-retry countdown
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('page-error', { code: -7, desc: 'ERR_TIMED_OUT' });
      }
      finishResolve({ success: false, code: -7, desc: 'ERR_TIMED_OUT' });
    }, 15000);

    webContents.loadURL(url).catch(err => {
      if (err && (err.code === 'ERR_ABORTED' || err.errno === -3)) {
        log('Nav', `Redirect/aborted (binh thuong): ${url.slice(0, 60)}`);
      } else {
        logERR('Nav', `loadURL throw: ${err.code || err.message}`);
      }
      if (!settled) {
        finishResolve({ success: false, code: err.errno || -1, desc: err.code || err.message });
      }
    });
  });
}

// ─── Cau hinh mac dinh ───────────────────────────────────────────────────────
const DEFAULT_HOME   = 'https://www.google.com';
const TOOLBAR_HEIGHT = 110;
const STATUS_HEIGHT  = 36;
const CHROME_HEIGHT  = TOOLBAR_HEIGHT + STATUS_HEIGHT;

// ─── Trang thai toan cuc ─────────────────────────────────────────────────────
let mainWindow       = null;
let browserView      = null;
let currentUA        = uaGenerator.getRandomUA();
let currentProxy     = null;
let isResetting      = false;
let partitionCounter = 0;

// Danh sach proxy da kiem tra hoat dong (warm-up truoc)
let warmProxyPool = []; // [{proxy, ip}]
let isWarmingUp   = false;
let warmUpTimerId = null; // ID cua setTimeout warm-up, de co the huy

// Blacklist proxy MITM (ERR_CERT_AUTHORITY_INVALID) — khong dung lai trong session nay
let proxyBlacklist = new Set();

// Cooldown & throttle cho Reset
const POOL_TARGET       = 8;   // Muc tieu so proxy song trong pool
const WARMUP_COOLDOWN   = 30000; // 30s giua cac lan warm-up
const RESET_MIN_INTERVAL = 15000; // Toi thieu 15s giua 2 lan reset
const MAX_CONSECUTIVE_FAILS = 3;  // Toi da 3 lan fail lien tiep truoc khi bat buoc dung
let lastResetTime = 0;
let consecutiveFails = 0;

// FIX QUAN TRONG: KHONG dung browserView.webContents.getURL() de lay "URL muc tieu"
// cho Reset & Bypass, vi khi load that bai, app tu dong chuyen sang trang loi
// noi bo (data:text/html;...). Neu lay getURL() luc do se tuong "muc tieu" la
// chinh trang loi -> lan Reset sau chi tai lai trang trong (luon "thanh cong"
// tuc thi vi khong can mang/proxy gi ca) -> Google that khong bao gio duoc
// thu lai nua. lastRealUrl chi duoc cap nhat khi dieu huong toi URL http/https
// THAT (xem trong 'did-navigate' handler cua createBrowserView).
let lastRealUrl = DEFAULT_HOME;

// ─── Tao session moi ─────────────────────────────────────────────────────────
async function createNewSession(proxyUrl, ua) {
  partitionCounter++;
  const ses = session.fromPartition(`persist:session_${partitionCounter}`, { cache: false });
  
  if (proxyUrl) {
    let proxyRules = proxyUrl;
    // Electron cần proxy string đúng format protocol
    // Chú ý: proxy "HTTPS" free thực chất là HTTP proxy hỗ trợ CONNECT tunnel,
    // nên trong Chromium phải khai báo là http://, tuyệt đối không được dùng https://
    // (nếu dùng https://, Chromium sẽ cố handshake TLS với chính proxy server).
    if (proxyRules.startsWith('https://')) {
      proxyRules = proxyRules.replace('https://', 'http://');
    } else if (!proxyRules.includes('://')) {
      proxyRules = 'http://' + proxyRules;
    }
    log('Session', `Dang goi setProxy voi proxyRules: ${proxyRules}`);
    await ses.setProxy({ proxyRules, proxyBypassRules: '<local>,localhost,127.0.0.1' });
    
    // Yêu cầu của người dùng: đóng mọi connection ngay sau khi set proxy
    await ses.closeAllConnections();
    
    // Yêu cầu của người dùng: kiểm tra resolveProxy
    const resolved = await ses.resolveProxy('https://www.google.com');
    log('Session', `resolveProxy("https://www.google.com") tra ve: ${resolved}`);
  } else {
    log('Session', `Dang goi setProxy voi mode: direct`);
    await ses.setProxy({ mode: 'direct' });
  }

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders;
    headers['User-Agent'] = ua || currentUA;
    const langs = ['en-US,en;q=0.9', 'en-GB,en;q=0.9', 'en-US,en;q=0.8,vi;q=0.6'];
    headers['Accept-Language'] = langs[Math.floor(Math.random() * langs.length)];
    callback({ requestHeaders: headers });
  });
  return ses;
}

// ─── Tao BrowserView ─────────────────────────────────────────────────────────
function createBrowserView(ses) {
  const view = new BrowserView({
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      plugins: true,
    },
  });
  view.webContents.setUserAgent(currentUA);
  view.webContents.setWindowOpenHandler(({ url }) => {
    safeLoadURL(view.webContents, url);
    return { action: 'deny' };
  });
  view.webContents.on('did-navigate', (_, url) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      lastRealUrl = url;
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('navigated', { url });
  });
  view.webContents.on('did-navigate-in-page', (_, url) => {
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      lastRealUrl = url;
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('navigated', { url });
  });
  view.webContents.on('did-start-loading', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('load-start', {});
  });
  view.webContents.on('did-stop-loading', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const url = view.webContents.getURL();
    mainWindow.webContents.send('load-end', { url });
  });
  view.webContents.on('page-title-updated', (_, title) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('title-update', { title });
    mainWindow.setTitle(`${title} - NASP Bypass Browser`);
  });
  return view;
}

// ─── Huy BrowserView an toan (go listener truoc khi destroy) ─────────────────
function destroyBrowserView(view) {
  if (!view) return;
  try {
    const wc = view.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.removeAllListeners();
      wc.destroy();
    }
  } catch (e) {
    logWARN('View', `Loi khi huy BrowserView: ${e.message}`);
  }
}

function resizeBrowserView() {
  if (!mainWindow || !browserView) return;
  const [width, height] = mainWindow.getContentSize();
  browserView.setBounds({ x: 0, y: CHROME_HEIGHT, width, height: Math.max(0, height - CHROME_HEIGHT) });
}

// ─── Kiem tra proxy nhanh bang raw TCP CONNECT ───────────────────────────
// Day la cach chinh xac nhat: gia lap dung CONNECT tunnel ma Electron/Chromium dung
// De ket qua test khop voi thuc te su dung cua BrowserView
function testProxyFast(proxyUrl, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let settled = false;
    let proxyHostForReturn = '';
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      resolve(ok ? proxyHostForReturn : null);
    };

    let parsed;
    try { parsed = new URL(proxyUrl); } catch { return resolve(null); }

    const proxyHost = parsed.hostname;
    const proxyPort = parseInt(parsed.port) || 80;
    const isSocks   = parsed.protocol.startsWith('socks');
    proxyHostForReturn = `${proxyHost}:${proxyPort}`;

    const timer = setTimeout(() => done(false), timeoutMs);

    const socket = net.createConnection({ host: proxyHost, port: proxyPort });
    socket.setNoDelay(true);

    if (isSocks) {
      // SOCKS5: gui greeting {VER=5, NMETHODS=1, METHOD=NO_AUTH}
      // Neu proxy tra ve {VER=5, METHOD=0} thi dang hoat dong
      socket.on('connect', () => {
        socket.write(Buffer.from([0x05, 0x01, 0x00]));
      });
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= 2) {
          // VER=5, METHOD=0 (no auth) hoac METHOD=2 (auth required) deu la proxy song
          const ok = buf[0] === 0x05 && (buf[1] === 0x00 || buf[1] === 0x02);
          done(ok);
        }
      });
    } else {
      // HTTP proxy: gui CONNECT den google.com:443, kiem tra response
      socket.on('connect', () => {
        socket.write(
          `CONNECT www.google.com:443 HTTP/1.1\r\n` +
          `Host: www.google.com:443\r\n` +
          `Proxy-Connection: keep-alive\r\n\r\n`
        );
      });
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('ascii', 0, Math.min(chunk.length, 200));
        // Proxy tra ve 200 Connection Established = OK
        if (buf.includes('200')) { done(true); return; }
        // Bat ky loi ro rang nao thi fail
        if (buf.length > 50 && !buf.startsWith('HTTP')) { done(false); return; }
        if (buf.includes('\r\n\r\n')) { done(false); }
      });
    }

    socket.on('error', () => done(false));
    socket.on('timeout', () => done(false));
  });
}

// ─── WARM-UP: Quet proxy ngay tu luc khoi dong (Song song, co gioi han) ───
async function warmUpProxies(onProgress) {
  if (isWarmingUp) return;
  
  // Khong quet neu pool da du
  if (warmProxyPool.length >= POOL_TARGET) {
    log('WarmUp', `Pool da co ${warmProxyPool.length} proxy (>= ${POOL_TARGET}). Khong can quet them.`);
    scheduleNextWarmUp();
    return;
  }
  
  isWarmingUp = true;

  log('WarmUp', `Bat dau quet proxy (pool hien co: ${warmProxyPool.length}/${POOL_TARGET})...`);
  if (onProgress) onProgress('warmup', 'Dang quet proxy hoat dong...', 0, `Pool: ${warmProxyPool.length}/${POOL_TARGET}. Quet them...`, 'info');

  let count = proxyManager.getProxyCount();
  if (count === 0) {
    log('WarmUp', 'Chua co proxy - dang tai danh sach tu Github...');
    if (onProgress) onProgress('warmup', 'Dang tai proxy...', 5, 'Tai danh sach proxy tu Github...', 'warn');
    count = await proxyManager.fetchFreeProxies();
    if (onProgress) onProgress('warmup', 'Tai proxy xong', 10, `Da tai ${count} proxy.`, 'success');
  }

  // Gioi han 10 proxy song song (tranh bom socket)
  const batchSize = Math.min(10, proxyManager.getProxyCount());
  if (batchSize === 0) {
    isWarmingUp = false;
    scheduleNextWarmUp();
    return;
  }

  const proxiesToTest = [];
  for (let i = 0; i < batchSize; i++) {
    const p = proxyManager.getNextProxy();
    if (p && !proxyBlacklist.has(p)) proxiesToTest.push(p);
  }

  let successCount = 0;
  await Promise.all(proxiesToTest.map(async (proxy) => {
    // Dung som neu da du pool
    if (warmProxyPool.length >= POOL_TARGET) return;
    const ip = await testProxyFast(proxy);
    let cleanStr = proxy;
    try { cleanStr = new URL(proxy).host; } catch {}
    
    if (ip) {
      if (warmProxyPool.length < POOL_TARGET) {
        warmProxyPool.push({ proxy, ip });
        successCount++;
        logOK('WarmUp', `Proxy OK (CONNECT): ${cleanStr}`);
        if (onProgress) onProgress('warmup', `Pool: ${warmProxyPool.length}/${POOL_TARGET}`, 50, `OK: ${cleanStr}`, 'success');
      }
    } else {
      logWARN('WarmUp', `Proxy chet: ${cleanStr}`);
    }
  }));

  if (warmProxyPool.length > 0) {
    logOK('WarmUp', `Warm-up xong! Pool: ${warmProxyPool.length}/${POOL_TARGET}.`);
    if (onProgress) onProgress('warmup', 'Warm-up hoan tat!', 100, `Pool: ${warmProxyPool.length}/${POOL_TARGET}.`, 'success');
  } else {
    logWARN('WarmUp', 'Khong tim thay proxy nao hoat dong.');
    if (onProgress) onProgress('warmup', 'Warm-up xong (0 proxy)', 100, 'Khong co proxy song.', 'warn');
  }

  isWarmingUp = false;

  // Gui cap nhat UI
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('status-update', {
      proxyCount: proxyManager.getProxyCount(),
      warmCount: warmProxyPool.length,
    });
  }
  
  // Lap lich quet tiep neu pool chua du
  scheduleNextWarmUp();
}

// Lap lich warm-up voi cooldown, tranh chay lien tuc
function scheduleNextWarmUp() {
  if (warmUpTimerId) clearTimeout(warmUpTimerId);
  if (warmProxyPool.length >= POOL_TARGET) {
    // Pool du roi, kiem tra lai sau 60s phong khi proxy chet
    warmUpTimerId = setTimeout(() => {
      warmUpTimerId = null;
      warmUpProxies();
    }, 60000);
  } else {
    // Pool thieu, quet lai sau 30s cooldown
    warmUpTimerId = setTimeout(() => {
      warmUpTimerId = null;
      warmUpProxies();
    }, WARMUP_COOLDOWN);
  }
}

// ─── Tao cua so chinh ────────────────────────────────────────────────────────
async function createWindow() {
  const initialSession = await createNewSession(null, currentUA);

  mainWindow = new BrowserWindow({
    width: 1280, height: 840, minWidth: 800, minHeight: 600,
    title: 'NASP Bypass Browser',
    backgroundColor: '#0f0f1a',
    frame: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  browserView = createBrowserView(initialSession);
  mainWindow.setBrowserView(browserView);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    resizeBrowserView();
    log('App', 'Cua so san sang. Bat dau tai Google...');
    safeLoadURL(browserView.webContents, DEFAULT_HOME);

    // Bat dau warm-up proxy ngay sau khi UI hien thi
    setTimeout(() => {
      warmUpProxies((step, msg, pct, logMsg, logType) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          // Gui log len UI thanh trang thai – KHONG mo overlay, chi log sidebar
          mainWindow.webContents.send('warmup-progress', { step, message: msg, percent: pct, log: logMsg, logType });
        }
      });
    }, 1500);
  });

  mainWindow.on('resize', resizeBrowserView);
  mainWindow.on('closed', () => { mainWindow = null; browserView = null; });
}

// ─── IPC: Dieu huong ─────────────────────────────────────────────────────────
ipcMain.on('navigate', (_, url) => {
  if (!browserView) return;
  let target = url.trim();
  if (!target.startsWith('http://') && !target.startsWith('https://')) {
    if (target.includes('.') && !target.includes(' ')) target = 'https://' + target;
    else target = `https://www.google.com/search?q=${encodeURIComponent(target)}`;
  }
  log('Nav', `Dieu huong toi: ${target}`);
  safeLoadURL(browserView.webContents, target);
});

ipcMain.on('go-back',   () => { if (browserView && browserView.webContents.canGoBack())    browserView.webContents.goBack(); });
ipcMain.on('go-forward',() => { if (browserView && browserView.webContents.canGoForward()) browserView.webContents.goForward(); });
ipcMain.on('reload',    () => { if (browserView) browserView.webContents.reload(); });
ipcMain.on('stop-load', () => { if (browserView) browserView.webContents.stop(); });
ipcMain.on('go-home',   () => { if (browserView) safeLoadURL(browserView.webContents, DEFAULT_HOME); });

ipcMain.handle('update-proxy-list', async (_, text) => {
  const count = proxyManager.updateProxyList(text);
  warmProxyPool = []; // Reset pool khi doi danh sach
  return { success: true, count };
});

ipcMain.handle('get-proxy-list', async () => proxyManager.getProxyListText());

ipcMain.handle('fetch-free-proxies', async () => {
  const count = await proxyManager.fetchFreeProxies();
  return { success: count > 0, count };
});

ipcMain.handle('get-status', async () => ({
  ua: currentUA,
  proxy: currentProxy || 'Ket noi truc tiep',
  proxyCount: proxyManager.getProxyCount(),
  warmCount: warmProxyPool.length,
  url: browserView ? browserView.webContents.getURL() : DEFAULT_HOME,
}));

ipcMain.handle('check-ip', async () => {
  if (!browserView) return { ip: null };
  try {
    const result = await browserView.webContents.executeJavaScript(`
      (async () => {
        try {
          const res = await fetch('https://api.ipify.org?format=json', { cache: 'no-store' });
          const d = await res.json(); return d.ip;
        } catch { return null; }
      })()
    `);
    return { ip: result };
  } catch { return { ip: null }; }
});

// ─── RESET & BYPASS ──────────────────────────────────────────────────────────
ipcMain.handle('reset-session', async () => {
  if (isResetting) return { success: false, reason: 'Dang reset, vui long cho...' };
  
  // Cooldown: khong cho reset qua nhanh lien tuc
  const timeSinceLastReset = Date.now() - lastResetTime;
  if (timeSinceLastReset < RESET_MIN_INTERVAL) {
    const waitSecs = Math.ceil((RESET_MIN_INTERVAL - timeSinceLastReset) / 1000);
    return { success: false, reason: `Vui long doi ${waitSecs}s truoc khi reset tiep.` };
  }
  
  // Gioi han fail lien tiep
  if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
    const backoffMs = Math.min(60000, RESET_MIN_INTERVAL * Math.pow(2, consecutiveFails - MAX_CONSECUTIVE_FAILS));
    if (timeSinceLastReset < backoffMs) {
      const waitSecs = Math.ceil((backoffMs - timeSinceLastReset) / 1000);
      return { success: false, reason: `Da fail ${consecutiveFails} lan. Doi ${waitSecs}s truoc khi thu lai.` };
    }
  }
  
  isResetting = true;
  lastResetTime = Date.now();

  const sendProgress = (step, message, percent, logMsg = null, logType = 'normal') => {
    // Luon in ra CMD
    const tag = step.toString().padStart(2, '0');
    if (logMsg) {
      if (logType === 'success') logOK(`Reset/${tag}`, logMsg);
      else if (logType === 'warn') logWARN(`Reset/${tag}`, logMsg);
      else if (logType === 'error') logERR(`Reset/${tag}`, logMsg);
      else log(`Reset/${tag}`, logMsg);
    }
    // Gui len UI overlay
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('reset-progress', { step, message, percent, log: logMsg, logType });
    }
  };

  try {
    const targetUrl = sanitizeUrl(lastRealUrl) || DEFAULT_HOME;

    log('Reset', '========================================');
    log('Reset', 'BAT DAU QUY TRINH RESET & BYPASS');
    log('Reset', '========================================');

    sendProgress(1, 'Dang xoa cookies...', 10, 'Bat dau Reset & Bypass...', 'info');
    sendProgress(1, 'Dang xoa cookies...', 15, `URL muc tieu: ${targetUrl.slice(0, 70)}`);

    if (browserView) {
      const oldSes = browserView.webContents.session;
      sendProgress(1, 'Dang xoa cookies...', 20, 'Xoa Cookies...');
      await sessionManager.clearCookies(oldSes);
      sendProgress(1, 'Dang xoa cookies...', 25, 'Xoa cookies XONG.', 'success');

      sendProgress(2, 'Dang xoa cache & storage...', 30, 'Xoa Cache, LocalStorage, IndexedDB...');
      await sessionManager.clearAllData(oldSes);
      sendProgress(2, 'Dang xoa cache & storage...', 35, 'Xoa storage XONG.', 'success');
    }

    // ─── Tim proxy hoat dong ─────────────────────────────────────────────
    let newProxy = null;
    let newIP    = null;

    sendProgress(3, 'Dang tim proxy...', 40, 'Kiem tra proxy de su dung...', 'info');

    // Helper: loc blacklist
    const isBlacklisted = (p) => proxyBlacklist.has(p);

    // 1. Test lai proxy tu warm-up pool (proxy free chet rat nhanh, can test lai ngay truoc khi dung)
    while (warmProxyPool.length > 0 && !newIP) {
      const pick = warmProxyPool.shift();
      if (isBlacklisted(pick.proxy)) continue; // Da blacklist
      let cleanStr = pick.proxy;
      try { cleanStr = new URL(pick.proxy).host; } catch {}
      
      sendProgress(3, 'Test lai proxy pool...', 50, `Kiem tra lai proxy tu pool: ${cleanStr}...`);
      const stillAlive = await testProxyFast(pick.proxy);
      if (stillAlive) {
        newProxy = pick.proxy;
        newIP = stillAlive;
        sendProgress(3, 'Dung proxy tu pool', 65, `OK: Proxy pool van song: ${cleanStr}`, 'success');
      } else {
        sendProgress(3, 'Proxy pool chet', 50, `Proxy trong pool da chet, bo qua: ${cleanStr}`, 'warn');
      }
    }

    // 2. Neu pool rong hoac chet het, quet song song 15 proxy de tim cai moi
    if (!newIP) {
      let count = proxyManager.getProxyCount();
      if (count === 0) {
        sendProgress(3, 'Dang tai proxy...', 40, 'Chua co proxy, dang tai tu Github...', 'warn');
        count = await proxyManager.fetchFreeProxies();
        sendProgress(3, 'Tai proxy xong', 45, `Da tai ${count} proxy.`, 'success');
      }

      sendProgress(3, 'Dang quet proxy...', 55, `Quet song song 15 proxy (HTTPS)...`, 'info');
      
      const scanParallel = (batchSize) => {
        const proxies = [];
        for (let i = 0; i < batchSize; i++) {
          const p = proxyManager.getNextProxy();
          if (p && !isBlacklisted(p)) proxies.push(p);
        }
        return new Promise(resolve => {
          let pending = proxies.length;
          let resolved = false;
          if (pending === 0) resolve(null);
          
          for (const p of proxies) {
            testProxyFast(p).then(ip => {
              if (resolved) return;
              if (ip) {
                resolved = true;
                resolve({ proxy: p, ip });
              } else {
                pending--;
                if (pending === 0) resolve(null);
              }
            });
          }
        });
      };

      // Thu 3 batch (tong cong 45 proxy)
      for (let attempt = 1; attempt <= 3 && !newIP; attempt++) {
        sendProgress(3, `Quet batch ${attempt}...`, 55 + (attempt * 5), `Quet song song 15 proxy (lan ${attempt})...`);
        const found = await scanParallel(15);
        if (found) {
          newProxy = found.proxy;
          newIP = found.ip;
          let cleanStr = newProxy;
          try { cleanStr = new URL(newProxy).host; } catch {}
          sendProgress(3, 'Tim thay proxy!', 70, `OK: Tim thay proxy moi: ${cleanStr}`, 'success');
        }
      }
    }

    // CRITICAL: Neu khong tim duoc proxy nao, BAT BUOC bao LOI, KHONG duoc fallback Direct roi bao OK
    if (!newIP) {
      consecutiveFails++;
      sendProgress(3, 'THAT BAI!', 100, `Khong tim thay proxy song! (fail ${consecutiveFails}/${MAX_CONSECUTIVE_FAILS})`, 'error');
      logERR('Reset', `Bypass that bai (lan ${consecutiveFails}). Pool: ${warmProxyPool.length}.`);
      isResetting = false;
      scheduleNextWarmUp();
      return { success: false, reason: `Khong tim thay proxy. Fail ${consecutiveFails} lan. Thu lai sau.` };
    }
    
    currentProxy = newProxy;
    // Nap lai pool nen, voi cooldown
    scheduleNextWarmUp();

    // ─── Tao Session, Load trang, tu dong retry voi proxy khac neu fail ────
    const MAX_LOAD_RETRIES = 3;
    let loadSuccess = false;
    let finalIP = newIP;

    for (let loadAttempt = 1; loadAttempt <= MAX_LOAD_RETRIES; loadAttempt++) {
      sendProgress(4, `Tao Session (lan ${loadAttempt})...`, 75, 'Tao phien lam viec co lap moi...');
      const newUA = uaGenerator.getRandomUA();
      currentUA = newUA;
      sendProgress(4, `Tao Session (lan ${loadAttempt})...`, 78, `UA: ${newUA.slice(0, 50)}...`, 'info');

      const newSes = await createNewSession(newProxy, newUA);

      const oldView = browserView;
      const newView = createBrowserView(newSes);
      newView.webContents.setUserAgent(newUA);
      mainWindow.setBrowserView(newView);
      browserView = newView;
      resizeBrowserView();

      // Huy view cu an toan (go listener truoc khi destroy)
      if (oldView) {
        destroyBrowserView(oldView);
        sendProgress(4, `Tao Session (lan ${loadAttempt})...`, 80, 'Da huy session cu.', 'success');
      }

      // ─── Tai lai URL ─────────────────────────────────────────────────
      sendProgress(5, 'Dang tai lai trang...', 85, `Tai URL: ${targetUrl.slice(0, 60)}...`);
      const loadResult = await safeLoadURL(browserView.webContents, targetUrl);

      if (loadResult && loadResult.success === false && loadResult.code !== -3) {
        // Load that bai
        const isCertError = loadResult.code === -202 || loadResult.code === -136;
        const isNetError = loadResult.code === -7 || loadResult.code === -100 || loadResult.code === -101 || loadResult.code === -130;

        // Blacklist proxy MITM
        if (isCertError) {
          proxyBlacklist.add(newProxy);
          logWARN('Reset', `MITM proxy! Blacklisted: ${newProxy}. (size: ${proxyBlacklist.size})`);
        }

        // Xoa proxy loi khoi warm pool (tranh dung lai)
        warmProxyPool = warmProxyPool.filter(p => p.proxy !== newProxy);

        logERR('Reset', `Proxy ${newProxy} loi [${loadResult.code}]: ${loadResult.desc}`);

        // Con retry? Tim proxy moi va thu lai
        if (loadAttempt < MAX_LOAD_RETRIES) {
          sendProgress(5, `Proxy loi, thu proxy khac (${loadAttempt + 1}/${MAX_LOAD_RETRIES})...`, 82,
            `Proxy loi: ${loadResult.desc}. Dang tim proxy thay the...`, 'warn');

          // Tim proxy moi nhanh tu pool hoac scan
          newProxy = null;
          newIP = null;

          // Thu pool truoc
          while (warmProxyPool.length > 0 && !newIP) {
            const pick = warmProxyPool.shift();
            if (proxyBlacklist.has(pick.proxy)) continue;
            const alive = await testProxyFast(pick.proxy);
            if (alive) { newProxy = pick.proxy; newIP = alive; }
          }

          // Pool het thi scan nhanh 10 proxy
          if (!newIP) {
            const proxies = [];
            for (let i = 0; i < 10; i++) {
              const p = proxyManager.getNextProxy();
              if (p && !proxyBlacklist.has(p)) proxies.push(p);
            }
            const found = await new Promise(resolve => {
              let pending = proxies.length;
              let done = false;
              if (pending === 0) resolve(null);
              for (const p of proxies) {
                testProxyFast(p).then(ip => {
                  if (done) return;
                  if (ip) { done = true; resolve({ proxy: p, ip }); }
                  else { pending--; if (pending === 0) resolve(null); }
                });
              }
            });
            if (found) { newProxy = found.proxy; newIP = found.ip; }
          }

          if (!newProxy) {
            sendProgress(7, 'THAT BAI!', 100, 'Khong con proxy nao de thu. Bypass that bai.', 'error');
            consecutiveFails++;
            isResetting = false;
            scheduleNextWarmUp();
            return { success: false, reason: 'Tat ca proxy deu loi.' };
          }

          currentProxy = newProxy;
          let cs = newProxy; try { cs = new URL(newProxy).host; } catch {}
          sendProgress(5, `Thu proxy moi: ${cs}`, 83, `Thu proxy moi: ${cs}`, 'info');
          continue; // Vong lap retry tiep
        }

        // Het retry
        sendProgress(7, 'PROXY LOI!', 100, `Da thu ${MAX_LOAD_RETRIES} proxy, tat ca deu loi.`, 'error');
        consecutiveFails++;
        isResetting = false;
        scheduleNextWarmUp();
        return { success: false, reason: `Da thu ${MAX_LOAD_RETRIES} proxy deu loi.` };
      }

      // Load thanh cong!
      loadSuccess = true;
      break;
    }

    if (!loadSuccess) {
      isResetting = false;
      return { success: false, reason: 'Load trang that bai sau nhieu lan thu.' };
    }

    // ─── Xac nhan IP thuc qua browser ────────────────────────────────────
    sendProgress(6, 'Xac nhan IP...', 92, 'Dang xac nhan IP qua browser...');
    let verifiedIP = null;
    // Thu 2 lan voi 2 API khac nhau
    const ipAPIs = [
      `(async()=>{try{const r=await fetch('https://api.ipify.org?format=json',{cache:'no-store'});const d=await r.json();return d.ip;}catch{return null;}})()`,
      `(async()=>{try{const r=await fetch('https://api64.ipify.org?format=json',{cache:'no-store'});const d=await r.json();return d.ip;}catch{return null;}})()`,
    ];
    for (const jsCode of ipAPIs) {
      if (verifiedIP) break;
      try {
        verifiedIP = await Promise.race([
          browserView.webContents.executeJavaScript(jsCode),
          new Promise(r => setTimeout(() => r(null), 4000))
        ]);
      } catch {}
    }

    if (verifiedIP) {
      finalIP = verifiedIP;
    } else {
      // Khong lay duoc IP qua browser, dung IP tu CONNECT test
      logWARN('Reset', `Khong xac nhan duoc IP qua browser. Dung IP tu test: ${finalIP}`);
    }

    // Reset thanh cong!
    consecutiveFails = 0;

    sendProgress(7, 'Hoan tat!', 100, `BYPASS OK! IP: ${finalIP || 'Khong xac dinh'}, UA: ${uaGenerator.parseUABrief(currentUA)}`, 'success');
    log('Reset', '========================================');
    log('Reset', `KET THUC RESET. IP: ${finalIP || 'Khong xac dinh'}`);
    log('Reset', '========================================');

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('status-update', {
        ua: currentUA,
        proxy: currentProxy || 'Ket noi truc tiep',
        ip: finalIP,
        proxyCount: proxyManager.getProxyCount(),
        warmCount: warmProxyPool.length,
        url: targetUrl,
      });
    }

    isResetting = false;
    return { success: true, ip: finalIP, ua: currentUA, proxy: currentProxy || 'Ket noi truc tiep' };

  } catch (err) {
    logERR('Reset', `Exception: ${err.message}`);
    isResetting = false;
    return { success: false, reason: err.message };
  }
});

// ─── App lifecycle ──────────────────────────────────────────────────────────────────

// Nut that: Electron/Chromium van co gang tao GPU disk cache du da tat cache o session.
// Tat hang loat cac cache o cap process truoc khi app khoi dong.
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disk-cache-size', '0');
app.commandLine.appendSwitch('aggressive-cache-discard');

app.whenReady().then(() => {
  log('App', 'NASP Bypass Browser dang khoi dong...');
  createWindow();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

process.on('uncaughtException', (err) => { logERR('Main', `Uncaught: ${err.message}`); });
