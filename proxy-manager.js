// proxy-manager.js – Quan ly va xoay vong proxy
'use strict';

const https = require('https');
const axios = require('axios');

let proxyList = [];
let currentIndex = 0;
let currentProxy = null;

// ─── Cau hinh nguon proxy ──────────────────────────────────────────────────────
// Nguon duoc chia thanh 3 nhom uu tien:
//   TIER_1: API dong, tra danh sach moi nhat, uu tien HTTPS/SOCKS5
//   TIER_2: GitHub repo cap nhat thuong xuyen, co HTTPS/SOCKS5
//   TIER_3: Fallback khi cac nguon tren that bai
const PROXY_SOURCES = [
  // ── TIER 1: ProxyScrape API (cap nhat real-time, nhieu loai) ──
  {
    name: 'ProxyScrape-HTTPS',
    url: 'https://api.proxyscrape.com/v3/free-proxy-list/get?request=displayproxies&protocol=https&timeout=5000&country=all&anonymity=all&format=text',
    prefix: 'https://',
    tier: 1,
  },
  {
    name: 'ProxyScrape-SOCKS5',
    url: 'https://api.proxyscrape.com/v3/free-proxy-list/get?request=displayproxies&protocol=socks5&timeout=5000&country=all&format=text',
    prefix: 'socks5://',
    tier: 1,
  },
  {
    name: 'ProxyScrape-HTTP',
    url: 'https://api.proxyscrape.com/v3/free-proxy-list/get?request=displayproxies&protocol=http&timeout=5000&country=all&anonymity=elite,anonymous&format=text',
    prefix: 'http://',
    tier: 1,
  },

  // ── TIER 2: proxifly – GitHub repo tu dong cap nhat moi 30 phut ──
  {
    name: 'Proxifly-HTTPS',
    url: 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/https/data.txt',
    prefix: 'https://',
    tier: 2,
  },
  {
    name: 'Proxifly-SOCKS5',
    url: 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks5/data.txt',
    prefix: 'socks5://',
    tier: 2,
  },

  // ── TIER 2: monosans – cap nhat ca few gio mot lan, co loc theo anonymity ──
  {
    name: 'monosans-HTTP',
    url: 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt',
    prefix: 'http://',
    tier: 2,
  },
  {
    name: 'monosans-SOCKS5',
    url: 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt',
    prefix: 'socks5://',
    tier: 2,
  },

  // ── TIER 3: Fallback ──
  {
    name: 'TheSpeedX-HTTP',
    url: 'https://raw.githubusercontent.com/TheSpeedX/SOCKS-List/master/http.txt',
    prefix: 'http://',
    tier: 3,
  },
  {
    name: 'TheSpeedX-SOCKS5',
    url: 'https://raw.githubusercontent.com/TheSpeedX/SOCKS-List/master/socks5.txt',
    prefix: 'socks5://',
    tier: 3,
  },
];

// ─── Xu ly danh sach proxy tu text ───────────────────────────────────────────
function parseProxyText(text, defaultPrefix) {
  if (!text) return [];
  return text
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 0 && !l.startsWith('#') && /^\d|^socks|^http/.test(l))
    .map(line => {
      if (
        line.startsWith('http://') || line.startsWith('https://') ||
        line.startsWith('socks5://') || line.startsWith('socks4://')
      ) return line;
      return (defaultPrefix || 'http://') + line;
    });
}

// ─── Xao tron mang (Fisher-Yates) ─────────────────────────────────────────────
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ─── Cap nhat danh sach proxy tu chuoi text (API manual) ─────────────────────
function updateProxyList(text) {
  if (!text || text.trim() === '') {
    proxyList = [];
    currentIndex = 0;
    currentProxy = null;
    return 0;
  }
  // Auto-detect prefix based on content
  proxyList = parseProxyText(text, 'http://');
  currentIndex = 0;
  return proxyList.length;
}

// ─── Lay proxy tiep theo (round-robin, uu tien HTTPS/SOCKS5 truoc) ───────────
function getNextProxy() {
  if (proxyList.length === 0) return null;
  currentProxy = proxyList[currentIndex % proxyList.length];
  currentIndex++;
  return currentProxy;
}

