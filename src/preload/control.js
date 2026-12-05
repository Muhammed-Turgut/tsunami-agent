const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('agentRoom', {
  listSites: () => ipcRenderer.invoke('sites:list'),
  setMode: (mode) => ipcRenderer.invoke('mode:set', mode),
  show: (id) => ipcRenderer.invoke('web:show', id),
  reload: (id) => ipcRenderer.invoke('web:reload', id),
  send: (ids, text) => ipcRenderer.invoke('web:send', ids, text),
  relay: (fromId, ids) => ipcRenderer.invoke('web:relay', fromId, ids),
  setTargets: (ids) => ipcRenderer.invoke('targets:set', ids),
  setOpacity: (value) => ipcRenderer.invoke('opacity:set', value),
  getRoom: () => ipcRenderer.invoke('room:get'),
  onRoom: (cb) => ipcRenderer.on('room:update', (_e, view) => cb(view)),
  postRoom: (text, to, attachmentIds) => ipcRenderer.invoke('room:post', text, to, attachmentIds),
  // Dropped / pasted File objects: sent as a path when they have one, as bytes otherwise (pasted images).
  attachFiles: async (files) => {
    const items = [];
    for (const f of files) {
      const p = webUtils?.getPathForFile ? webUtils.getPathForFile(f) : '';
      items.push(p ? { path: p } : { name: f.name || 'yapistirilan.png', data: new Uint8Array(await f.arrayBuffer()) });
    }
    return ipcRenderer.invoke('att:add', items);
  },
  attachPick: () => ipcRenderer.invoke('att:pick'),
  attachPreview: (id) => ipcRenderer.invoke('att:preview', id),
  kick: (agentId) => ipcRenderer.invoke('room:kick', agentId),
  invite: (client) => ipcRenderer.invoke('setup:invite', client),
  nudge: (agentId) => ipcRenderer.invoke('setup:nudge', agentId),
  install: (client) => ipcRenderer.invoke('setup:install', client),
  windowControl: (action) => ipcRenderer.invoke('win:control', action),
  historySessions: () => ipcRenderer.invoke('history:sessions'),
  historySession: (id) => ipcRenderer.invoke('history:session', id),
  historySearch: (q) => ipcRenderer.invoke('history:search', q),
  historyThread: (id) => ipcRenderer.invoke('history:thread', id),
  historyStats: () => ipcRenderer.invoke('history:stats'),
  wsState: () => ipcRenderer.invoke('ws:state'),
  wsOpen: () => ipcRenderer.invoke('ws:open'),
  wsClose: (file) => ipcRenderer.invoke('ws:close', file),
  wsRead: (file) => ipcRenderer.invoke('ws:read', file),
  wsApply: (id) => ipcRenderer.invoke('ws:apply', id),
  wsReject: (id) => ipcRenderer.invoke('ws:reject', id),
  onWs: (cb) => ipcRenderer.on('ws:update', (_e, state) => cb(state)),
  historyContext: (id, last) => ipcRenderer.invoke('history:context', id, last),
  historyExport: (markdown, name) => ipcRenderer.invoke('history:export', markdown, name),
  historyResume: (markdown, to, sessionId) => ipcRenderer.invoke('history:resume', markdown, to, sessionId),
  onHistory: (cb) => ipcRenderer.on('history:changed', () => cb()),
  onFrame: (cb) => ipcRenderer.on('frame:colors', (_e, colors) => cb(colors)),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setCovered: (covered) => ipcRenderer.invoke('view:covered', covered),
  openSettingsWindow: (focus) => ipcRenderer.invoke('settings:openWindow', focus || ''),
  onSettingsWindow: (cb) => ipcRenderer.on('settings:window', (_e, open) => cb(open)),
  onSettingsFocus: (cb) => ipcRenderer.on('settings:focus', (_e, client) => cb(client)),
  setSides: (left, right) => ipcRenderer.invoke('layout:sides', left, right),
  listLogos: () => ipcRenderer.invoke('logos:list'),
  openDataFolder: () => ipcRenderer.invoke('settings:openFolder'),
  onSettings: (cb) => ipcRenderer.on('settings:changed', (_e, s) => cb(s)),
  onOpacity: (cb) => ipcRenderer.on('opacity:changed', (_e, value) => cb(value)),
  voice: {
    getState: () => ipcRenderer.invoke('voice:state'),
    setEnabled: (enabled) => ipcRenderer.invoke('voice:setEnabled', !!enabled),
    stop: () => ipcRenderer.invoke('voice:stop'),
    skip: () => ipcRenderer.invoke('voice:skip'),
    options: (clients) => ipcRenderer.invoke('voice:options', clients || []),
    preview: (client, name, extra) => ipcRenderer.invoke('voice:preview', client, name, extra || null),
    setVoice: (client, patch) => ipcRenderer.invoke('voice:setVoice', client, patch),
  },
  onVoice: (cb) => ipcRenderer.on('voice:state', (_e, state) => cb(state)),
});
