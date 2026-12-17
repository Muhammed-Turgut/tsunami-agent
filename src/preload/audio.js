const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('audioBridge', {
  onCommand: (cb) => ipcRenderer.on('audio:cmd', (_e, id, cmd, data) => cb(id, cmd, data)),
  emit: (id, type, data) => ipcRenderer.send('audio:event', id, type, data),
});
