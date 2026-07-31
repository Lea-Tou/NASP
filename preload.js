// preload.js – Bridge an toàn giữa Main và Renderer
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Điều hướng
  navigate: (url) => ipcRenderer.send('navigate', url),
  goBack: () => ipcRenderer.send('go-back'),
  goForward: () => ipcRenderer.send('go-forward'),
  reload: () => ipcRenderer.send('reload'),
  goHome: () => ipcRenderer.send('go-home'),
  stopLoad: () => ipcRenderer.send('stop-load'),

  // Reset & Bypass
  resetSession: (options) => ipcRenderer.invoke('reset-session', options),

  // Proxy
  updateProxyList: (text) => ipcRenderer.invoke('update-proxy-list', text),
  getProxyList: () => ipcRenderer.invoke('get-proxy-list'),
  fetchFreeProxies: () => ipcRenderer.invoke('fetch-free-proxies'),

  // Trạng thái
  getStatus: () => ipcRenderer.invoke('get-status'),
  checkIP: () => ipcRenderer.invoke('check-ip'),

  // Lắng nghe sự kiện từ main
  onNavigated: (callback) => ipcRenderer.on('navigated', (_, data) => callback(data)),
  onStatusUpdate: (callback) => ipcRenderer.on('status-update', (_, data) => callback(data)),
  onResetProgress: (callback) => ipcRenderer.on('reset-progress', (_, data) => callback(data)),
  onWarmupProgress: (callback) => ipcRenderer.on('warmup-progress', (_, data) => callback(data)),
  onPageError: (callback) => ipcRenderer.on('page-error', (_, data) => callback(data)),
  onLoadStart: (callback) => ipcRenderer.on('load-start', (_, data) => callback(data)),
  onLoadEnd: (callback) => ipcRenderer.on('load-end', (_, data) => callback(data)),
  onTitleUpdate: (callback) => ipcRenderer.on('title-update', (_, data) => callback(data)),

  // Xóa listener
  removeAllListeners: (channel) => ipcRenderer.removeAllListeners(channel),
});