function getCurrentProxy() { return currentProxy; }

function getRandomProxy() {
  if (proxyList.length === 0) return null;
  currentProxy = proxyList[Math.floor(Math.random() * proxyList.length)];
  return currentProxy;
}

function getProxyCount() { return proxyList.length; }

function getProxyListText() { return proxyList.join('\n'); }

// ─── Tai proxy tu nhieu nguon, uu tien HTTPS/SOCKS5, de-duplicate ────────────
async function fetchFreeProxies() {
  const collected = { tier1: [], tier2: [], tier3: [] };

  // Chay song song toan bo nguon trong cung 1 tier
  const fetchSource = async (src) => {
    try {
      process.stdout.write(`[ProxyManager] Dang tai: ${src.name}...\n`);
      const res = await axios.get(src.url, {
        timeout: 10000,
        headers: { 'User-Agent': 'Mozilla/5.0' },
        responseType: 'text',
      });
      const raw = typeof res.data === 'string' ? res.data : '';
      const proxies = parseProxyText(raw, src.prefix);
      if (proxies.length > 0) {
        process.stdout.write(`[ProxyManager] ${src.name}: Da lay ${proxies.length} proxy.\n`);
        return proxies;
      }
    } catch (e) {
      process.stderr.write(`[ProxyManager] Loi tai ${src.name}: ${e.message}\n`);
    }
    return [];
  };

  // Tier 1: thử song song, cần ít nhất 1 nguồn thành công
  const tier1Sources = PROXY_SOURCES.filter(s => s.tier === 1);
  const tier1Results = await Promise.all(tier1Sources.map(fetchSource));
  tier1Results.forEach(r => collected.tier1.push(...r));

  // Tier 2: tải song song
  const tier2Sources = PROXY_SOURCES.filter(s => s.tier === 2);
  const tier2Results = await Promise.all(tier2Sources.map(fetchSource));
  tier2Results.forEach(r => collected.tier2.push(...r));

  // Tier 3: chỉ tải nếu vẫn còn ít proxy
  const totalSoFar = collected.tier1.length + collected.tier2.length;
  if (totalSoFar < 200) {
    const tier3Sources = PROXY_SOURCES.filter(s => s.tier === 3);
    const tier3Results = await Promise.all(tier3Sources.map(fetchSource));
    tier3Results.forEach(r => collected.tier3.push(...r));
  }

  // Gop lai, uu tien HTTPS > SOCKS5 > HTTP, roi de-duplicate
  const all = [...collected.tier1, ...collected.tier2, ...collected.tier3];
  const deduped = [...new Set(all)];

  // Sap xep: HTTPS -> SOCKS5 -> HTTP (uu tien giao thuc on dinh hon)
  const https_proxies  = deduped.filter(p => p.startsWith('https://'));
  const socks5_proxies = deduped.filter(p => p.startsWith('socks5://'));
  const http_proxies   = deduped.filter(p => p.startsWith('http://'));

  // Xao tron trong tung nhom de tranh tat ca dung cung 1 proxy
  proxyList = [
    ...shuffle(https_proxies),
    ...shuffle(socks5_proxies),
    ...shuffle(http_proxies),
  ];
  currentIndex = 0;

  process.stdout.write(
    `[ProxyManager] Tong cong: ${proxyList.length} proxy ` +
    `(HTTPS: ${https_proxies.length}, SOCKS5: ${socks5_proxies.length}, HTTP: ${http_proxies.length})\n`
  );

  return proxyList.length;
}

// ─── Kiem tra IP cong khai (khong qua proxy) ─────────────────────────────────
function checkPublicIP() {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 5000);
    const req = https.get('https://api.ipify.org?format=json', (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        clearTimeout(timeout);
        try { resolve(JSON.parse(data).ip || null); } catch { resolve(null); }
      });
    });
    req.on('error', () => { clearTimeout(timeout); resolve(null); });
  });
}

function checkIPViaProxy(proxyUrl) {
  return checkPublicIP();
}

module.exports = {
  updateProxyList,
  getNextProxy,
  getCurrentProxy,
  getRandomProxy,
  getProxyCount,
  getProxyListText,
  fetchFreeProxies,
  checkPublicIP,
  checkIPViaProxy,
};
