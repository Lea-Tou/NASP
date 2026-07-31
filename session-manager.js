// session-manager.js – Xóa toàn bộ dữ liệu session
'use strict';

/**
 * Hàm hỗ trợ bọc timeout cho Promise
 */
function withTimeout(promise, ms, name) {
  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Timeout (${ms}ms) khi thuc hien ${name}`));
    }, ms);
  });
  return Promise.race([
    promise.finally(() => clearTimeout(timeoutId)),
    timeoutPromise
  ]);
}

/**
 * Xóa toàn bộ dữ liệu lưu trữ của một session
 * Bao gồm: cookies, localStorage, sessionStorage, IndexedDB, WebSQL, cache, ServiceWorkers
 */
async function clearAllData(ses) {
  if (!ses) return false;

  try {
    // Xóa tất cả storage data với timeout 5s
    await withTimeout(ses.clearStorageData({
      storages: [
        'appcache',
        'cookies',
        'filesystem',
        'indexdb',
        'localstorage',
        'shadercache',
        'websql',
        'serviceworkers',
        'cachestorage',
      ],
    }), 5000, 'clearStorageData');

    // Xóa HTTP cache với timeout 5s (thường xuyên bị treo do lỗi disk Access Denied)
    try {
      await withTimeout(ses.clearCache(), 5000, 'clearCache');
    } catch (e) {
      process.stderr.write(`[SessionManager] Canh bao: loi khi clearCache: ${e.message}\n`);
    }

    // Xóa auth credentials
    try {
      await withTimeout(ses.clearAuthCache(), 3000, 'clearAuthCache');
    } catch (e) {
      // Không phải tất cả session đều hỗ trợ
    }

    // Xóa host resolver cache (DNS)
    try {
      ses.clearHostResolverCache();
    } catch (e) {}

    process.stdout.write('[SessionManager] Da xoa toan bo du lieu session\n');
    return true;
  } catch (err) {
    process.stderr.write(`[SessionManager] Loi khi xoa du lieu: ${err.message}\n`);
    return false;
  }
}

/**
 * Xóa chỉ cookies của session
 */
async function clearCookies(ses) {
  if (!ses) return false;
  try {
    await withTimeout(ses.clearStorageData({ storages: ['cookies'] }), 5000, 'clearCookies(storage)');
    await withTimeout(ses.cookies.flushStore(), 3000, 'flushCookies');
    return true;
  } catch (err) {
    process.stderr.write(`[SessionManager] Loi khi xoa cookies: ${err.message}\n`);
    return false;
  }
}

/**
 * Xóa chỉ localStorage và sessionStorage
 */
async function clearLocalStorage(ses) {
  if (!ses) return false;
  try {
    await withTimeout(ses.clearStorageData({ storages: ['localstorage'] }), 5000, 'clearLocalStorage');
    return true;
  } catch (err) {
    process.stderr.write(`[SessionManager] Loi khi xoa localStorage: ${err.message}\n`);
    return false;
  }
}

/**
 * Xóa IndexedDB
 */
async function clearIndexedDB(ses) {
  if (!ses) return false;
  try {
    await withTimeout(ses.clearStorageData({ storages: ['indexdb'] }), 5000, 'clearIndexedDB');
    return true;
  } catch (err) {
    process.stderr.write(`[SessionManager] Loi khi xoa IndexedDB: ${err.message}\n`);
    return false;
  }
}

/**
 * Lấy tất cả cookies hiện tại của session
 */
async function listCookies(ses) {
  if (!ses) return [];
  try {
    return await ses.cookies.get({});
  } catch {
    return [];
  }
}

module.exports = {
  clearAllData,
  clearCookies,
  clearLocalStorage,
  clearIndexedDB,
  listCookies,
};
