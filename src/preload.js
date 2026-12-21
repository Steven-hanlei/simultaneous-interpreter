'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (cb) => {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

ipcRenderer.on('ping', (_e, id) => ipcRenderer.send('pong', id));

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setApiKey: (key) => ipcRenderer.invoke('apikey:set', key),
  setSecrets: (patch) => ipcRenderer.invoke('secrets:set', patch),
  start: () => ipcRenderer.invoke('control:start'),
  pause: () => ipcRenderer.invoke('control:pause'),
  stop: () => ipcRenderer.invoke('control:stop'),
  retry: (id) => ipcRenderer.invoke('channel:retry', id),
  getState: () => ipcRenderer.invoke('state:get'),
  snapshot: () => ipcRenderer.invoke('entries:snapshot'),
  clear: () => ipcRenderer.invoke('entries:clear'),
  exportAs: (fmt) => ipcRenderer.invoke('export', fmt),
  showInFolder: (p) => ipcRenderer.invoke('shell:show', p),
  openFolder: (which) => ipcRenderer.invoke('shell:openFolder', which),
  toggleFloat: (v) => ipcRenderer.invoke('window:float', v),
  toggleProjector: (v, displayId) => ipcRenderer.invoke('window:projector', v, displayId),
  windowState: () => ipcRenderer.invoke('window:state'),
  closeSelf: () => ipcRenderer.invoke('window:closeSelf'),
  showMain: () => ipcRenderer.invoke('window:showMain'),
  fullscreenSelf: (v) => ipcRenderer.invoke('window:fullscreenSelf', v),
  resizeStart: (edge) => ipcRenderer.send('window:resizeStart', edge),
  resizeEnd: () => ipcRenderer.send('window:resizeEnd'),
  displays: () => ipcRenderer.invoke('displays:list'),
  permStatus: () => ipcRenderer.invoke('perm:status'),
  askMic: () => ipcRenderer.invoke('perm:askMic'),
  openPermSettings: (which) => ipcRenderer.invoke('perm:openSettings', which),
  selfCheck: (devices) => ipcRenderer.invoke('selfcheck:run', devices),
  sendFrame: (id, ab) => ipcRenderer.send('audio:frame', id, ab),
  deviceStatus: (id, state, msg) => ipcRenderer.send('device:status', id, state, msg || ''),
  log: (level, scope, msg) => ipcRenderer.send('log', level, scope, msg),
  minutesStatus: () => ipcRenderer.invoke('minutes:status'),
  updateState: () => ipcRenderer.invoke('update:state'),
  entState: () => ipcRenderer.invoke('ent:state'),
  entSetUrl: (url) => ipcRenderer.invoke('ent:setUrl', url),
  entLogin: () => ipcRenderer.invoke('ent:login'),
  entCancel: () => ipcRenderer.invoke('ent:cancel'),
  entLogout: () => ipcRenderer.invoke('ent:logout'),
  entRefresh: () => ipcRenderer.invoke('ent:refresh'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateSkip: () => ipcRenderer.invoke('update:skip'),
  openUrl: (url) => ipcRenderer.invoke('shell:openUrl', url),
  minutesUpdateNow: () => ipcRenderer.invoke('minutes:updateNow'),
  minutesClear: () => ipcRenderer.invoke('minutes:clear'),
  minutesExport: (fmt, withTranscript) => ipcRenderer.invoke('minutes:export', fmt, withTranscript),
  minutesTest: () => ipcRenderer.invoke('minutes:test'),
  minutesListModels: () => ipcRenderer.invoke('minutes:listModels'),
  on: {
    batch: listen('entries:batch'),
    reset: listen('entries:reset'),
    channelStatus: listen('channel:status'),
    service: listen('service:status'),
    runState: listen('run:state'),
    settings: listen('settings:changed'),
    windowState: listen('window:state'),
    metrics: listen('metrics'),
    minutesUpdate: listen('minutes:update'),
    updateState: listen('update:state'),
    entState: listen('ent:state'),
  },
});
