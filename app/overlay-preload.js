// The overlay only listens: main sends it OCR results to show in the bottom-left card.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('overlay', {
  onOcr: fn => ipcRenderer.on('ocr', (_e, msg) => fn(msg)),
});
