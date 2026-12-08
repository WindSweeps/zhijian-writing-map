'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, session, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createFolderStore } = require('./files.cjs');

const APP_URL = 'app://workspace/';
const folders = createFolderStore();
const windows = new Set();
const contentPolicy = [
  "default-src 'self'",
  // Next's static bootstrap uses inline scripts; Markdown raw HTML is disabled.
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

app.setName('枝间');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

function trustedAppURL(value) {
  try { const url = new URL(value); return url.protocol === 'app:' && url.hostname === 'workspace' && !url.port && !url.username && !url.password; }
  catch { return false; }
}

function trustedSender(event) {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || !windows.has(window) || event.senderFrame !== event.sender.mainFrame || !trustedAppURL(event.senderFrame.url)) throw new Error('拒绝非工作区来源的文件访问');
  return window;
}

async function chooseFolder(event, saving) {
  const window = trustedSender(event);
  const result = await dialog.showOpenDialog(window, {
    title: saving ? '选择保存工程的文件夹' : '打开工程文件夹',
    message: saving ? '工程将保存为 workspace.json、Markdown、PDF 和资源文件。请为工程选择专用文件夹。' : '选择包含 workspace.json 或 Markdown / PDF 的工程文件夹。',
    buttonLabel: saving ? '保存到这里' : '打开工程',
    properties: ['openDirectory', ...(saving ? ['createDirectory'] : [])],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  trustedSender(event);
  const selection = await folders.authorize(event.sender.id, result.filePaths[0]);
  if (saving) return { ...selection, hasFiles: await folders.hasFiles(event.sender.id, selection.token) };
  return { ...selection, files: await folders.read(event.sender.id, selection.token) };
}

ipcMain.handle('zhijian:open-folder', (event) => chooseFolder(event, false));
ipcMain.handle('zhijian:choose-save-folder', (event) => chooseFolder(event, true));
ipcMain.handle('zhijian:save-folder', async (event, token, files) => {
  trustedSender(event);
  await folders.save(event.sender.id, token, files);
});
ipcMain.handle('zhijian:export-archive', async (event, name, data) => {
  const window = trustedSender(event);
  if (typeof name !== 'string' || !(data instanceof Uint8Array)) throw new Error('ZIP 导出数据格式错误');
  const filename = path.basename(name).replace(/[\\\x00-\x1f:*?"<>|]/g, '-') || 'workspace.zip';
  const result = await dialog.showSaveDialog(window, {
    title: '导出工程 ZIP', buttonLabel: '导出',
    defaultPath: path.join(app.getPath('downloads'), /\.zip$/i.test(filename) ? filename : `${filename}.zip`),
    filters: [{ name: 'ZIP 工程压缩包', extensions: ['zip'] }],
    properties: ['showOverwriteConfirmation', 'createDirectory'],
  });
  if (result.canceled || !result.filePath) return false;
  trustedSender(event);
  await folders.exportArchive(event.sender.id, result.filePath, data);
  return true;
});

function command(name) {
  let window = BrowserWindow.getFocusedWindow();
  if (!window || !windows.has(window)) window = [...windows][0];
  if (!window && ['new', 'open'].includes(name)) {
    window = createWindow();
    window.webContents.once('did-finish-load', () => window.webContents.send('zhijian:command', name));
    return;
  }
  if (window && !window.isDestroyed()) { window.show(); window.webContents.send('zhijian:command', name); }
}

function installMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '枝间', submenu: [{ role: 'about', label: '关于枝间' }, { type: 'separator' }, { role: 'services', label: '服务' }, { type: 'separator' }, { role: 'hide', label: '隐藏枝间' }, { role: 'hideOthers', label: '隐藏其他' }, { role: 'unhide', label: '全部显示' }, { type: 'separator' }, { role: 'quit', label: '退出枝间' }] },
    { label: '文件', submenu: [
      { label: '新建工程', accelerator: 'CmdOrCtrl+N', click: () => command('new') },
      { label: '打开工程文件夹…', accelerator: 'CmdOrCtrl+O', click: () => command('open') },
      { type: 'separator' },
      { label: '保存工程', accelerator: 'CmdOrCtrl+S', click: () => command('save') },
      { label: '工程另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: () => command('saveAs') },
      { label: '导出 ZIP…', accelerator: 'CmdOrCtrl+Shift+E', click: () => command('export') },
      { type: 'separator' }, { role: 'close', label: '关闭窗口' },
    ] },
    { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'pasteAndMatchStyle', label: '粘贴并匹配样式' }, { role: 'selectAll', label: '全选' }] },
    { label: '显示', submenu: [{ role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { type: 'separator' }, { role: 'togglefullscreen', label: '全屏' }, ...(!app.isPackaged ? [{ role: 'toggleDevTools' }] : [])] },
    { label: '窗口', submenu: [{ role: 'minimize', label: '最小化' }, { role: 'zoom', label: '缩放' }, { type: 'separator' }, { role: 'front', label: '前置全部窗口' }] },
  ]));
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440, height: 940, minWidth: 740, minHeight: 600,
    title: '枝间', backgroundColor: '#edf2f4', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, spellcheck: true,
      navigateOnDragDrop: false,
    },
  });
  windows.add(window);
  window.once('ready-to-show', () => window.show());
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-redirect', (event) => event.preventDefault());
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    // External links open in the user's browser, never in a privileged app view.
    try {
      const target = new URL(url);
      if (['https:', 'http:'].includes(target.protocol) && !target.username && !target.password) {
        void shell.openExternal(target.href).catch(() => dialog.showErrorBox('无法打开链接', '请检查系统默认浏览器设置。'));
      } else if (target.protocol === 'blob:' && target.pathname.startsWith(APP_URL)) {
        // PDF's “单独打开” becomes an explicit save/download; blob documents are
        // never allowed to create a window with the workspace preload bridge.
        window.webContents.downloadURL(url.split('#')[0]);
      }
    } catch { /* Invalid or disallowed URLs do not leave the workspace. */ }
    return { action: 'deny' };
  });
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', title: '有未保存的修改', message: '关闭前要保留工作区中的修改吗？',
      detail: '选择“继续编辑”，然后保存工程。关闭而不保存会丢失本次尚未保存的修改。',
      buttons: ['继续编辑', '关闭而不保存'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice === 1) event.preventDefault();
  });
  const owner = window.webContents.id;
  window.on('closed', () => { folders.revokeOwner(owner); windows.delete(window); });
  void window.loadURL(APP_URL).catch((error) => dialog.showErrorBox('无法打开枝间', error.message));
  return window;
}

