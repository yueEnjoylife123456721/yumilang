// YumiLang 桌面窗口（免安装版）
// 原理：本地起一个只监听 127.0.0.1 的静态服务，再用系统里已有的 Chrome / Edge / Chromium
// 以「应用模式」打开一个无地址栏的窗口 —— 不需要安装 Electron，也能得到独立桌面窗口。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IDE = path.join(ROOT, 'dist', 'yumi-ide.html');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yumi': 'text/plain; charset=utf-8',
};

if (!fs.existsSync(IDE)) {
  console.log('未找到 dist/yumi-ide.html，正在构建…');
  spawnSync(process.execPath, [path.join(ROOT, 'tools', 'build-ide.js')], { stdio: 'inherit' });
}

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  let file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!file.startsWith(ROOT)) { res.writeHead(403).end('forbidden'); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404 ' + url); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

function windowsPaths() {
  const bases = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']].filter(Boolean);
  const rels = [
    'Google\\Chrome\\Application\\chrome.exe',
    'Microsoft\\Edge\\Application\\msedge.exe',
    'Chromium\\Application\\chrome.exe',
    'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
  ];
  return bases.flatMap((b) => rels.map((r) => path.join(b, r)));
}

function candidates() {
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  }
  if (process.platform === 'win32') return windowsPaths();
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser'];
}

function findBrowser() {
  for (const c of candidates()) {
    if (c.includes(path.sep) || c.includes('\\')) {
      if (fs.existsSync(c)) return c;
    } else {
      const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', [c], { encoding: 'utf8' });
      if (which.status === 0 && which.stdout.trim()) return which.stdout.trim().split('\n')[0];
    }
  }
  return null;
}

function openFallback(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  try {
    const p = spawn(cmd, [url], { stdio: 'ignore', shell: process.platform === 'win32' });
    p.on('error', () => {
      console.log('无法自动打开浏览器，请手动复制上面的地址到浏览器。');
    });
  } catch {
    console.log('无法自动打开浏览器，请手动复制上面的地址到浏览器。');
  }
}

server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/dist/yumi-ide.html`;
  const bin = findBrowser();

  if (!bin) {
    console.log('未找到 Chrome / Edge / Chromium，已用系统默认浏览器打开。');
    console.log(`如需独立窗口，请安装 Chrome 或 Edge 后重试，或直接运行 npm run desktop（Electron 版）。`);
    console.log(`地址：${url}`);
    openFallback(url);
    return;
  }

  const profile = path.join(os.tmpdir(), 'yumilang-desktop-profile');
  const args = [
    `--app=${url}`,
    '--window-size=1380,880',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate',
  ];
  console.log(`YumiLang 桌面窗口已启动（${path.basename(bin)}）。关闭窗口即退出。`);
  const child = spawn(bin, args, { stdio: 'ignore' });
  child.on('exit', () => { server.close(); process.exit(0); });
  child.on('error', (e) => {
    console.error('启动失败：', e.message);
    console.log(`手动打开：${url}`);
    server.close();
  });
});

process.on('SIGINT', () => { server.close(); process.exit(0); });
