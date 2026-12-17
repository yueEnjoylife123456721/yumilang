// 预加载脚本：只暴露必要的桌面能力给 IDE 页面
const { contextBridge, ipcRenderer } = require('electron');

const verArg = process.argv.find((a) => a.startsWith('--yumi-version='));
const version = verArg ? verArg.split('=')[1] : '';

contextBridge.exposeInMainWorld('yumiDesktop', {
  isDesktop: true,
  version,
  openFile: () => ipcRenderer.invoke('file:open'),
  saveFile: (name, content) => ipcRenderer.invoke('file:save', { name, content }),
  info: () => ipcRenderer.invoke('app:info'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  onCommand: (handler) => {
    ipcRenderer.on('cmd', (_event, cmd, payload) => handler(cmd, payload));
  },
});
