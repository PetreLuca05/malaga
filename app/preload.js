const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('malaga', {
  state: () => ipcRenderer.invoke('state'),
  setOverlay: on => ipcRenderer.invoke('set-overlay', on),
  ocr: () => ipcRenderer.invoke('ocr'),
  copy: text => ipcRenderer.invoke('copy', text),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  saveKey: key => ipcRenderer.invoke('save-key', key),
  openScreenSettings: () => ipcRenderer.invoke('open-screen-settings'),
  update: () => ipcRenderer.invoke('update'),
  onChanged: fn => ipcRenderer.on('changed', fn),
});