app.whenReady().then(async () => {
  const bundledRoot = path.join(app.getAppPath(), 'out');
  protocol.handle('app', async (request) => {
    try {
      if (!trustedAppURL(request.url) || !['GET', 'HEAD'].includes(request.method)) return new Response('Forbidden', { status: 403 });
      const url = new URL(request.url);
      const decoded = decodeURIComponent(url.pathname);
      if (decoded.includes('\\') || decoded.includes('\0') || decoded.split('/').includes('..')) return new Response('Forbidden', { status: 403 });
      let requested = path.resolve(bundledRoot, `.${decoded}`);
      const relative = path.relative(bundledRoot, requested);
      if (relative.startsWith('..') || path.isAbsolute(relative)) return new Response('Forbidden', { status: 403 });
      const info = await fs.stat(requested);
      if (info.isDirectory()) requested = path.join(requested, 'index.html');
      const response = await net.fetch(pathToFileURL(requested).toString());
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', contentPolicy);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers });
    } catch { return new Response('Not found', { status: 404 }); }
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on('will-download', (_event, item) => {
    // Electron displays its native Save dialog when no destination is forced.
    item.setSaveDialogOptions({ title: '保存导出文件', buttonLabel: '保存' });
  });
  installMenu();
  createWindow();
  app.on('activate', () => { if (!windows.size) createWindow(); });
}).catch((error) => { dialog.showErrorBox('枝间启动失败', error.message); app.quit(); });

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
