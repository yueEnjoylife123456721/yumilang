// YumiLang 桌面版（Electron 主进程）
const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const IDE_FILE = path.join(ROOT, 'dist', 'yumi-ide.html');
const pkg = require(path.join(ROOT, 'package.json'));

let win = null;
let pendingFile = null;

// 双击 / 命令行带入的 .yumi 文件
function findYumiArg(argv) {
  const hit = argv.slice(1).find((a) => a && /\.(yumi|yumilang)$/i.test(a));
  if (!hit) return null;
  const full = path.resolve(hit);
  return fs.existsSync(full) ? full : null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    title: `YumiLang ${pkg.version}`,
    backgroundColor: '#0e1320',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      additionalArguments: [`--yumi-version=${pkg.version}`],
    },
  });

  win.once('ready-to-show', () => win.show());

  if (fs.existsSync(IDE_FILE)) {
    win.loadFile(IDE_FILE);
  } else {
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(
      '<body style="background:#0e1320;color:#dde5f5;font-family:sans-serif;padding:40px;line-height:1.8">'
      + '<h2>缺少构建产物 dist/yumi-ide.html</h2>'
      + '<p>请先在项目目录运行：<code style="color:#43d6a5">npm run build</code>，然后重新启动桌面版。</p></body>',
    )}`);
  }

  win.webContents.on('did-finish-load', () => {
    if (pendingFile) {
      loadFileIntoEditor(pendingFile);
      pendingFile = null;
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('closed', () => { win = null; });
}

function loadFileIntoEditor(file) {
  if (!win) return;
  try {
    const content = fs.readFileSync(file, 'utf8');
    win.webContents.send('cmd', 'open-content', { name: path.basename(file), content, path: file });
  } catch (e) {
    dialog.showErrorBox('打开失败', String(e.message || e));
  }
}

function send(cmd) {
  if (win) win.webContents.send('cmd', cmd);
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '新建', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: '打开…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { type: 'separator' },
        { label: '保存', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: '导出副本…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('save-as') },
        { type: 'separator' },
        { label: '打开示例目录', click: () => shell.openPath(path.join(ROOT, 'examples')) },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', accelerator: 'CmdOrCtrl+Z', role: 'undo' },
        { label: '重做', accelerator: 'CmdOrCtrl+Shift+Z', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', accelerator: 'CmdOrCtrl+X', role: 'cut' },
        { label: '复制', accelerator: 'CmdOrCtrl+C', role: 'copy' },
        { label: '粘贴', accelerator: 'CmdOrCtrl+V', role: 'paste' },
        { label: '全选', accelerator: 'CmdOrCtrl+A', role: 'selectAll' },
      ],
    },
    {
      label: '运行',
      submenu: [
        { label: '运行', accelerator: 'F5', click: () => send('run') },
        { label: '停止', accelerator: 'Shift+F5', click: () => send('stop') },
        { type: 'separator' },
        { label: '清空输出', click: () => send('clear') },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新载入', accelerator: 'CmdOrCtrl+R', role: 'reload' },
        { label: '开发者工具', accelerator: 'F12', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '放大', accelerator: 'CmdOrCtrl+Plus', role: 'zoomIn' },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', role: 'zoomOut' },
        { label: '实际大小', accelerator: 'CmdOrCtrl+0', role: 'resetZoom' },
        { type: 'separator' },
        { label: '全屏', accelerator: 'F11', role: 'togglefullscreen' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '语法速查', accelerator: 'CmdOrCtrl+/', click: () => send('help') },
        { label: '项目主页', click: () => shell.openExternal('https://github.com/yueEnjoylife123456721/yumilang') },
        {
          label: `关于 YumiLang ${pkg.version}`,
          click: () => dialog.showMessageBox(win, {
            type: 'info',
            title: '关于 YumiLang',
            message: `YumiLang ${pkg.version}`,
            detail: '中文编程语言 · 中英符号互通 · 一套核心多端复用\n\nElectron 桌面版：本地文件读写、原生菜单、F5 运行。',
            buttons: ['好的'],
          }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle('file:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '打开 YumiLang 程序',
    defaultPath: path.join(ROOT, 'examples'),
    filters: [
      { name: 'YumiLang 程序', extensions: ['yumi', 'yumilang'] },
      { name: '文本文件', extensions: ['txt', 'md'] },
      { name: '所有文件', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  return { name: path.basename(file), content: fs.readFileSync(file, 'utf8'), path: file };
});

ipcMain.handle('file:save', async (_e, payload = {}) => {
  const r = await dialog.showSaveDialog(win, {
    title: '保存 YumiLang 程序',
    defaultPath: path.join(ROOT, payload.name || '未命名.yumi'),
    filters: [{ name: 'YumiLang 程序', extensions: ['yumi'] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, payload.content ?? '', 'utf8');
  return { name: path.basename(r.filePath), path: r.filePath };
});

ipcMain.handle('app:info', () => ({
  version: pkg.version,
  platform: process.platform,
  electron: process.versions.electron,
  root: ROOT,
}));

ipcMain.handle('app:openExternal', (_e, url) => shell.openExternal(String(url)));

app.whenReady().then(() => {
  pendingFile = findYumiArg(process.argv);
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

// macOS：从访达双击 .yumi 打开
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (win) loadFileIntoEditor(file);
  else pendingFile = file;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
