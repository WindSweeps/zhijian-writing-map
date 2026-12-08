'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const commands = new Set(['new', 'open', 'save', 'saveAs', 'export']);
const listeners = new Set();
const pending = [];
ipcRenderer.on('zhijian:command', (_event, command) => {
  if (!commands.has(command)) return;
  if (!listeners.size) { pending.push(command); return; }
  for (const callback of listeners) callback(command);
});

contextBridge.exposeInMainWorld('zhijianDesktop', Object.freeze({
  platform: 'darwin',
  openFolder: () => ipcRenderer.invoke('zhijian:open-folder'),
  chooseSaveFolder: () => ipcRenderer.invoke('zhijian:choose-save-folder'),
  saveFolder: (token, files) => ipcRenderer.invoke('zhijian:save-folder', token, files),
  exportArchive: (name, data) => ipcRenderer.invoke('zhijian:export-archive', name, data),
  onCommand(callback) {
    if (typeof callback !== 'function') throw new TypeError('需要菜单回调函数');
    listeners.add(callback);
    for (const command of pending.splice(0)) callback(command);
    return () => listeners.delete(callback);
  },
}));
