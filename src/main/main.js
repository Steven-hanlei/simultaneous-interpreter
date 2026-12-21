'use strict';
const { app, BrowserWindow, ipcMain, session, desktopCapturer, dialog, shell, screen, systemPreferences, safeStorage, Menu, net: electronNet, nativeImage, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { HttpsProxyAgent } = require('https-proxy-agent');

const { Logger } = require('./logger');
const { SettingsStore } = require('./settings');
const { ZoomProvider } = require('./providers/zoom');
const { VolcProvider } = require('./providers/volc');
const { YoudaoProvider } = require('./providers/youdao');
const { Channel } = require('./channel');
const { TranscriptStore } = require('./store');
const { Pipeline } = require('./pipeline');
const { runSelfCheck } = require('./selfcheck');
const Minutes = require('./minutes');
const { AppTray } = require('./tray');
const { Updater } = require('./updater');
const { MeetingWatcher } = require('./meeting-detect');
const PKG = require('../../package.json');
const { hotwordPhrases, parseGlossary } = require('../shared/lang');
const I18N = require('../shared/i18n');
const tr = (x) => I18N.tr(x);

// ---------- macOS 系统声音：14.2 以下需要开启 ScreenCaptureKit 系统声音回环 ----------
const darwin = process.platform === 'darwin' ? os.release().split('.').map(Number) : null;
const macSystemAudioSupported = !darwin || darwin[0] >= 22; // macOS 13+
/** Darwin 内核版本 → macOS 版本（Darwin 25 起对应 macOS 26） */
const macVersion = darwin ? (darwin[0] >= 25 ? [darwin[0] + 1, darwin[1]] : [darwin[0] - 9, darwin[1]]) : null;
if (darwin && (darwin[0] < 23 || (darwin[0] === 23 && darwin[1] < 2))) {
  app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride');
}
// 后台/最小化时不要降频，保证持续采集与字幕更新
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

if (!app.requestSingleInstanceLock()) { app.quit(); }

const ICON = path.join(__dirname, '..', '..', 'assets', 'icon.png');
const RENDERER = path.join(__dirname, '..', 'renderer');

let logger; let settings; let providers = {}; let store; let pipeline;
let channels = {};
let llm; let minutes;
let tray = null; let updater = null; let meetingWatcher = null; let quitting = false;
let ent = null; // 企业账号（企业微信扫码登录）
const { Enterprise } = require('./enterprise');
// 开机自启时隐藏到托盘：Windows 带 --hidden 参数；macOS 用系统记录的“登录时打开”
const startHidden = process.argv.includes('--hidden') || (process.platform === 'darwin' && (() => { try { return app.getLoginItemSettings().wasOpenedAtLogin; } catch (_) { return false; } })());
let mainWin = null; let floatWin = null; let projWin = null;
let runState = 'stopped';
const service = { asr: null, asrText: '', translate: null, translateText: '' };

function S() { return settings.get(); }

// ---------- 网络：系统代理 + 系统证书 ----------
const net = {
  fetch: (url, opts) => electronNet.fetch(url, opts), // Chromium 网络栈：自动使用系统代理与系统证书库
  async agentFor(url) {
    try {
      const p = await session.defaultSession.resolveProxy(url);
      const first = String(p || '').split(';')[0].trim();
      const m = first.match(/^(PROXY|HTTPS)\s+(.+)$/i);
      if (!m) return undefined;
      const scheme = m[1].toUpperCase() === 'HTTPS' ? 'https' : 'http';
      return new HttpsProxyAgent(`${scheme}://${m[2]}`);
    } catch (_) { return undefined; }
  },
};

function broadcast(channel, payload) {
  for (const w of [mainWin, floatWin, projWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

let napBlocker = null;
let resizeJobActive = () => false;
// 只允许打开这些网站（API 申请、更新说明）
const ALLOWED_URLS = ['https://console.volcengine.com/', 'https://ark.volcengine.com/', 'https://www.volcengine.com/', 'https://zoom.ai/', 'https://developers.zoom.us/', 'https://github.com/', 'https://ai.youdao.com/'];

function startTranslation() {
  if (runState === 'running') return runState;
  if (runState === 'stopped') store.newMeeting();
  setRunState('running');
  for (const ch of Object.values(channels)) ch.start();
  return runState;
}

function stopTranslation() {
  for (const ch of Object.values(channels)) ch.stop('stop');
  setRunState('stopped');
  return runState;
}

function showMain() {
  if (!mainWin || mainWin.isDestroyed()) createMainWindow();
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
  if (process.platform === 'darwin' && app.dock) app.dock.show();
}

function quitApp() { quitting = true; app.quit(); }

/** 开机自动启动（隐藏到托盘）。Windows 单文件版登记 exe 本身的路径 */
function applyAutoStart(on) {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  if (!app.isPackaged && !process.env.MI_FORCE_LOGIN_ITEM) return; // 开发运行时不登记
  try {
    if (process.platform === 'win32') {
      app.setLoginItemSettings({ openAtLogin: !!on, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--hidden'] });
    } else {
      app.setLoginItemSettings({ openAtLogin: !!on });
    }
    logger.info('app', `开机自动启动：${on ? '开' : '关'}`);
  } catch (e) { logger.warn('app', '设置开机自动启动失败', e.message); }
}

function setRunState(s) {
  runState = s;
  // 翻译进行中阻止系统挂起/App Nap，窗口在后台或被遮挡时也持续采集和翻译
  if (s === 'running' && napBlocker === null) napBlocker = powerSaveBlocker.start('prevent-app-suspension');
  if (s !== 'running' && napBlocker !== null) { powerSaveBlocker.stop(napBlocker); napBlocker = null; }
  if (minutes) minutes.setRunState(s);
  if (tray) tray.refresh();
  broadcast('run:state', s);
  logger.info('app', `运行状态：${s}`);
}

function currentProvider() { return providers[S().provider] || providers.volc; }

function glossaryList() { return parseGlossary(S().glossary); }

function refreshSecrets() { for (const v of settings.allSecretValues()) logger.addSecret(v); }

function vocabulary() {
  return hotwordPhrases(S().hotwords, parseGlossary(S().glossary));
}

// ---------- 初始化 ----------
function init() {
  const ud = app.getPath('userData');
  logger = new Logger(path.join(ud, 'logs'));
  settings = new SettingsStore(ud, safeStorage, logger);
  logger.includeContent = !!S().logContent;
  // 界面语言：首次运行按系统语言选择（中文系统用中文，其余用英文）
  if (!S().uiLang) settings.update({ uiLang: /^zh/i.test(app.getLocale()) ? 'zh' : 'en' });
  I18N.setLang(S().uiLang);
  refreshSecrets();
  logger.info('app', `启动 v${app.getVersion()} ${process.platform} ${process.arch} ${os.release()} Electron ${process.versions.electron}`);

  ent = new Enterprise({
    settings, net, logger, BrowserWindow, defaultUrl: PKG.enterpriseServer || '',
    onChange: (st) => {
      broadcast('ent:state', st);
      broadcast('settings:changed', S());
      if (minutes) minutes.settingsChanged();
      if (tray) tray.refresh();
    },
  });
  providers = {
    // 已登录企业账号：连公司服务器（服务器加上火山引擎密钥）；否则用自己填写的凭证
    volc: new VolcProvider({ getCreds: () => (ent && ent.active()
      ? { enterprise: { url: ent.wsUrl(), token: ent.token(), onUnauthorized: () => ent.onUnauthorized() } }
      : { apiKey: settings.getSecret('volcKey'), appId: settings.getSecret('volcAppId'), token: settings.getSecret('volcToken') }), net, logger, appVersion: app.getVersion() }),
    // 有道智云 · 实时语音翻译（已登录企业账号时经公司服务器）
    youdao: new YoudaoProvider({ getCreds: () => (ent && ent.active()
      ? { enterprise: { url: ent.url().replace(/^http/i, 'ws') + '/proxy/youdao', token: ent.token(), onUnauthorized: () => ent.onUnauthorized() } }
      : { appKey: settings.getSecret('youdaoAppKey'), appSecret: settings.getSecret('youdaoSecret') }), net, logger }),
    zoom: new ZoomProvider({ getKey: () => settings.getSecret('zoomKey'), net, logger }),
  };
  store = new TranscriptStore({ recordsDir: path.join(ud, 'records'), logger, getSettings: S });
  pipeline = new Pipeline({ store, getProvider: currentProvider, logger, getSettings: S });
  pipeline.setGlossary(S().glossary);

  for (const id of ['self', 'peer']) {
    const ch = new Channel(id, { getProvider: currentProvider, logger, getSettings: S });
    ch.vocabulary = vocabulary();
    ch.glossary = glossaryList();
    ch.on('status', (st) => broadcast('channel:status', st));
    ch.on('delta', (ev) => pipeline.onDelta(id, ev));
    ch.on('final', (ev) => pipeline.onFinal(id, ev));
    ch.on('tdelta', (ev) => pipeline.onTranslationDelta(id, ev));
    ch.on('tfinal', (ev) => pipeline.onTranslationFinal(id, ev));
    ch.on('discard', (ev) => pipeline.onDiscard(id, ev));
    ch.on('service', (s) => updateService(s));
    ch.on('sessionEnded', ({ uid }) => pipeline.finalizeSession(id, uid));
    channels[id] = ch;
  }
  pipeline.on('service', (s) => updateService(s));
  pipeline.on('metrics', (m) => broadcast('metrics', m));
  llm = new Minutes.LlmClient({
    // 已登录企业账号：经公司服务器访问方舟；否则用自己填写的方舟 Key
    getConfig: () => (ent && ent.active() ? { ...S().minutes, baseUrl: ent.llmBase(), ark: true } : S().minutes),
    getKey: () => (ent && ent.active() ? ent.token() : settings.getSecret('llmKey')), net, logger,
    // 额度用完 / 未开通时自动换模型：记录并提示
    onSwitch: (from, to, failed) => {
      const why = failed.find((f) => f.model === from);
      const note = `${from}${why ? (why.why === 'quota' ? ' 额度已用完' : why.why === 'balance' ? ' 账户余额不足' : ' 不可用') : ' 不可用'}，已自动换用 ${to}`;
      logger.info('minutes', note);
      if (minutes) { minutes.switchNote = note; minutes.emit(); }
    },
  });
  minutes = new Minutes.MinutesManager({
    store, llm, getSettings: S, hasKey: () => !!((ent && ent.active()) || settings.getSecret('llmKey')), logger, saveDir: store.recordsDir,
    onUpdate: (st) => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('minutes:update', st); },
  });
  store.on('batch', (b) => broadcast('entries:batch', b));
  store.on('reset', () => broadcast('entries:reset', []));
}

function updateService(s) {
  if (s.asr) { service.asr = s.asr; service.asrText = s.text || ''; }
  if (s.translate) { service.translate = s.translate; service.translateText = s.text || ''; }
  broadcast('service:status', { ...service });
}

// ---------- 窗口 ----------
function createMainWindow() {
  const b = S().windowBounds;
  mainWin = new BrowserWindow({
    width: (b && b.width) || 1280,
    height: (b && b.height) || 820,
    x: b && b.x, y: b && b.y,
    minWidth: 560, minHeight: 420,
    title: tr(`会议同传 v${app.getVersion()}`),
    icon: ICON,
    backgroundColor: S().theme === 'light' ? '#f5f7fa' : '#0f1419',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  mainWin.setAlwaysOnTop(!!S().alwaysOnTop);
  mainWin.loadFile(path.join(RENDERER, 'index.html'));
  mainWin.once('ready-to-show', () => { if (!startHidden || process.env.MI_DEMO || process.env.MI_E2E || process.env.MI_LAYOUT || process.env.MI_MINUTES || process.env.MI_I18N || process.env.MI_TRAY) mainWin.show(); });
  // 关闭窗口时最小化到托盘，翻译与会议提醒在后台继续
  mainWin.on('close', (e) => {
    if (quitting || !tray || !tray.tray || S().closeToTray === false) return;
    e.preventDefault();
    mainWin.hide();
    if (!S().trayHintShown) {
      settings.update({ trayHintShown: true });
      tray.notify(tr('会议同传仍在后台运行'), tr(process.platform === 'darwin' ? '点击屏幕顶部菜单栏的图标可以重新打开或退出。' : '点击屏幕右下角的托盘图标可以重新打开；右键可以退出。'));
    }
  });
  // 白屏兜底：页面加载失败或渲染进程崩溃时给出明确提示并允许重载
  mainWin.webContents.on('did-fail-load', (_e, code, desc) => {
    logger.error('ui', `页面加载失败 ${code} ${desc}`);
    showFatal(tr(`界面加载失败（${desc}）。`));
  });
  mainWin.webContents.on('render-process-gone', (_e, d) => {
    logger.error('ui', '界面进程退出', d);
    showFatal(tr(`界面进程异常退出（${d.reason}）。后台记录已保留。`));
  });
  mainWin.on('unresponsive', () => logger.warn('ui', '界面无响应'));
  mainWin.on('responsive', () => logger.info('ui', '界面恢复响应'));
  const saveBounds = () => { if (mainWin && !mainWin.isDestroyed() && !mainWin.isMaximized()) settings.update({ windowBounds: mainWin.getBounds() }); };
  mainWin.on('resized', saveBounds);
  mainWin.on('moved', saveBounds);
  mainWin.on('closed', () => {
    mainWin = null;
    for (const w of [floatWin, projWin]) if (w && !w.isDestroyed()) w.close();
  });
}

function showFatal(msg) {
  if (!mainWin || mainWin.isDestroyed()) return;
  dialog.showMessageBox(mainWin, {
    type: 'error', title: tr('会议同传'), message: msg,
    detail: tr(`日志位置：${logger.dir}`), buttons: [tr('重新加载界面'), tr('打开日志'), tr('关闭')], defaultId: 0,
  }).then(({ response }) => {
    if (response === 0 && mainWin && !mainWin.isDestroyed()) mainWin.reload();
    if (response === 1) shell.openPath(logger.dir);
  });
}

function toggleFloat(force) {
  const open = floatWin && !floatWin.isDestroyed();
  const want = force === undefined ? !open : force;
  if (!want) { if (open) floatWin.close(); return false; }
  if (open) { floatWin.show(); return true; }
  const b = floatBounds(S().float.bounds);
  floatWin = new BrowserWindow({
    ...b, frame: false, transparent: true, resizable: true, alwaysOnTop: true, skipTaskbar: true,
    // 悬浮字幕不允许最大化 / 全屏：macOS 双击可拖动区域会触发“缩放”，曾导致窗口铺满屏幕且无法关闭
    maximizable: false, fullscreenable: false, minimizable: false,
    hasShadow: false, focusable: true, minWidth: 360, minHeight: 90, icon: ICON, title: tr('悬浮字幕'),
    // macOS：用 panel 类型浮在全屏应用之上、出现在所有桌面。
    // 不能用 setVisibleOnAllWorkspaces(visibleOnFullScreen)：它会把整个应用切换成“后台辅助程序”，
    // 导致程序坞图标、菜单栏和主窗口一起消失，“强制退出”列表里也找不到（v1.5.0 及以前的问题）
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  floatWin.setAlwaysOnTop(true, 'screen-saver');
  if (process.platform === 'darwin') {
    if (app.dock) app.dock.show();
  } else {
    floatWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  // 右键菜单：关闭悬浮字幕 / 打开主界面 / 退出
  floatWin.webContents.on('context-menu', () => {
    Menu.buildFromTemplate([
      { label: tr('关闭悬浮字幕'), click: () => toggleFloat(false) },
      { label: tr('打开主界面'), click: () => showMain() },
      { type: 'separator' },
      { label: tr('退出同声传译'), click: () => quitApp() },
    ]).popup({ window: floatWin });
  });
  floatWin.loadFile(path.join(RENDERER, 'subtitle.html'), { query: { mode: 'float' } });
  let lastGood = b;
  const guard = () => {
    if (!floatWin || floatWin.isDestroyed()) return;
    if (floatWin.isFullScreen()) floatWin.setFullScreen(false);
    if (floatWin.isMaximized()) floatWin.unmaximize();
    const cur = floatWin.getBounds();
    if (floatBounds(cur) !== cur) { floatWin.setBounds(lastGood); return false; } // 异常放大：恢复到上一次正常大小
    lastGood = cur;
    return true;
  };
  const save = () => { if (guard()) settings.update({ float: { bounds: floatWin.getBounds() } }); };
  floatWin.on('resized', save); floatWin.on('moved', save);
  floatWin.on('maximize', guard); floatWin.on('enter-full-screen', () => setTimeout(guard, 0));
  floatWin.on('resize', () => { if (!resizeJobActive()) guard(); });
  floatWin.on('closed', () => { floatWin = null; broadcast('window:state', windowState()); if (tray) tray.refresh(); });
  broadcast('window:state', windowState());
  return true;
}

/** 悬浮字幕位置与大小：必须落在某个屏幕内，且高度不超过屏幕的 60%，否则恢复默认位置 */
function floatBounds(b) {
  const def = () => {
    const wa = screen.getPrimaryDisplay().workArea;
    const width = Math.min(1100, wa.width - 80);
    return { width, height: 170, x: wa.x + Math.round((wa.width - width) / 2), y: wa.y + wa.height - 200 };
  };
  if (!b || !Number.isFinite(b.width) || !Number.isFinite(b.height)) return def();
  const d = screen.getDisplayMatching(b);
  const wa = d.workArea;
  const inside = b.x + b.width > wa.x + 40 && b.x < wa.x + wa.width - 40 && b.y >= wa.y - 20 && b.y < wa.y + wa.height - 40;
  if (!inside || b.height > wa.height * 0.6 || b.width > wa.width + 2) return def();
  return b;
}

function toggleProjector(force, displayId) {
  const open = projWin && !projWin.isDestroyed();
  const want = force === undefined ? !open : force;
  if (!want) { if (open) projWin.close(); return false; }
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const chosenId = displayId != null ? displayId : S().projector.displayId;
  const target = displays.find((d) => d.id === chosenId) || displays.find((d) => d.id !== primary.id) || primary;
  if (open) { projWin.setBounds(target.bounds); return true; }
  projWin = new BrowserWindow({
    x: target.bounds.x, y: target.bounds.y, width: Math.min(target.bounds.width, 1280), height: Math.min(target.bounds.height, 720),
    backgroundColor: '#000000', title: tr('双语字幕投屏'), icon: ICON, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  projWin.loadFile(path.join(RENDERER, 'subtitle.html'), { query: { mode: 'projector' } });
  if (target.id !== primary.id) projWin.once('ready-to-show', () => projWin.setFullScreen(true));
  projWin.on('closed', () => { projWin = null; broadcast('window:state', windowState()); });
  settings.update({ projector: { displayId: target.id } });
  broadcast('window:state', windowState());
  return true;
}

function windowState() {
  return { float: !!(floatWin && !floatWin.isDestroyed()), projector: !!(projWin && !projWin.isDestroyed()), alwaysOnTop: !!S().alwaysOnTop };
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu', label: tr('会议同传') }] : []),
    { label: tr('编辑'), submenu: [{ role: 'undo', label: tr('撤销') }, { role: 'redo', label: tr('重做') }, { type: 'separator' }, { role: 'cut', label: tr('剪切') }, { role: 'copy', label: tr('复制') }, { role: 'paste', label: tr('粘贴') }, { role: 'selectAll', label: tr('全选') }] },
    { label: tr('视图'), submenu: [{ role: 'reload', label: tr('重新加载界面') }, { role: 'toggleDevTools', label: tr('开发者工具') }, { type: 'separator' }, { role: 'togglefullscreen', label: tr('全屏') }] },
    { label: tr('帮助'), submenu: [
      { label: tr('打开日志文件夹'), click: () => shell.openPath(logger.dir) },
      { label: tr('打开会议留档文件夹'), click: () => { fs.mkdirSync(store.recordsDir, { recursive: true }); shell.openPath(store.recordsDir); } },
      { label: tr(`版本 v${app.getVersion()}`), enabled: false },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- 媒体权限与系统声音 ----------
function setupMedia() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb) => {
    const url = wc.getURL();
    cb(url.startsWith('file://') && ['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen'].includes(permission));
  });
  ses.setPermissionCheckHandler((wc, permission) => {
    const url = wc ? wc.getURL() : '';
    return url.startsWith('file://') && ['media', 'display-capture', 'clipboard-sanitized-write', 'fullscreen'].includes(permission);
  });
  // getDisplayMedia → 直接授予系统声音回环（不录制、不上传画面，视频轨在界面端立即停止）
  ses.setDisplayMediaRequestHandler((_req, callback) => {
    desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        if (!sources.length) { logger.warn('audio', '无法获取屏幕源（可能缺少屏幕录制权限）'); callback({}); return; }
        callback({ video: sources[0], audio: 'loopback' });
      })
      .catch((e) => { logger.warn('audio', '获取屏幕源失败', e.message); callback({}); });
  }, { useSystemPicker: false });
}

// ---------- IPC ----------
function setupIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    macSystemAudioSupported,
    macVersion,
    electron: process.versions.electron,
    providers: Object.values(providers).map((p) => ({ id: p.id, name: p.name, endToEnd: !!p.endToEnd })),
    paths: { logs: logger.dir, records: store.recordsDir },
  }));

  ipcMain.handle('settings:get', () => ({ settings: S(), apiKeyHint: settings.apiKeyHint(), hints: settings.credentialHints() }));

  ipcMain.handle('settings:update', (_e, patch) => {
    const prev = JSON.parse(JSON.stringify(S()));
    const next = settings.update(patch);
    logger.includeContent = !!next.logContent;
    if (patch.uiLang !== undefined && patch.uiLang !== prev.uiLang) { I18N.setLang(next.uiLang); buildMenu(); }
    if (patch.glossary !== undefined || patch.hotwords !== undefined) {
      pipeline.setGlossary(next.glossary);
      const v = vocabulary(); const g = glossaryList();
      for (const ch of Object.values(channels)) { ch.vocabulary = v; ch.glossary = g; ch.updateVocabulary(v, g); }
    }
    if (patch.minutes !== undefined) minutes.settingsChanged();
    if (patch.autoStart !== undefined) applyAutoStart(next.autoStart);
    if (patch.update !== undefined && patch.update.repo !== undefined && patch.update.repo !== (prev.update || {}).repo) updater.check(false);
    if (tray) tray.refresh();
    if (patch.provider !== undefined && patch.provider !== prev.provider) {
      logger.info('settings', `切换翻译服务：${prev.provider} → ${next.provider}`);
      service.asr = null; service.translate = null; broadcast('service:status', { ...service });
      pipeline.resetMetrics();
      // 运行中切换服务：立即用新服务重建会话，已有字幕和历史记录保留
      if (runState === 'running') for (const ch of Object.values(channels)) { ch.stop('stop'); ch.start(); }
    }
    if (patch.channels) for (const id of Object.keys(channels)) channels[id].applyConfig(prev.channels[id]);
    if (patch.alwaysOnTop !== undefined && mainWin) mainWin.setAlwaysOnTop(!!next.alwaysOnTop);
    broadcast('settings:changed', next);
    broadcast('window:state', windowState());
    return next;
  });

  ipcMain.handle('apikey:set', (_e, key) => saveSecrets({ zoomKey: key }));
  // ---------- 企业账号 ----------
  ipcMain.handle('ent:state', () => ent.state());
  ipcMain.handle('ent:setUrl', (_e, url) => ent.setUrl(url));
  ipcMain.handle('ent:login', () => ent.login(mainWin));
  ipcMain.handle('ent:cancel', () => { ent.cancel(); ent.changed(); return ent.state(); });
  ipcMain.handle('ent:logout', () => ent.logout());
  ipcMain.handle('ent:refresh', () => ent.refresh());
  ipcMain.handle('secrets:set', (_e, patch) => {
    const allowed = ['zoomKey', 'volcKey', 'volcAppId', 'volcToken', 'youdaoAppKey', 'youdaoSecret', 'llmKey'];
    const clean = {};
    for (const k of allowed) if (patch && patch[k] !== undefined) clean[k] = String(patch[k] || '').trim();
    return saveSecrets(clean);
  });

  ipcMain.handle('control:start', () => startTranslation());
  ipcMain.handle('control:pause', () => {
    if (runState !== 'running') return runState;
    for (const ch of Object.values(channels)) ch.stop('pause');
    setRunState('paused');
    return runState;
  });
  ipcMain.handle('control:stop', () => stopTranslation());

  // ---------- 托盘、开机自启、更新 ----------
  ipcMain.handle('update:state', () => updater.state);
  ipcMain.handle('update:check', () => updater.check(true));
  ipcMain.handle('update:download', () => { updater.download(); return true; });
  ipcMain.handle('update:skip', () => { updater.skip(); return true; });
  ipcMain.handle('shell:openUrl', (_e, url) => {
    const ok = ALLOWED_URLS.some((p) => String(url).startsWith(p));
    if (ok) shell.openExternal(url);
    return ok;
  });
  ipcMain.handle('channel:retry', (_e, id) => { if (channels[id]) channels[id].retry(); });
  ipcMain.handle('state:get', () => ({
    runState, service, windows: windowState(), metrics: pipeline.metricsSummary(),
    channels: Object.fromEntries(Object.entries(channels).map(([k, c]) => [k, c.status])),
  }));

  ipcMain.handle('entries:snapshot', () => store.list());
  ipcMain.handle('entries:clear', () => { store.clear(); return true; });

  ipcMain.handle('export', async (_e, format) => {
    const ext = { txt: 'txt', md: 'md', csv: 'csv', json: 'json', srt: 'srt', vtt: 'vtt' }[format] || 'txt';
    const d = new Date();
    const name = `${tr('会议记录')}-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}.${ext}`;
    const r = await dialog.showSaveDialog(mainWin, { title: tr('导出双语记录'), defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, store.exportAs(format), 'utf8');
    logger.info('export', `导出 ${format}`);
    return { ok: true, path: r.filePath };
  });
  ipcMain.handle('shell:show', (_e, p) => { if (p) shell.showItemInFolder(p); });
  ipcMain.handle('shell:openFolder', (_e, which) => {
    const p = which === 'logs' ? logger.dir : store.recordsDir;
    fs.mkdirSync(p, { recursive: true });
    return shell.openPath(p);
  });

  ipcMain.handle('window:float', (_e, v) => toggleFloat(v));
  ipcMain.handle('window:projector', (_e, v, displayId) => toggleProjector(v, displayId));
  ipcMain.handle('window:state', () => windowState());
  ipcMain.handle('window:closeSelf', (e) => { const w = BrowserWindow.fromWebContents(e.sender); if (w && w !== mainWin) w.close(); });
  ipcMain.handle('window:showMain', () => { showMain(); return true; });
  ipcMain.handle('window:fullscreenSelf', (e, v) => { const w = BrowserWindow.fromWebContents(e.sender); if (w) w.setFullScreen(typeof v === 'boolean' ? v : !w.isFullScreen()); });
  // 悬浮字幕缩放：跟随鼠标位置调整窗口（透明窗口在 Windows 上没有可拖动的系统边框）
  let resizeJob = null;
  resizeJobActive = () => !!resizeJob;
  const stopResize = () => { if (resizeJob) { clearInterval(resizeJob.timer); clearTimeout(resizeJob.guard); resizeJob = null; } };
  ipcMain.on('window:resizeStart', (e, edge) => {
    stopResize();
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || w === mainWin || !/^(n|s|e|w|ne|nw|se|sw)$/.test(String(edge))) return;
    const start = w.getBounds();
    const p0 = screen.getCursorScreenPoint();
    const [minW, minH] = w.getMinimumSize();
    resizeJob = {
      timer: setInterval(() => {
        if (w.isDestroyed()) return stopResize();
        const p = screen.getCursorScreenPoint();
        const dx = p.x - p0.x; const dy = p.y - p0.y;
        let { x, y, width, height } = start;
        if (edge.includes('e')) width = Math.max(minW, start.width + dx);
        if (edge.includes('s')) height = Math.max(minH, start.height + dy);
        if (edge.includes('w')) { width = Math.max(minW, start.width - dx); x = start.x + start.width - width; }
        if (edge.includes('n')) { height = Math.max(minH, start.height - dy); y = start.y + start.height - height; }
        const maxH = Math.floor(screen.getDisplayMatching(start).workArea.height * 0.6);
        if (height > maxH) { if (edge.includes('n')) y += height - maxH; height = maxH; }
        const cur = w.getBounds();
        if (cur.x !== x || cur.y !== y || cur.width !== width || cur.height !== height) w.setBounds({ x, y, width, height });
      }, 16),
      guard: setTimeout(stopResize, 60000), // 兜底：最长 60 秒
    };
  });
  ipcMain.on('window:resizeEnd', () => {
    stopResize();
    if (floatWin && !floatWin.isDestroyed()) settings.update({ float: { bounds: floatWin.getBounds() } });
  });

  // ---------- 会议纪要（会议中每 45 秒自动更新，停止后生成最终版） ----------
  ipcMain.handle('minutes:status', () => minutes.status());
  ipcMain.handle('minutes:updateNow', () => minutes.updateNow());
  ipcMain.handle('minutes:clear', () => minutes.clear());
  ipcMain.handle('minutes:export', async (_e, format, includeTranscript) => {
    const result = minutes.result;
    if (!result) return { ok: false, text: '还没有生成纪要' };
    const entries = Minutes.meetingEntries(store).filter((x) => x.status !== 'listening');
    const d = new Date(result.info.start);
    const pad = (n) => String(n).padStart(2, '0');
    const ext = format === 'docx' ? 'docx' : 'txt';
    const name = `${I18N.getLang() === 'en' ? 'Meeting-minutes' : '会议纪要'}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
    const r = await dialog.showSaveDialog(mainWin, { title: tr('导出会议纪要'), defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: tr(ext === 'docx' ? 'Word 文档' : '文本文件'), extensions: [ext] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    try {
      const data = ext === 'docx' ? await Minutes.toDocx(result, entries, includeTranscript) : Minutes.toTxt(result, entries, includeTranscript);
      fs.writeFileSync(r.filePath, data);
      logger.info('minutes', `导出纪要 ${ext}`);
      return { ok: true, path: r.filePath };
    } catch (err) {
      logger.error('minutes', '导出失败', err && err.stack);
      return { ok: false, text: `导出失败：${err.message}${/EBUSY|EPERM/.test(err.code || '') ? '（文件可能正在被 Word 打开）' : ''}` };
    }
  });
  ipcMain.handle('minutes:test', async () => {
    try {
      if (!settings.getSecret('llmKey')) return { ok: false, text: '尚未配置纪要服务的 API Key' };
      const list = await llm.testAll();
      if (!list.length) return { ok: false, text: '尚未填写模型 ID' };
      minutes.settingsChanged();
      const okCount = list.filter((r) => r.ok).length;
      const text = list.map((r) => (r.ok ? `${r.model} 正常（${r.ms} ms）` : `${r.model} ${r.why}`)).join('；');
      return { ok: okCount > 0, text: okCount ? `${okCount}/${list.length} 个模型可用：${text}` : text, list };
    } catch (err) { return { ok: false, ...Minutes.friendlyError(err) }; }
  });
  ipcMain.handle('minutes:listModels', async () => {
    try { return { ok: true, list: await llm.listModels() }; } catch (err) { return { ok: false, text: Minutes.friendlyError(err).text }; }
  });

  ipcMain.handle('displays:list', () => {
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d, i) => ({ id: d.id, label: `${d.id === primary ? '主屏幕' : `屏幕 ${i + 1}`}（${d.size.width}×${d.size.height}）`, primary: d.id === primary }));
  });

  ipcMain.handle('perm:status', () => {
    if (process.platform !== 'darwin') return { mic: 'granted', screen: 'granted', platform: process.platform };
    return { mic: systemPreferences.getMediaAccessStatus('microphone'), screen: systemPreferences.getMediaAccessStatus('screen'), platform: 'darwin', macSystemAudioSupported };
  });
  ipcMain.handle('perm:askMic', async () => {
    if (process.platform !== 'darwin') return true;
    try { return await systemPreferences.askForMediaAccess('microphone'); } catch (_) { return false; }
  });
  ipcMain.handle('perm:openSettings', (_e, which) => {
    if (process.platform === 'darwin') {
      if (which === 'sound') return shell.openExternal('x-apple.systempreferences:com.apple.preference.sound');
      const anchor = { mic: 'Privacy_Microphone', screen: 'Privacy_ScreenCapture', audio: 'Privacy_AudioCapture' }[which] || 'Privacy_Microphone';
      return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`);
    }
    if (process.platform === 'win32') return shell.openExternal(which === 'sound' ? 'ms-settings:sound' : 'ms-settings:privacy-microphone');
    return null;
  });

  ipcMain.handle('selfcheck:run', async (_e, devices) => {
    logger.info('selfcheck', '开始自检');
    const results = await runSelfCheck({
      provider: currentProvider(), settings: S(), metrics: pipeline.metricsSummary(), systemPreferences, platform: process.platform, devices,
      channels: Object.values(channels), net, appVersion: app.getVersion(),
      pingRenderer: () => pingRenderer(),
    });
    logger.info('selfcheck', '自检完成', results.map((r) => `${r.group}/${r.name}:${r.level}`).join(' '));
    return results;
  });

  // 音频帧（ArrayBuffer，Int16 16k 单声道，约 100ms）
  ipcMain.on('audio:frame', (_e, id, ab) => {
    const ch = channels[id];
    if (ch && ab) ch.pushAudio(Buffer.from(ab));
  });
  ipcMain.on('device:status', (_e, id, state, msg) => {
    const ch = channels[id];
    if (!ch) return;
    ch.setDevice(state, msg);
    if (state === 'error') logger.warn('audio', `${ch.label}设备异常`, msg);
    else logger.info('audio', `${ch.label}设备：${state}`, msg || '');
  });
  ipcMain.on('log', (_e, level, scope, msg) => logger.write(String(level || 'INFO').toUpperCase(), `ui:${scope}`, String(msg).slice(0, 2000)));
}

function saveSecrets(patch) {
  const r = settings.setSecrets(patch);
  refreshSecrets();
  if (patch.llmKey !== undefined) minutes.settingsChanged();
  logger.info('settings', `凭证已更新：${Object.keys(patch).join(', ')}`);
  // 新凭证生效：让处于错误状态的通道重试
  if (runState === 'running') for (const ch of Object.values(channels)) if (ch.status.asr === 'error') ch.retry();
  return { ...r, hint: settings.apiKeyHint(), hints: settings.credentialHints() };
}

let pingSeq = 0;
function pingRenderer() {
  return new Promise((resolve) => {
    if (!mainWin || mainWin.isDestroyed()) return resolve(false);
    const id = ++pingSeq;
    const onPong = (_e, got) => { if (got === id) { ipcMain.removeListener('pong', onPong); resolve(true); } };
    ipcMain.on('pong', onPong);
    mainWin.webContents.send('ping', id);
    setTimeout(() => { ipcMain.removeListener('pong', onPong); resolve(false); }, 3000);
  });
}

app.on('second-instance', () => showMain());
app.on('before-quit', () => { quitting = true; });

app.whenReady().then(() => {
  init();
  setupMedia();
  setupIpc();
  buildMenu();
  if (process.platform === 'darwin' && app.dock && fs.existsSync(ICON)) app.dock.setIcon(nativeImage.createFromPath(ICON));
  createMainWindow();
  app.on('activate', () => showMain());
  setupBackground();
  // 企业账号：启动时校验登录是否仍有效（并同步姓名、部门），之后每 6 小时一次
  if (ent) { setTimeout(() => ent.refresh(), 3000); setInterval(() => ent.refresh(), 6 * 3600e3).unref(); }
  if (process.env.MI_DEMO) require('./dev-demo').run({ store, mainWin, toggleFloat, toggleProjector, logger });
  if (process.env.MI_E2E) require('./dev-demo').e2e({ store, mainWin });
  if (process.env.MI_LAYOUT) require('./dev-demo').layout({ store, mainWin, toggleFloat });
  if (process.env.MI_MINUTES) require('./dev-demo').minutesE2E({ store, mainWin });
  if (process.env.MI_I18N) require('./dev-demo').i18nCheck({ store, mainWin, toggleFloat, toggleProjector });
  if (process.env.MI_TRAY) require('./dev-demo').trayCheck({ store, mainWin });
  if (process.env.MI_CLEARMIN) require('./dev-demo').clearMinCheck({ store, mainWin });
  if (process.env.MI_PERSIST) require('./dev-demo').persistCheck({ store, mainWin });
  if (process.env.MI_SETSHOT) require('./dev-demo').settingsMinutesShot({ store, mainWin });
  if (process.env.MI_ENT) require('./dev-demo').entCheck({ store, mainWin });
  if (process.env.MI_FLOAT) require('./dev-demo').floatCheck({ store, mainWin });
  if (process.env.MI_DUAL) require('./dev-demo').dualCheck({ store, mainWin });
});

process.on('uncaughtException', (e) => { try { logger && logger.error('app', '未捕获异常', e && e.stack); } catch (_) { /* ignore */ } });
process.on('unhandledRejection', (e) => { try { logger && logger.error('app', '未处理的 Promise 异常', e && (e.stack || e.message || String(e))); } catch (_) { /* ignore */ } });

function setupBackground() {
  tray = new AppTray({
    tr, logger, getSettings: S, getRunState: () => runState, isFloatOpen: () => !!(floatWin && !floatWin.isDestroyed()),
    actions: {
      show: showMain,
      start: () => {
        if (!currentProvider().hasCredentials()) { showMain(); return; }
        startTranslation();
      },
      stop: () => stopTranslation(),
      toggleFloat: () => toggleFloat(),
      checkUpdate: async () => {
        const st = await updater.check(true);
        if (st.status === 'latest') tray.notify(tr('已是最新版本'), tr(`当前版本 v${app.getVersion()}`));
        else if (st.status === 'unconfigured') tray.notify(tr('尚未设置更新地址'), tr('请在“设置 › 常规”中填写 GitHub 仓库。'), showMain);
        else if (st.status === 'error') tray.notify(tr('检查更新失败'), tr(st.error));
        else showMain();
      },
      setAutoStart: (v) => { settings.update({ autoStart: v }); applyAutoStart(v); broadcast('settings:changed', S()); tray.refresh(); },
      setMeetingDetect: (v) => { settings.update({ meetingDetect: v }); broadcast('settings:changed', S()); tray.refresh(); },
      quit: quitApp,
    },
  });
  tray.create();

  // 开机自启：每次启动按设置重新登记（单文件版更新后 exe 路径会变化）
  if (S().autoStart) applyAutoStart(true);

  updater = new Updater({
    currentVersion: app.getVersion(), net, logger, getSettings: S,
    getRepo: () => (S().update || {}).repo || PKG.updateRepo || '',
    updateSettings: (p) => settings.update(p),
    quit: quitApp,
    onState: (st) => {
      broadcast('update:state', st);
      // 后台发现新版本：窗口不可见时用托盘通知
      if ((st.status === 'available' || st.status === 'available-no-asset') && !st.manual && (!mainWin || !mainWin.isVisible())) {
        tray.notify(tr('发现新版本'), tr(`同声传译 v${st.latest} 已发布，点击查看并更新。`), showMain);
      }
    },
  });
  updater.cleanup();
  const autoCheck = () => { if ((S().update || {}).auto !== false) updater.check(false); };
  setTimeout(autoCheck, process.env.MI_UPDATE_API ? 2000 : 15000);
  setInterval(autoCheck, 6 * 3600 * 1000);

  meetingWatcher = new MeetingWatcher({
    logger,
    isEnabled: () => S().meetingDetect !== false,
    isTranslating: () => runState === 'running',
    onMeetingStart: (apps) => {
      const names = apps.map((a) => tr(a)).join(I18N.getLang() === 'en' ? ', ' : '、');
      tray.notify(tr('检测到您正在开会'), tr(`检测到您正在开会（${names}），是否接入同声传译翻译？点击打开翻译面板。`), showMain);
    },
  });
  meetingWatcher.start();
}

app.on('window-all-closed', () => {
  // 有托盘时保持后台运行；只有真正退出时才清理
  if (!quitting && tray && tray.tray) return;
  app.quit();
});

app.on('will-quit', () => {
  for (const ch of Object.values(channels)) ch.dispose();
  if (minutes) minutes.dispose();
  if (meetingWatcher) meetingWatcher.stop();
  if (tray) tray.destroy();
});
