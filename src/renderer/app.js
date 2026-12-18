'use strict';
/* 主窗口逻辑 */
(function () {
  const api = window.api;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const MODES = [
    { value: 'zh-ja|auto', label: '中日自动（中文 ⇄ 日语）' },
    { value: 'zh-en|auto', label: '中英自动（中文 ⇄ 英语）' },
    { value: 'zh-ko|auto', label: '中韩自动（中文 ⇄ 韩语）' },
    { value: 'zh-ja|zh>ja', label: '手动：中文 → 日语' },
    { value: 'zh-ja|ja>zh', label: '手动：日语 → 中文' },
    { value: 'zh-en|zh>en', label: '手动：中文 → 英语' },
    { value: 'zh-en|en>zh', label: '手动：英语 → 中文' },
    { value: 'zh-ko|zh>ko', label: '手动：中文 → 韩语' },
    { value: 'zh-ko|ko>zh', label: '手动：韩语 → 中文' },
  ];
  const ASR_TEXT = { off: '未开始', connecting: '连接中', ready: '识别中', reconnecting: '重连中', dormant: '省流待机', error: '错误', paused: '已暂停' };

  const state = {
    info: null, settings: null, runState: 'stopped',
    entries: new Map(), nodes: new Map(), order: [],
    devices: [], status: {}, service: {}, windows: {},
    keyHint: '', hints: {}, perm: null, captureRetry: {}, metrics: null, permHint: {},
  };
  const captures = {};

  // ---------- 工具 ----------
  let toastTimer;
  function toast(msg, ms = 3200) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }
  function S() { return state.settings; }
  async function patch(p) { state.settings = await api.updateSettings(p); return state.settings; }
  function chPatch(id, p) { return patch({ channels: { [id]: p } }); }

  // ---------- 启动 ----------
  async function boot() {
    state.info = await api.info();
    const s = await api.getSettings();
    state.settings = s.settings; state.keyHint = s.apiKeyHint; state.hints = s.hints || {};
    const st = await api.getState();
    state.runState = st.runState; state.service = st.service; state.windows = st.windows; state.status = st.channels; state.metrics = st.metrics;
    // 界面语言：右上角切换，整个界面（含后台状态、自检结果）随之切换
    const langSel = $('#uiLang');
    langSel.innerHTML = window.I18N.LANGS.map((l) => `<option value="${l.id}">${l.name}</option>`).join('');
    langSel.value = S().uiLang || 'zh';
    window.I18nDom.start(langSel.value);
    langSel.onchange = async () => { await patch({ uiLang: langSel.value }); window.I18nDom.apply(langSel.value); applyLayout(); };
    $('#ver').textContent = `v${state.info.version}`;
    if (document.fonts) document.fonts.ready.then(() => fitToolbar());
    document.title = `会议同传 v${state.info.version}`;
    renderProvider(); renderMetrics();
    applyTheme(); applyFont(); applyLayout();
    $('#tgHistory').checked = !!S().historyMode;
    $('#tgSave').checked = !!S().saveMode;
    $('#stHistory').hidden = !S().historyMode;
    setupChannels();
    await ensurePermissions();
    await refreshDevices(false);
    const list = await api.snapshot();
    for (const e of list) upsert(e);
    flushRender(true);
    bindEvents();
    renderRunState(); renderService(); renderWindows(); renderBanners();
    for (const id of ['self', 'peer']) if (state.status[id]) renderChannelStatus(state.status[id]);
    $('#boot').remove();
    if (state.runState !== 'stopped') syncCaptures();
  }

  // ---------- 权限 ----------
  async function ensurePermissions() {
    state.perm = await api.permStatus();
    if (state.info.platform === 'darwin' && state.perm.mic !== 'granted') {
      await api.askMic();
      state.perm = await api.permStatus();
    }
    await probeMic();
  }

  /** 请求一次麦克风：拿到设备名称，同时记录失败原因（权限被拒 / 没有设备 / 被占用） */
  async function probeMic() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      state.micError = null;
    } catch (e) {
      state.micError = e.name || 'Error';
      api.log('warn', 'perm', `mic probe ${e.name}: ${e.message}`);
    }
  }

  /** 设备相关的提示：蓝牙耳机麦克风、旧版 macOS 的系统声音 */
  function renderDevHint(id) {
    const card = $(`.channel[data-ch="${id}"]`);
    const box = card && $('.dev-hint', card);
    if (!box) return;
    const c = S().channels[id];
    let text = '';
    if (c.deviceId === 'system') {
      const v = state.info.macVersion;
      if (v && (v[0] < 14 || (v[0] === 14 && v[1] < 2))) text = `当前 macOS ${v.join('.')}：系统声音采集需要 macOS 14.2 及以上才稳定。若“对方”无声，请升级 macOS，或改用会议软件的音频输出到虚拟声卡。`;
    } else {
      const d = state.devices.find((x) => x.deviceId === c.deviceId) || (c.deviceId === 'default' ? state.devices.find((x) => x.deviceId === 'default') : null);
      if (d && /airpods|bluetooth|蓝牙|hands-?free|免提|headset|beats|bose|wh-1000|buds/i.test(d.label)) {
        text = '正在使用蓝牙耳机的麦克风：系统会把耳机切换到通话模式，耳机音质明显变差，识别准确率也会下降。建议用电脑自带麦克风或 USB 麦克风收音，蓝牙耳机只用来听。';
      }
    }
    box.textContent = text; box.hidden = !text;
  }

  /** 我方没有可用麦克风时，说明原因和处理办法 */
  function renderMicGuide() {
    const box = $('.channel[data-ch="self"] .mic-guide');
    if (!box) return;
    const mac = state.info.platform === 'darwin';
    const noLabels = state.devices.length > 0 && state.devices.every((d) => !d.label);
    let text = ''; let btn = null;
    if (state.micError === 'NotAllowedError' || state.micError === 'SecurityError' || (noLabels && state.micError)) {
      text = mac
        ? '没有麦克风权限：打开“系统设置 › 隐私与安全性 › 麦克风”，勾选“会议同传”，然后重启本软件。'
        : 'Windows 没有允许本软件使用麦克风：打开“设置 › 隐私和安全性 › 麦克风”，开启“麦克风访问权限”和“允许桌面应用访问你的麦克风”，然后点“重新检测”。';
      btn = ['打开麦克风权限设置', () => api.openPermSettings('mic')];
    } else if (!state.devices.length || state.micError === 'NotFoundError') {
      text = mac
        ? '没有检测到麦克风：请连接耳麦或 USB 麦克风，并在“系统设置 › 声音 › 输入”中确认能看到它。会议室信锐设备需先打开信锐客户端，虚拟麦克风才会出现。'
        : '没有检测到麦克风：请插上耳麦或 USB 麦克风，并在“设置 › 系统 › 声音 › 输入”中确认麦克风没有被禁用。会议室信锐设备需先打开信锐客户端，虚拟麦克风才会出现。';
      btn = ['打开声音设置', () => api.openPermSettings('sound')];
    } else if (state.micError === 'NotReadableError') {
      text = '麦克风被其他程序独占或驱动异常：关闭占用麦克风的程序（如录音软件），或重新插拔后点“重新检测”。';
    }
    box.textContent = '';
    box.hidden = !text;
    if (!text) return;
    const p = document.createElement('div'); p.textContent = text; box.appendChild(p);
    const row = document.createElement('div'); row.className = 'mic-guide-btns';
    if (btn) { const b = document.createElement('button'); b.className = 'btn small'; b.textContent = btn[0]; b.onclick = btn[1]; row.appendChild(b); }
    const r = document.createElement('button'); r.className = 'btn small'; r.textContent = '重新检测';
    r.onclick = async () => { r.disabled = true; await refreshDevices(true, true); r.disabled = false; };
    row.appendChild(r); box.appendChild(row);
  }

  // ---------- 服务 ----------
  function providerInfo() { return state.info.providers.find((p) => p.id === S().provider) || state.info.providers[0]; }
  function renderProvider() {
    const e = state.ent;
    $('#stProvider').textContent = e && e.loggedIn && S().provider !== 'zoom' ? `${providerInfo().name} · 企业账号：${(e.user && e.user.name) || ''}` : providerInfo().name;
    for (const id of ['self', 'peer']) renderModeHint(id);
  }
  function renderModeHint(id) {
    const card = $(`.channel[data-ch="${id}"]`);
    if (!card) return;
    const c = S().channels[id];
    const h = $('.mode-hint', card);
    let text = '';
    if (S().provider === 'volc' && (c.direction || 'auto') === 'auto' && c.pair !== 'zh-en') {
      text = '火山同传不支持中日/中韩自动切换：将同时运行两个方向（费用约 2 倍）。若这一路只说一种语言，建议选手动方向。';
    } else if (S().provider === 'youdao' && (c.direction || 'auto') === 'auto') {
      const [a, b] = c.pair.split('-'); const N = { zh: '中', ja: '日', ko: '韩', en: '英' };
      text = c.pair === 'zh-en' ? '有道中英自动：同时运行两个方向（费用约 2 倍）。若这一路只说一种语言，建议选手动方向。'
        : `有道不支持中日/中韩自动识别：这一路按 ${id === 'peer' ? `${N[b]}→${N[a]}` : `${N[a]}→${N[b]}`} 翻译。如需其他方向，请选手动方向。`;
    }
    h.textContent = text; h.hidden = !text;
  }
  function renderMetrics() {
    const m = state.metrics; const el = $('#stLatency');
    if (!m || !m.translation || !m.translation.n) { el.textContent = ''; return; }
    const f = (x) => (x == null ? '—' : `${(x / 1000).toFixed(1)}s`);
    el.textContent = `延迟：首字 ${f(m.firstText.p50)} · 说完→译文 ${f(m.translation.p50)}`;
    el.className = `st ${m.translation.p50 > 4000 ? 'warn' : 'ok'}`;
  }

  // ---------- 设备 ----------
  async function refreshDevices(announce, reprobe) {
    let list = [];
    try { list = await window.Audio2.listInputs(); } catch (e) { list = []; }
    // 没有设备或拿不到设备名称：重新请求一次麦克风（用户可能刚在系统设置里打开了权限）
    if (reprobe || !list.length || list.every((d) => !d.label)) {
      await probeMic();
      try { list = await window.Audio2.listInputs(); } catch (e) { list = []; }
    }
    state.devices = list;
    for (const id of ['self', 'peer']) { fillDeviceSelect(id); renderDevHint(id); }
    renderMicGuide();
    if (announce) toast(state.devices.length ? `已刷新，检测到 ${state.devices.length} 个音频输入设备` : '仍未检测到麦克风，请按卡片上的提示处理');
  }

  function deviceLabel(d) {
    const kind = window.Audio2.classifyDevice(d);
    const tag = kind === 'room' ? '［会议室虚拟麦克风］' : kind === 'virtual' ? '［虚拟设备］' : '［麦克风］';
    let name = d.label || '未命名设备（未授予权限）';
    if (d.deviceId === 'default') name = name.replace(/^Default - |^默认 - /, '') + '（系统默认）';
    return `${tag} ${name}`;
  }

  function fillDeviceSelect(id) {
    const sel = $(`.channel[data-ch="${id}"] .ch-device`);
    const cfg = S().channels[id];
    sel.innerHTML = '';
    const sys = document.createElement('option');
    sys.value = 'system';
    const sysOk = state.info.platform !== 'darwin' || state.info.macSystemAudioSupported;
    sys.textContent = sysOk ? '［系统声音］电脑播放的声音（会议软件 / 网页 / 视频）' : '［系统声音］需要 macOS 13 或以上';
    sys.disabled = !sysOk;
    const groupSys = document.createElement('optgroup'); groupSys.label = '系统输出'; groupSys.appendChild(sys);
    const groupIn = document.createElement('optgroup'); groupIn.label = '输入设备';
    for (const d of state.devices) {
      const o = document.createElement('option');
      o.value = d.deviceId; o.textContent = deviceLabel(d);
      groupIn.appendChild(o);
    }
    if (!state.devices.length) {
      const none = document.createElement('option');
      none.value = '__none__'; none.disabled = true;
      none.textContent = '（未检测到麦克风，见下方提示）';
      groupIn.appendChild(none);
    }
    if (id === 'peer') { sel.appendChild(groupSys); sel.appendChild(groupIn); } else { sel.appendChild(groupIn); sel.appendChild(groupSys); }
    if (id === 'self' && !state.devices.length && cfg.deviceId !== 'system') { sel.value = '__none__'; return; }
    // 选中项：优先按 deviceId，其次按名称（设备重新插拔后 id 可能变化）
    let value = cfg.deviceId;
    const exists = value === 'system' || state.devices.some((d) => d.deviceId === value);
    if (!exists) {
      const byLabel = cfg.deviceLabel && state.devices.find((d) => deviceLabel(d) === cfg.deviceLabel);
      if (byLabel) value = byLabel.deviceId;
      else if (id === 'peer') value = sysOk ? 'system' : (state.devices[0] && state.devices[0].deviceId);
      else {
        // 我方默认选真实麦克风，避免选到虚拟设备或系统声音
        const mic = state.devices.find((d) => d.deviceId === 'default') || state.devices.find((d) => window.Audio2.classifyDevice(d) === 'mic') || state.devices[0];
        value = mic ? mic.deviceId : 'default';
      }
      if (value && value !== cfg.deviceId) chPatch(id, { deviceId: value, deviceLabel: labelOf(value) });
    }
    sel.value = value;
  }

  function labelOf(deviceId) {
    if (deviceId === 'system') return '系统声音';
    const d = state.devices.find((x) => x.deviceId === deviceId);
    return d ? deviceLabel(d) : '';
  }

  // ---------- 通道 ----------
  function setupChannels() {
    for (const id of ['self', 'peer']) {
      const card = $(`.channel[data-ch="${id}"]`);
      const mode = $('.ch-mode', card);
      mode.innerHTML = MODES.map((m) => `<option value="${m.value}">${m.label}</option>`).join('');
      const cfg = S().channels[id];
      mode.value = `${cfg.pair}|${cfg.direction || 'auto'}`;
      $('.ch-enabled', card).checked = !!cfg.enabled;
      card.classList.toggle('disabled', !cfg.enabled);
      mode.addEventListener('change', async () => {
        const [pair, direction] = mode.value.split('|');
        await chPatch(id, { pair, direction });
        renderModeHint(id);
        toast(`${id === 'self' ? '我方' : '对方'}已切换为：${MODES.find((m) => m.value === mode.value).label}`);
      });
      $('.ch-enabled', card).addEventListener('change', async (e) => {
        await chPatch(id, { enabled: e.target.checked });
        card.classList.toggle('disabled', !e.target.checked);
        syncCaptures();
      });
      $('.ch-device', card).addEventListener('change', async (e) => {
        await chPatch(id, { deviceId: e.target.value, deviceLabel: labelOf(e.target.value) });
        renderDevHint(id);
        if (captures[id] && captures[id].active || state.runState !== 'stopped') restartCapture(id);
      });
      $('.ch-refresh', card).addEventListener('click', async () => {
        await refreshDevices(true, true);
        if (state.runState !== 'stopped') restartCapture(id);
      });
      $('.ch-retry', card).addEventListener('click', () => { api.retry(id); restartCaptureIfError(id); });
      captures[id] = new window.Audio2.Capture(id, {
        onFrame: (ab, rms) => { api.sendFrame(id, ab); levelOf[id] = rms; },
        onStatus: (st, msg, perm) => { state.permHint[id] = st === 'error' ? perm || null : null; api.deviceStatus(id, st, msg); if (st === 'open') renderDevHint(id); },
        onEnded: () => scheduleCaptureRetry(id),
      });
    }
  }
  const levelOf = {};

  function wantCapture(id) {
    return state.runState !== 'stopped' && S().channels[id].enabled;
  }

  // 串行化，避免多个事件同时触发导致设备被重复打开
  let syncChain = Promise.resolve();
  function syncCaptures() {
    syncChain = syncChain.then(doSyncCaptures).catch((e) => api.log('error', 'audio', String(e && e.stack || e)));
    return syncChain;
  }
  async function doSyncCaptures() {
    for (const id of ['self', 'peer']) {
      const c = captures[id];
      if (wantCapture(id)) {
        if (!c.active || c.deviceId !== S().channels[id].deviceId) await restartCapture(id);
      } else if (c.active || c.deviceId) {
        c.deviceId = null;
        await c.stop();
      }
    }
  }

  async function restartCapture(id) {
    clearTimeout(state.captureRetry[id] && state.captureRetry[id].timer);
    if (!wantCapture(id)) return;
    const cfg = S().channels[id];
    const ok = await captures[id].start(cfg.deviceId, { processing: id === 'self' && cfg.processing !== false && cfg.deviceId !== 'system' && window.Audio2.classifyDevice(state.devices.find((d) => d.deviceId === cfg.deviceId) || {}) === 'mic' });
    if (ok) state.captureRetry[id] = { n: 0 };
    return ok;
  }

  function restartCaptureIfError(id) {
    if ((state.status[id] || {}).device === 'error') restartCapture(id);
  }

  /** 设备断开后自动重连：每 3 秒一次，最多 10 次 */
  function scheduleCaptureRetry(id) {
    const r = state.captureRetry[id] || { n: 0 };
    clearTimeout(r.timer);
    if (r.n >= 10) { api.deviceStatus(id, 'error', '设备多次重连失败，请检查连接后点击“刷新设备”。'); return; }
    r.n++;
    r.timer = setTimeout(async () => {
      await refreshDevices(false);
      const ok = await restartCapture(id);
      if (!ok) scheduleCaptureRetry(id);
    }, 3000);
    state.captureRetry[id] = r;
  }

  function renderChannelStatus(st) {
    state.status[st.channel] = st;
    const card = $(`.channel[data-ch="${st.channel}"]`);
    if (!card) return;
    const set = (cls, text, kind) => { const c = $(cls, card); c.textContent = text; c.className = `chip ${cls.slice(1)} ${kind || ''}`; };
    set('.c-device', st.device === 'open' ? '设备已打开' : st.device === 'opening' ? '设备打开中' : st.device === 'error' ? '设备异常' : '设备未打开', st.device === 'open' ? 'ok' : st.device === 'error' ? 'err' : st.device === 'opening' ? 'warn' : '');
    set('.c-audio', st.audio ? '收到音频' : '无音频', st.audio ? 'ok' : st.device === 'open' ? 'warn' : '');
    set('.c-speech', st.speaking ? '检测到讲话' : '未检测到讲话', st.speaking ? 'live' : '');
    set('.c-asr', ASR_TEXT[st.asr] || st.asr, st.asr === 'ready' ? 'ok' : st.asr === 'error' ? 'err' : ['connecting', 'reconnecting', 'dormant'].includes(st.asr) ? 'warn' : '');
    $('.meter .bar', card).style.width = `${Math.round((st.level || 0) * 100)}%`;
    const msg = $('.msg', card);
    let text = ''; let kind = '';
    if (st.device === 'error') { text = st.deviceMsg; kind = 'err'; }
    else if (st.asr === 'error') { text = st.asrMsg; kind = 'err'; }
    else if (st.warn) { text = st.warn; kind = 'warn'; }
    else if (st.asr === 'reconnecting' || st.asr === 'dormant') { text = st.asrMsg; kind = 'warn'; }
    else if (st.device === 'open') text = st.deviceMsg;
    msg.textContent = text; msg.className = `msg ${kind}`;
    $('.ch-retry', card).hidden = !(st.asr === 'error' || st.device === 'error');
    const pb = $('.ch-perm', card);
    const ph = st.device === 'error' ? state.permHint[st.channel] : null;
    pb.hidden = !ph;
    if (ph) { pb.textContent = ph === 'mic' ? '打开麦克风权限设置' : ph === 'audio' ? '打开系统录音权限设置' : '打开屏幕与系统录音设置'; pb.onclick = () => api.openPermSettings(ph); }
    // 收起后的窄条：状态点与音量
    const rail = $(`.rail-ch[data-ch="${st.channel}"]`);
    if (rail) {
      const dot = $('.rail-dot', rail);
      const bad = st.device === 'error' || st.asr === 'error';
      const warnish = !bad && (st.warn || ['connecting', 'reconnecting', 'dormant'].includes(st.asr) || (st.device === 'open' && !st.audio));
      const good = !bad && !warnish && st.asr === 'ready' && st.audio;
      dot.className = `rail-dot ${bad ? 'err' : warnish ? 'warn' : good ? 'ok' : ''} ${st.speaking ? 'live' : ''}`;
      $('.rail-meter i', rail).style.height = `${Math.round((st.level || 0) * 100)}%`;
      rail.title = `${st.channel === 'self' ? '我方' : '对方'}：${text || (ASR_TEXT[st.asr] || st.asr)}`;
    }
    renderService();
  }

  // ---------- 运行控制 ----------
  async function start() {
    const ent = state.ent || {};
    if (ent.loggedIn && S().provider !== 'zoom') { /* 企业账号：由公司服务器提供凭证 */ }
    else if (ent.configured && !ent.loggedIn && S().provider !== 'zoom' && !state.keyHint) { toast('请先用企业微信扫码登录'); entLogin(); return; }
    else if (!state.keyHint) { toast(`请先在“设置”中填写 ${providerInfo().name} 的凭证`); openSettings(); return; }
    if (!S().channels.self.enabled && !S().channels.peer.enabled) { toast('“我方”和“对方”都已关闭，请至少开启一路'); return; }
    state.runState = await api.start();
    renderRunState();
    await syncCaptures();
  }
  async function pause() { state.runState = await api.pause(); renderRunState(); }
  async function stop() {
    state.runState = await api.stop(); renderRunState(); await syncCaptures();
    const ms = await api.minutesStatus();
    if (ms.auto && ms.hasKey && ms.sentences >= 2) { switchTab('minutes'); toast('翻译已停止，正在生成会议纪要'); }
  }

  function renderRunState() {
    const r = state.runState;
    const bs = $('#btnStart');
    $('.lbl', bs).textContent = r === 'paused' ? '继续' : '开始翻译';
    bs.title = r === 'paused' ? '继续翻译（Ctrl/⌘+Enter）' : '开始翻译（Ctrl/⌘+Enter）';
    if (document.body.classList.contains('lang-en') || $('.topbar')) requestAnimationFrame(fitToolbar);
    bs.disabled = r === 'running';
    $('#btnPause').disabled = r !== 'running';
    $('#btnStop').disabled = r === 'stopped';
    const st = $('#stRun');
    st.textContent = r === 'running' ? '● 翻译中' : r === 'paused' ? '⏸ 已暂停（设备保持打开）' : '未开始';
    st.className = `st ${r === 'running' ? 'ok' : r === 'paused' ? 'warn' : ''}`;
  }

  function renderService() {
    const sv = state.service || {};
    const chs = ['self', 'peer'].map((id) => state.status[id]).filter(Boolean);
    const asrErr = chs.find((c) => c.asr === 'error');
    const asrRe = chs.find((c) => c.asr === 'reconnecting');
    const a = $('#stAsr');
    if (asrErr) { a.textContent = `识别：${asrErr.asrMsg}`; a.className = 'st err'; }
    else if (asrRe) { a.textContent = '识别：正在重新连接'; a.className = 'st warn'; }
    else if (chs.some((c) => c.asr === 'ready')) { a.textContent = '识别：正常'; a.className = 'st ok'; }
    else { a.textContent = '识别：—'; a.className = 'st'; }
    const t = $('#stTr');
    if (sv.translate === 'error') { t.textContent = `翻译：${sv.translateText}`; t.className = 'st err'; }
    else if (sv.translate === 'ok') { t.textContent = '翻译：正常'; t.className = 'st ok'; }
    else { t.textContent = '翻译：—'; t.className = 'st'; }
    a.title = a.textContent; t.title = t.textContent;
  }

  // ---------- 字幕 ----------
  const subs = () => $('#subs');
  let dirty = new Set(); let removed = new Set(); let rafPending = false;

  function upsert(e) {
    if (!state.entries.has(e.id)) state.order.push(e.id);
    state.entries.set(e.id, e);
    dirty.add(e.id);
  }
  function remove(id) {
    state.entries.delete(id);
    const i = state.order.indexOf(id);
    if (i >= 0) state.order.splice(i, 1);
    removed.add(id);
  }
  function schedule() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; flushRender(false); });
  }

  /** 找到当前可视区域顶部的字幕作为锚点 */
  function findAnchor(box) {
    const top = box.scrollTop;
    for (const id of state.order) {
      const el = state.nodes.get(id);
      if (el && el.offsetTop + el.offsetHeight > top) return { el, offset: el.offsetTop - top };
    }
    return null;
  }

  function flushRender(initial) {
    const box = subs();
    const history = !!S().historyMode;
    const anchor = history && !initial ? findAnchor(box) : null;
    let added = false;
    for (const id of removed) { const el = state.nodes.get(id); if (el) el.remove(); state.nodes.delete(id); }
    removed.clear();
    for (const id of dirty) {
      const e = state.entries.get(id);
      if (!e) continue;
      let el = state.nodes.get(id);
      const isNew = !el;
      el = window.Subs.renderEntry(e, el);
      if (isNew) {
        state.nodes.set(id, el);
        // 按顺序插入（一般是追加）
        const idx = state.order.indexOf(id);
        const nextId = state.order[idx + 1];
        const next = nextId && state.nodes.get(nextId);
        if (next) box.insertBefore(el, next); else box.appendChild(el);
        added = true;
      }
    }
    const changed = dirty.size > 0;
    dirty.clear();
    $('#empty').hidden = state.order.length > 0;
    $('#stCount').textContent = state.order.length ? `共 ${state.order.length} 条` : '';
    $('#tabSubsCount').textContent = state.order.length ? `${state.order.length}` : '';
    if (!changed && !initial) return;
    if (!box.clientHeight) return; // 正在看“会议纪要”：后台照常更新，切回时再定位
    if (history) {
      // 保持正在阅读的位置，不随内容增长漂移
      if (anchor && anchor.el.isConnected) box.scrollTop = anchor.el.offsetTop - anchor.offset;
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      if (added && !atBottom) $('#jumpLatest').hidden = false;
    } else {
      box.scrollTop = box.scrollHeight;
      $('#jumpLatest').hidden = true;
    }
  }

  function setHistory(on) {
    patch({ historyMode: on });
    S().historyMode = on;
    $('#tgHistory').checked = on;
    $('#stHistory').hidden = !on;
    rememberAnchor();
    if (!on) { subs().scrollTop = subs().scrollHeight; $('#jumpLatest').hidden = true; }
  }

  // ---------- 布局：面板收起、顶栏自适应、窗口缩放时字幕不跳 ----------
  let narrowOpen = false; // 窄窗口下临时展开面板
  function applyLayout() {
    const w = window.innerWidth;
    const narrow = w < 1000;
    fitToolbar();

  }
  /**
   * 顶栏自适应：从完整文字开始，放不下就逐级收缩——
   * 1 右侧按钮改图标 → 2 右上角常驻按钮改图标 → 3 全部改图标并隐藏名称 → 4 右侧按钮收进“更多”
   */
  const LEVELS = [[], ['ic-right'], ['ic-right', 'ic-always'], ['ic-right', 'ic-always', 'ic-all', 'compact2'], ['ic-right', 'ic-always', 'ic-all', 'compact2', 'compact']];
  const ALL_LEVEL_CLASSES = ['ic-right', 'ic-always', 'ic-all', 'compact2', 'compact'];
  function fitToolbar() {
    const bar = $('.topbar');
    const setLevel = (i) => {
      for (const c of ALL_LEVEL_CLASSES) document.body.classList.toggle(c, LEVELS[i].includes(c));
      $('#moreWrap').hidden = !LEVELS[i].includes('compact');
      for (const o of $$('#uiLang option')) o.textContent = i >= 3 ? ({ zh: '中', en: 'EN' }[o.value] || o.value) : (window.I18N.LANGS.find((l) => l.id === o.value) || {}).name;
    };
    let level = 0;
    for (; level < LEVELS.length - 1; level++) {
      setLevel(level);
      if (bar.scrollWidth <= bar.clientWidth + 1) break;
    }
    setLevel(level);
  }

  function setCollapsed(c) {
    if (document.body.classList.contains('narrow')) narrowOpen = !c;
    else { patch({ sideCollapsed: c }); S().sideCollapsed = c; }
    keepView(() => applyLayout());
  }

  /** 执行布局变化，同时保持字幕视图：跟随最新时停在底部；查看历史时停在正在阅读的那条 */
  let readAnchor = null;
  function rememberAnchor() {
    const box = subs();
    if (!box.clientHeight) return; // 选项卡隐藏时不更新阅读位置
    const a = findAnchor(box);
    readAnchor = a ? { id: a.el.dataset.id, offset: a.offset } : null;
  }
  function restoreView() {
    const box = subs();
    if (!S().historyMode) { box.scrollTop = box.scrollHeight; return; }
    if (!readAnchor) return;
    const el = state.nodes.get(readAnchor.id);
    if (el && el.isConnected) box.scrollTop = el.offsetTop - readAnchor.offset;
  }
  function keepView(fn) { fn(); restoreView(); }

  function buildMoreMenu() {
    const pop = $('#moreMenu');
    pop.innerHTML = '';
    const item = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = (e) => { e.stopPropagation(); fn(); }; pop.appendChild(b); return b; };
    const w = state.windows || {};
    item(`${w.float ? '✓ ' : ''}悬浮字幕`, () => { pop.hidden = true; api.toggleFloat(); });
    item(`${w.projector ? '✓ ' : ''}投屏…`, async () => {
      const displays = await api.displays();
      pop.innerHTML = '<div class="label">选择投屏显示器</div>';
      for (const d of displays) item(d.label, () => { pop.hidden = true; api.toggleProjector(true, d.id); });
      if (state.windows.projector) { pop.appendChild(document.createElement('hr')); item('关闭投屏', () => { pop.hidden = true; api.toggleProjector(false); }); }
    });
    item(`${S().alwaysOnTop ? '✓ ' : ''}窗口置顶`, async () => { pop.hidden = true; await patch({ alwaysOnTop: !S().alwaysOnTop }); renderWindows(); });
    item(S().theme === 'light' ? '切换为深色主题' : '切换为浅色主题', async () => { pop.hidden = true; await patch({ theme: S().theme === 'light' ? 'dark' : 'light' }); applyTheme(); });
    pop.appendChild(document.createElement('hr'));
    item('设置', () => { pop.hidden = true; openSettings(); });
  }

  // ---------- 版本更新 ----------
  let updateDismissed = '';
  function updateHintText(st) {
    switch (st.status) {
      case 'checking': return '正在检查…';
      case 'latest': return '已是最新版本';
      case 'unconfigured': return '尚未设置更新地址';
      case 'error': return st.error;
      case 'available': case 'available-no-asset': case 'skipped': return `发现新版本 v${st.latest}`;
      case 'downloading': return `正在下载更新 ${st.progress || 0}%`;
      case 'ready': case 'restarting': return '下载完成，正在重启…';
      case 'manual': return '新版本已下载到“下载”文件夹，请解压后替换旧版本';
      default: return '';
    }
  }
  function renderUpdate(st, fromSettings) {
    if (!st) return;
    state.update = st;
    const hint = $('#updateHint');
    if (hint) hint.textContent = updateHintText(st);
    const bar = $('#updateBar');
    const show = ['available', 'available-no-asset', 'downloading', 'ready', 'restarting', 'manual'].includes(st.status) || (st.status === 'error' && st.latest);
    if (!show || (updateDismissed === st.latest && ['available', 'available-no-asset'].includes(st.status))) { bar.hidden = true; return; }
    bar.hidden = false;
    const notes = String(st.notes || '').split(/\r?\n/).filter((x) => !/^\s*#/.test(x)).map((x) => x.replace(/^[*\-\s]+/, '').trim()).filter(Boolean)[0] || '';
    let text = updateHintText(st);
    if (st.status === 'available') text = `发现新版本 v${st.latest}（当前 v${st.current}）${notes ? '：' + notes : ''}`;
    if (st.status === 'available-no-asset') text = `发现新版本 v${st.latest}，但没有找到适合本机的安装包，请到发布页下载`;
    $('#updateText').textContent = text;
    $('#btnUpdateNow').hidden = st.status !== 'available';
    $('#btnUpdateSkip').hidden = !['available', 'available-no-asset'].includes(st.status);
    $('#btnUpdateLater').hidden = !['available', 'available-no-asset', 'manual', 'error'].includes(st.status);
    $('#btnUpdateNotes').hidden = !st.url;
    if (fromSettings && st.status === 'available') toast(text);
  }
  // ---------- 企业账号（企业微信扫码登录） ----------
  async function entLogin() {
    const r = await api.entLogin();
    if (r && !r.ok) toast(r.text, 6000);
  }
  function renderEnt(st) {
    if (st) state.ent = st;
    const e = state.ent || {};
    document.body.classList.toggle('ent-on', !!e.loggedIn);
    const box = $('.ent-box'); if (!box) return;
    box.classList.toggle('on', !!e.loggedIn);
    box.classList.toggle('err', e.status === 'error');
    const u = e.user || {};
    const exp = e.expiresAt ? new Date(e.expiresAt) : null;
    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    $('#entAvatar').textContent = e.loggedIn && u.name ? u.name.slice(-2) : '企';
    if (e.loggedIn) {
      $('#entTitle').textContent = `已登录：${u.name || u.userId}${u.department ? ` · ${u.department}` : ''}`;
      $('#entSub').textContent = exp ? `同声传译和会议纪要由公司统一提供 · 登录有效期至 ${ymd(exp)}` : '同声传译和会议纪要由公司统一提供';
    } else {
      $('#entTitle').textContent = e.status === 'waiting' ? '等待扫码…' : '未登录';
      $('#entSub').textContent = e.status === 'waiting' ? '请在弹出的窗口中，用手机企业微信扫描二维码并确认。'
        : e.status === 'error' ? e.message
          : e.configured ? '登录后，同声传译和会议纪要由公司统一提供，无需自己填写 API Key。' : '填写管理员提供的公司服务器地址后，即可用企业微信扫码登录。';
    }
    $('#btnEntLogin').hidden = !!e.loggedIn || e.status === 'waiting';
    $('#btnEntLogin').disabled = !e.configured;
    $('#btnEntCancel').hidden = e.status !== 'waiting';
    $('#btnEntLogout').hidden = !e.loggedIn;
    if (document.activeElement !== $('#setEntUrl')) $('#setEntUrl').value = e.url || '';
    for (const n of $$('.ent-note')) n.hidden = !e.loggedIn;
    renderBanners();
    if (state.info) renderProvider();
    fitToolbar();
  }
  function bindEnt() {
    api.on.entState((st) => { const was = state.ent && state.ent.loggedIn; renderEnt(st); if (!was && st.loggedIn) toast(`企业账号已登录：${(st.user && st.user.name) || ''}`); });
    api.entState().then((st) => renderEnt(st));
    $('#btnEntLogin').onclick = () => entLogin();
    $('#btnEntCancel').onclick = async () => renderEnt(await api.entCancel());
    $('#btnEntLogout').onclick = async () => { if (!confirm('退出企业账号？退出后需要重新扫码登录才能使用公司提供的翻译服务。')) return; await api.entLogout(); toast('已退出企业账号'); };
    $('#btnEntUrl').onclick = async () => { const r = await api.entSetUrl($('#setEntUrl').value); toast(r.ok ? '已保存公司服务器地址' : r.text); };
    $('#setEntUrl').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); $('#btnEntUrl').click(); } };
  }
  function bindUpdate() {
    api.on.updateState((st) => renderUpdate(st));
    api.updateState().then((st) => renderUpdate(st));
    $('#btnUpdateNow').onclick = () => { api.updateDownload(); };
    $('#btnUpdateSkip').onclick = () => { api.updateSkip(); $('#updateBar').hidden = true; };
    $('#btnUpdateLater').onclick = () => { updateDismissed = state.update && state.update.latest; $('#updateBar').hidden = true; };
    $('#btnUpdateNotes').onclick = () => { if (state.update && state.update.url) api.openUrl(state.update.url); };
  }

  // ---------- 会议纪要 ----------
  function renderMarkdown(box, md) {
    box.textContent = '';
    const addRuns = (el, runs) => { for (const r of runs) { if (r.bold) { const b = document.createElement('b'); b.textContent = r.text; el.appendChild(b); } else el.appendChild(document.createTextNode(r.text)); } };
    for (const b of window.MD.parse(md)) {
      if (b.type === 'h') { const h = document.createElement(`h${Math.min(3, Math.max(1, b.level - 0))}`); addRuns(h, b.runs); box.appendChild(h); }
      else if (b.type === 'p' || b.type === 'quote') { const p = document.createElement('p'); addRuns(p, b.runs); box.appendChild(p); }
      else if (b.type === 'ul' || b.type === 'ol') {
        const root = document.createElement(b.type); const stack = [root];
        for (const it of b.items) {
          while (stack.length - 1 > it.level) stack.pop();
          while (stack.length - 1 < it.level) { const sub = document.createElement('ul'); (stack[stack.length - 1].lastElementChild || stack[stack.length - 1]).appendChild(sub); stack.push(sub); }
          const li = document.createElement('li'); addRuns(li, it.runs); stack[stack.length - 1].appendChild(li);
        }
        box.appendChild(root);
      } else if (b.type === 'table') {
        const t = document.createElement('table');
        const tr = document.createElement('tr'); for (const c of b.header) { const th = document.createElement('th'); addRuns(th, c); tr.appendChild(th); } t.appendChild(tr);
        for (const r of b.rows) { const row = document.createElement('tr'); b.header.forEach((_, k) => { const td = document.createElement('td'); addRuns(td, r[k] || []); row.appendChild(td); }); t.appendChild(row); }
        box.appendChild(t);
      }
    }
  }

  function minutesInfoText(info) {
    if (!info) return '';
    const d = new Date(info.start);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${window.Subs.clock(info.start)}–${window.Subs.clock(info.end)} · 约 ${info.minutes} 分钟 · ${info.sentences} 句 · ${info.langs.join('、')}`;
  }

  // ---------- 选项卡：翻译记录 / 会议纪要（切换不影响后台翻译） ----------
  let activeTab = 'subs';
  function switchTab(t) {
    if (t === activeTab) return;
    if (activeTab === 'subs') rememberAnchor();
    activeTab = t;
    for (const b of $$('.tab')) b.classList.toggle('active', b.dataset.tab === t);
    $('#paneSubs').hidden = t !== 'subs';
    $('#paneMinutes').hidden = t !== 'minutes';
    if (t === 'subs') { restoreView(); }
    else { $('#tabMinDot').hidden = true; renderMinutes(true); }
    // 切到“会议纪要”时，右上角显示“清空纪要”
    $('#btnClearMin').hidden = t !== 'minutes';
    fitToolbar();
  }

  let minState = null; let minRenderedAt = -1; let minClock = null;
  function emptyMinutes(text, buttons = []) {
    const doc = $('#minDoc'); doc.textContent = '';
    const d = document.createElement('div'); d.className = 'min-empty'; d.textContent = window.I18N.tr(text); doc.appendChild(d); // 纪要正文区不做自动翻译，提示文字在这里翻译
    for (const [label, fn] of buttons) { const b = document.createElement('button'); b.className = 'btn'; b.style.marginTop = '12px'; b.textContent = window.I18N.tr(label); b.onclick = fn; d.appendChild(document.createElement('br')); d.appendChild(b); }
    minRenderedAt = -1;
  }
  function minStatusText(st) {
    const sec = (ms) => Math.max(0, Math.round(ms / 1000));
    if (!st.hasKey) return ['未配置纪要服务', 'warn'];
    if (st.generating) return [st.running ? '正在更新纪要…' : '正在生成最终版纪要…', 'busy'];
    if (st.error) return [`更新失败：${st.error}${st.blocked ? '（已暂停自动更新，检查设置后点击“立即更新”）' : '（下次将自动重试）'}`, 'err'];
    const parts = [];
    if (st.result) parts.push(`${st.result.final ? '最终版' : '会议进行中版本'} · 更新于 ${window.Subs.clock(st.lastAt || st.result.createdAt)}`);
    if (st.running && st.auto && st.live) parts.push(st.nextAt ? `每 ${st.interval} 秒自动更新 · ${sec(st.nextAt - Date.now())} 秒后检查` : `每 ${st.interval} 秒自动更新`);
    else if (st.running && st.auto) parts.push('点击“停止”后生成纪要');
    else if (!st.auto) parts.push('自动更新已关闭（可点击“立即更新”）');
    if (st.result && !st.upToDate && !st.running) parts.push('有新发言未纳入，可点击“立即更新”');
    if (st.model) parts.push(`模型：${st.model}`);
    return [parts.join(' · '), ''];
  }
  function renderMinutes(force) {
    const st = minState; if (!st) return;
    $('#minMeta').textContent = minutesInfoText(st.info) || '本场会议的纪要会显示在这里';
    const [text, kind] = minStatusText(st);
    const el = $('#minStatus'); el.textContent = ''; el.className = `min-status ${kind === 'err' ? 'err' : ''}`;
    if (kind === 'busy') { const sp = document.createElement('span'); sp.className = 'spin'; el.appendChild(sp); }
    el.appendChild(document.createTextNode(text));
    const has = !!st.result;
    for (const id of ['#btnMinCopy', '#btnMinTxt', '#btnMinDocx']) $(id).disabled = !has;
    $('#btnMinNow').disabled = st.generating || !st.hasKey || st.sentences < 2;
    // 标签提示
    $('#tabHint').textContent = st.generating ? '纪要更新中…' : (st.result ? `纪要更新于 ${window.Subs.clock(st.lastAt || st.result.createdAt)}` : '');
    if (activeTab !== 'minutes' && !force) return;
    if (!st.hasKey) { emptyMinutes('生成会议纪要需要大模型服务：请在“设置 › 会议纪要”中填写火山方舟 API Key 和模型 ID。', [['去设置', () => { openSettings(); setTimeout(() => $('#setMinKey').scrollIntoView({ block: 'center' }), 100); }]]); return; }
    if (!has) {
      if (st.generating) emptyMinutes('正在生成会议纪要，请稍候…');
      else if (st.sentences < 2) emptyMinutes(st.running ? (st.live ? (st.cleared ? `纪要已清空，之后的发言会每 ${st.interval} 秒自动总结。` : `会议开始后，纪要会每 ${st.interval} 秒自动更新。`) : (st.cleared ? '纪要已清空：点击“停止”后，只总结清空之后的发言。' : '会议结束、点击“停止”后自动生成会议纪要。')) : '开始翻译并进行会议后，点击“停止”即可自动生成会议纪要。');
      else emptyMinutes(st.auto && st.running ? (st.live ? '稍后将自动生成纪要。' : '会议进行中：点击“停止”后自动生成纪要，也可以点击“立即更新”先看当前进度。') : '点击“立即更新”生成纪要。');
      return;
    }
    if (minRenderedAt === st.result.createdAt) return;
    // 替换内容时保持阅读位置
    const doc = $('#minDoc'); const top = doc.scrollTop;
    renderMarkdown(doc, st.result.markdown);
    doc.scrollTop = top;
    minRenderedAt = st.result.createdAt;
  }

  function bindMinutes() {
    for (const b of $$('.tab')) b.onclick = () => switchTab(b.dataset.tab);
    api.on.minutesUpdate((st) => {
      const changed = st.result && (!minState || !minState.result || minState.result.createdAt !== st.result.createdAt);
      if (st.switchNote && (!minState || minState.switchNote !== st.switchNote)) toast(st.switchNote, 6000);
      minState = st;
      if (changed && activeTab !== 'minutes') $('#tabMinDot').hidden = false;
      renderMinutes();
    });
    api.minutesStatus().then((st) => { minState = st; renderMinutes(); });
    clearInterval(minClock); minClock = setInterval(() => { if (minState && minState.running && !minState.generating) renderMinutes(); }, 1000);
    $('#btnMinNow').onclick = async () => { minState = await api.minutesUpdateNow(); renderMinutes(); };
    $('#minWithTranscript').checked = !!(S().minutes && S().minutes.includeTranscript);
    $('#minWithTranscript').onchange = (e) => patch({ minutes: { includeTranscript: e.target.checked } });
    $('#btnMinCopy').onclick = async () => {
      if (!minState || !minState.result) return;
      try { await navigator.clipboard.writeText(window.MD.toText(minState.result.markdown)); toast('纪要已复制'); } catch (_) { toast('复制失败'); }
    };
    const exp = async (fmt) => {
      const r = await api.minutesExport(fmt, $('#minWithTranscript').checked);
      if (r.ok) { toast(`已导出：${r.path}`, 5000); api.showInFolder(r.path); } else if (r.text) toast(r.text, 5000);
    };
    $('#btnMinDocx').onclick = () => exp('docx');
    $('#btnMinTxt').onclick = () => exp('txt');
  }

  // ---------- 显示 ----------
  function applyTheme() {
    document.body.classList.toggle('theme-dark', S().theme !== 'light');
    document.body.classList.toggle('theme-light', S().theme === 'light');
  }
  function applyFont() {
    document.documentElement.style.setProperty('--fs', `${S().fontSize}px`);
    $('#fontSizeLabel').textContent = S().fontSize;
  }
  async function fontBy(d) {
    const v = Math.max(16, Math.min(64, S().fontSize + d));
    await patch({ fontSize: v });
    applyFont();
    if (!S().historyMode) subs().scrollTop = subs().scrollHeight;
  }

  function renderWindows() {
    $('#btnFloat').classList.toggle('on', !!state.windows.float);
    $('#btnProj').classList.toggle('on', !!state.windows.projector);
    $('#btnPin').classList.toggle('on', !!S().alwaysOnTop);
    $('#btnPin .lbl').textContent = S().alwaysOnTop ? '已置顶' : '置顶';
    fitToolbar();
  }

  function renderBanners() {
    const box = $('#banners');
    box.innerHTML = '';
    const add = (text, kind, buttons = []) => {
      const b = document.createElement('div');
      b.className = `banner ${kind || ''}`;
      const span = document.createElement('span'); span.className = 'grow'; span.textContent = text; b.appendChild(span);
      for (const [label, fn] of buttons) { const btn = document.createElement('button'); btn.className = 'btn small'; btn.textContent = label; btn.onclick = fn; b.appendChild(btn); }
      box.appendChild(b);
    };
    const ent = state.ent || {};
    if (ent.configured && !ent.loggedIn && !state.keyHint) add('请先用企业微信扫码登录：登录后即可使用公司提供的同声传译和会议纪要，无需填写 API Key。', '', [['企业微信扫码登录', () => entLogin()]]);
    else if (ent.configured && !ent.loggedIn && ent.status === 'error') add(`企业账号：${ent.message}`, 'warn', [['重新登录', () => entLogin()]]);
    else if (!state.keyHint && !ent.loggedIn) add(`尚未配置 ${providerInfo().name} 的凭证，配置后才能开始翻译。音频会发送给该在线服务进行识别和翻译，详见设置中的隐私说明。`, '', [['去设置', openSettings]]);
    const p = state.perm || {};
    if (state.info.platform === 'darwin') {
      if (p.mic && p.mic !== 'granted') add('未获得麦克风权限：“我方”无法收音。', 'err', [['打开系统设置', () => api.openPermSettings('mic')]]);
      if (p.screen && p.screen !== 'granted' && S().channels.peer.deviceId === 'system') add('采集“对方”系统声音需要“屏幕与系统录音”权限（不会录制或上传画面）。首次开始翻译时系统会询问，或手动开启后重启软件。', '', [['打开系统设置', () => api.openPermSettings('screen')]]);
    }
  }

  // ---------- 设置 ----------
  async function openSettings() {
    const s = S();
    $('#setProvider').innerHTML = state.info.providers.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
    $('#setProvider').value = s.provider;
    $('#setKey').value = ''; $('#setVolcKey').value = ''; $('#setVolcToken').value = '';
    $('#setVolcAppId').value = '';
    renderCredHints();
    showProviderFields();
    $('#setHotwords').value = (s.hotwords || []).join('\n');
    $('#setGlossary').value = s.glossary || '';
    const rng = (id, v) => { $(id).value = v; $(id + 'Val').textContent = v; };
    rng('#setFont', s.fontSize); rng('#setFloatFont', s.float.fontSize); rng('#setProjFont', s.projector.fontSize);
    $('#setProjLines').value = s.projector.lines;
    $('#setTheme').value = s.theme;
    $('#setArchive').checked = !!s.archive;
    $('#setAutoStart').checked = s.autoStart !== false;
    $('#setCloseToTray').checked = s.closeToTray !== false;
    $('#setMeetingDetect').checked = s.meetingDetect !== false;
    $('#setAutoUpdate').checked = (s.update || {}).auto !== false;
    $('#setUpdateRepo').value = (s.update || {}).repo || '';
    $('#curVersion').textContent = `v${state.info.version}`;
    const m = s.minutes || {};
    $('#setMinAuto').checked = m.auto !== false;
    $('#setMinLive').checked = m.live === true;
    $('#rowMinInterval').hidden = m.live !== true;
    $('#setMinInterval').value = m.intervalSec || 45;
    $('#setMinProvider').value = m.provider || 'ark';
    $('#setMinBase').value = m.baseUrl || '';
    $('#setMinModel').value = String(m.model || '').split(/[\n,，;；]+/).map((x) => x.trim()).filter(Boolean).join('\n');
    $('#setMinLang').value = m.lang || 'zh';
    $('#setMinKey').value = '';
    $('#rowMinBase').hidden = (m.provider || 'ark') === 'ark';
    $('#setLogContent').checked = !!s.logContent;
    $('#dlgSettings').showModal();
  }

  function renderCredHints() {
    const h = state.hints || {};
    $('#keyHint').textContent = `Zoom API Key：${h.zoomKey || '未配置'}`;
    $('#volcHint').textContent = `火山凭证：API Key ${h.volcKey || '未配置'}；App ID ${h.volcAppId || '未配置'}；Access Token ${h.volcToken || '未配置'}`;
    $('#youdaoHint').textContent = `有道凭证：应用 ID ${h.youdaoAppKey || '未配置'}；应用密钥 ${h.youdaoSecret || '未配置'}`;
    $('#minHint').textContent = `纪要 API Key：${h.llmKey || '未配置'}`;
  }
  function showProviderFields() {
    $('#provZoom').hidden = $('#setProvider').value !== 'zoom';
    $('#provVolc').hidden = $('#setProvider').value !== 'volc';
    $('#provYoudao').hidden = $('#setProvider').value !== 'youdao';
  }
  async function saveSecrets(patch) {
    const r = await api.setSecrets(patch);
    state.keyHint = r.hint; state.hints = r.hints;
    renderCredHints();
    toast(r.secure ? '凭证已加密保存' : '凭证已保存（此系统不支持钥匙串加密，已做本地编码保存）');
    renderBanners();
  }

  function bindSettings() {
    $('#btnSaveKey').onclick = async () => {
      const k = $('#setKey').value.trim();
      if (!k) { toast('请先粘贴 API Key'); return; }
      await saveSecrets({ zoomKey: k });
      $('#setKey').value = '';
    };
    $('#btnSaveYoudao').onclick = async () => {
      const patch = {};
      const k = $('#setYoudaoKey').value.trim(); const sc = $('#setYoudaoSecret').value.trim();
      if (k) patch.youdaoAppKey = k;
      if (sc) patch.youdaoSecret = sc;
      if (!Object.keys(patch).length) { toast('请填写有道应用 ID 和应用密钥'); return; }
      await saveSecrets(patch);
      $('#setYoudaoKey').value = ''; $('#setYoudaoSecret').value = '';
      toast('已保存有道凭证');
    };
    $('#btnSaveVolc').onclick = async () => {
      const patch = {};
      const k = $('#setVolcKey').value.trim(); const a = $('#setVolcAppId').value.trim(); const t = $('#setVolcToken').value.trim();
      if (k) patch.volcKey = k;
      if (a) patch.volcAppId = a;
      if (t) patch.volcToken = t;
      if (!Object.keys(patch).length) { toast('请填写 API Key，或 App ID + Access Token'); return; }
      await saveSecrets(patch);
      $('#setVolcKey').value = ''; $('#setVolcAppId').value = ''; $('#setVolcToken').value = '';
    };
    let hwTimer; let glTimer;
    $('#setHotwords').oninput = () => { clearTimeout(hwTimer); hwTimer = setTimeout(() => patch({ hotwords: $('#setHotwords').value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) }), 600); };
    $('#setGlossary').oninput = () => { clearTimeout(glTimer); glTimer = setTimeout(() => patch({ glossary: $('#setGlossary').value }), 600); };
    $('#setFont').oninput = (e) => { $('#setFontVal').textContent = e.target.value; patch({ fontSize: +e.target.value }).then(applyFont); };
    $('#setFloatFont').oninput = (e) => { $('#setFloatFontVal').textContent = e.target.value; patch({ float: { fontSize: +e.target.value } }); };
    $('#setProjFont').oninput = (e) => { $('#setProjFontVal').textContent = e.target.value; patch({ projector: { fontSize: +e.target.value } }); };
    $('#setProjLines').onchange = (e) => patch({ projector: { lines: Math.max(1, Math.min(10, +e.target.value || 4)) } });
    $('#setTheme').onchange = (e) => patch({ theme: e.target.value }).then(applyTheme);
    $('#setArchive').onchange = (e) => patch({ archive: e.target.checked });
    $('#setLogContent').onchange = (e) => patch({ logContent: e.target.checked });
    $('#setAutoStart').onchange = (e) => patch({ autoStart: e.target.checked });
    $('#setCloseToTray').onchange = (e) => patch({ closeToTray: e.target.checked });
    $('#setMeetingDetect').onchange = (e) => patch({ meetingDetect: e.target.checked });
    $('#setAutoUpdate').onchange = (e) => patch({ update: { auto: e.target.checked } });
    $('#setUpdateRepo').onchange = (e) => patch({ update: { repo: e.target.value.trim() } });
    $('#btnCheckUpdate').onclick = async () => {
      $('#btnCheckUpdate').disabled = true; $('#updateHint').textContent = '正在检查…';
      const st = await api.updateCheck();
      $('#btnCheckUpdate').disabled = false;
      renderUpdate(st, true);
    };
    for (const b of $$('[data-url]')) b.onclick = () => api.openUrl(b.dataset.url);
    $('#setMinAuto').onchange = (e) => patch({ minutes: { auto: e.target.checked } });
    $('#setMinLive').onchange = (e) => { $('#rowMinInterval').hidden = !e.target.checked; patch({ minutes: { live: e.target.checked } }); };
    $('#setMinInterval').onchange = (e) => { const v = Math.max(30, Math.min(600, +e.target.value || 45)); e.target.value = v; patch({ minutes: { intervalSec: v } }); };
    $('#setMinProvider').onchange = (e) => {
      const ark = e.target.value === 'ark';
      $('#rowMinBase').hidden = ark;
      const p = { provider: e.target.value };
      if (ark) { p.baseUrl = 'https://ark.cn-beijing.volces.com/api/v3'; $('#setMinBase').value = p.baseUrl; }
      patch({ minutes: p });
    };
    $('#setMinBase').onchange = (e) => patch({ minutes: { baseUrl: e.target.value.trim() } });
    $('#setMinModel').onchange = (e) => patch({ minutes: { model: e.target.value.split(/[\n,，;；]+/).map((x) => x.trim()).filter(Boolean).join('\n') } });
    $('#btnListModels').onclick = async () => {
      const box = $('#modelList'); box.hidden = false; box.textContent = '正在读取可用模型…';
      const r = await api.minutesListModels();
      box.textContent = '';
      if (!r.ok || !r.list || !r.list.length) {
        box.textContent = r.ok ? '该服务不支持自动读取模型列表。请在火山方舟“开通管理”中点击模型名称，复制模型 ID（如 doubao-seed-2-1-lite-260915），每行填一个。' : r.text;
        return;
      }
      const have = new Set($('#setMinModel').value.split('\n').map((x) => x.trim()));
      const tip = document.createElement('div'); tip.textContent = `读到 ${r.list.length} 个模型，点击即可加入（按加入顺序使用）：`; box.appendChild(tip);
      for (const id of r.list) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'chip'; b.textContent = id; b.dataset.noi18n = '';
        if (have.has(id)) b.classList.add('on');
        b.onclick = () => {
          const ta = $('#setMinModel'); const cur = ta.value.split('\n').map((x) => x.trim()).filter(Boolean);
          if (!cur.includes(id)) { cur.push(id); ta.value = cur.join('\n'); ta.dispatchEvent(new Event('change')); }
          b.classList.add('on');
        };
        box.appendChild(b);
      }
    };
    $('#setMinLang').onchange = (e) => patch({ minutes: { lang: e.target.value } });
    $('#btnSaveMinKey').onclick = async () => {
      const k = $('#setMinKey').value.trim();
      if (!k) { toast('请先粘贴 API Key'); return; }
      await saveSecrets({ llmKey: k }); $('#setMinKey').value = '';
    };
    $('#btnTestMin').onclick = async () => {
      $('#btnTestMin').disabled = true; $('#minHint').textContent = '正在测试纪要服务…';
      const r = await api.minutesTest();
      $('#btnTestMin').disabled = false;
      renderCredHints();
      $('#minHint').textContent += r.ok ? `；${r.text}` : `；测试失败：${r.text}`;
    };
    $('#setProvider').onchange = async (e) => {
      await patch({ provider: e.target.value });
      const g = await api.getSettings();
      state.keyHint = g.apiKeyHint; state.hints = g.hints;
      showProviderFields(); renderProvider(); renderBanners();
      toast(`已切换为：${providerInfo().name}${state.runState === 'running' ? '（已用新服务重新连接）' : ''}`);
    };
  }

  // ---------- 自检 ----------
  async function runCheck() {
    const box = $('#checkResults');
    box.innerHTML = '<div class="hint">正在检查，约需 5–15 秒…</div>';
    $('#btnRunCheck').disabled = true;
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices()).map((d) => ({ kind: d.kind, label: d.label }));
      const results = await api.selfCheck(devices);
      box.innerHTML = '';
      let group = '';
      for (const r of results) {
        if (r.group !== group) { group = r.group; const g = document.createElement('div'); g.className = 'check-group'; g.textContent = group; box.appendChild(g); }
        const it = document.createElement('div'); it.className = 'check-item';
        const ic = document.createElement('span'); ic.className = `ic ${r.level}`; ic.textContent = r.level === 'pass' ? '✓' : r.level === 'warn' ? '!' : '✕';
        const nm = document.createElement('span'); nm.textContent = r.name;
        const dt = document.createElement('span'); dt.textContent = r.detail;
        it.append(ic, nm, dt);
        if (r.advice) { const ad = document.createElement('span'); ad.className = 'advice'; ad.textContent = '建议：' + r.advice; it.appendChild(ad); }
        box.appendChild(it);
      }
      const fails = results.filter((r) => r.level === 'fail');
      const sum = document.createElement('div'); sum.className = 'hint';
      sum.style.marginTop = '10px';
      sum.textContent = fails.length ? `发现 ${fails.length} 项问题，主要在：${[...new Set(fails.map((f) => f.group))].join('、')}。` : '各项检查正常。';
      box.appendChild(sum);
    } catch (e) {
      box.innerHTML = `<div class="hint">自检失败：${String(e.message || e)}</div>`;
    } finally {
      $('#btnRunCheck').disabled = false;
    }
  }

  // ---------- 投屏菜单 ----------
  async function openProjMenu() {
    const pop = $('#projMenu');
    const displays = await api.displays();
    pop.innerHTML = '<div class="label">选择投屏显示器</div>';
    for (const d of displays) {
      const b = document.createElement('button');
      b.textContent = d.label;
      b.onclick = async () => { pop.hidden = true; await api.toggleProjector(true, d.id); };
      pop.appendChild(b);
    }
    if (state.windows.projector) {
      pop.appendChild(document.createElement('hr'));
      const c = document.createElement('button'); c.textContent = '关闭投屏';
      c.onclick = async () => { pop.hidden = true; await api.toggleProjector(false); };
      pop.appendChild(c);
    }
    pop.hidden = false;
  }

  // ---------- 事件 ----------
  function bindEvents() {
    $('#btnStart').onclick = start;
    $('#btnPause').onclick = pause;
    $('#btnStop').onclick = stop;
    $('#tgHistory').onchange = (e) => setHistory(e.target.checked);
    $('#tgSave').onchange = (e) => { patch({ saveMode: e.target.checked }); toast(e.target.checked ? '省流模式：只翻译整句，静音 20 秒后暂停上传' : '已关闭省流模式：译文边说边出'); };
    $('#btnFontUp').onclick = () => fontBy(2);
    $('#btnFontDown').onclick = () => fontBy(-2);
    $('#btnClear').onclick = async () => {
      if (!state.order.length) return;
      if (!confirm('清空当前屏幕上的字幕？（已自动留档的记录不受影响）')) return;
      await api.clear();
    };
    $('#btnClearMin').onclick = async () => {
      const st = minState || (await api.minutesStatus());
      if (!st.result && !st.sentences && !st.generating) { toast('当前没有会议纪要'); return; }
      if (!confirm('清空当前会议纪要？之后只总结清空之后的发言。（翻译记录和已保存的纪要文件不受影响）')) return;
      const r = await api.minutesClear();
      if (r) { minState = r; renderMinutes(true); }
      toast('已清空会议纪要');
    };
    $('#btnExport').onclick = (e) => { e.stopPropagation(); $('#exportMenu').hidden = !$('#exportMenu').hidden; $('#projMenu').hidden = true; };
    $$('#exportMenu [data-fmt]').forEach((b) => b.onclick = async () => {
      $('#exportMenu').hidden = true;
      if (!state.order.length) { toast('当前没有可导出的字幕'); return; }
      const r = await api.exportAs(b.dataset.fmt);
      if (r.ok) { toast(`已导出：${r.path}`, 5000); api.showInFolder(r.path); }
    });
    $$('[data-open]').forEach((b) => b.onclick = (e) => { e.preventDefault(); $('#exportMenu').hidden = true; api.openFolder(b.dataset.open); });
    $('#btnFloat').onclick = () => api.toggleFloat();
    $('#btnProj').onclick = (e) => { e.stopPropagation(); $('#exportMenu').hidden = true; if (!$('#projMenu').hidden) { $('#projMenu').hidden = true; return; } openProjMenu(); };
    document.addEventListener('click', () => { $('#exportMenu').hidden = true; $('#projMenu').hidden = true; $('#moreMenu').hidden = true; });
    $('#btnPin').onclick = async () => { await patch({ alwaysOnTop: !S().alwaysOnTop }); renderWindows(); };
    $('#btnTheme').onclick = async () => { await patch({ theme: S().theme === 'light' ? 'dark' : 'light' }); applyTheme(); };
    $('#btnCollapse').onclick = () => setCollapsed(true);
    $('#sideRail').onclick = () => setCollapsed(false);
    $('#btnMore').onclick = (e) => {
      e.stopPropagation();
      $('#exportMenu').hidden = true;
      const pop = $('#moreMenu');
      if (!pop.hidden) { pop.hidden = true; return; }
      buildMoreMenu(); pop.hidden = false;
    };
    // 窄窗口下点字幕区域收起浮层面板
    $('.subs-wrap').addEventListener('pointerdown', () => { if (document.body.classList.contains('narrow') && narrowOpen) setCollapsed(true); });
    // 拖动改变窗口大小：字幕按新宽度重排，同时保持阅读位置
    subs().addEventListener('scroll', () => { if (!resizing) rememberAnchor(); }, { passive: true });
    let resizing = false; let resizeTimer;
    const ro = new ResizeObserver(() => {
      resizing = true;
      restoreView();
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { resizing = false; rememberAnchor(); }, 200);
    });
    ro.observe(subs());
    window.addEventListener('resize', () => keepView(applyLayout));
    $('#btnSettings').onclick = openSettings;
    $('#btnCheck').onclick = () => { $('#dlgCheck').showModal(); };
    $('#btnRunCheck').onclick = runCheck;
    $('#dlgSettings').addEventListener('close', renderBanners);
    $('#jumpLatest').onclick = () => { subs().scrollTop = subs().scrollHeight; $('#jumpLatest').hidden = true; };
    subs().addEventListener('scroll', () => {
      const box = subs();
      if (box.scrollHeight - box.scrollTop - box.clientHeight < 40) $('#jumpLatest').hidden = true;
    });
    bindSettings();
    bindMinutes();
    bindUpdate();
    bindEnt();

    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key === '=' || e.key === '+') { e.preventDefault(); fontBy(2); }
      else if (e.key === '-') { e.preventDefault(); fontBy(-2); }
      else if (e.key === 'Enter') { e.preventDefault(); if (state.runState === 'running') pause(); else start(); }
      else if (e.key.toLowerCase() === 'h') { e.preventDefault(); setHistory(!S().historyMode); }
      else if (e.key === '1') { e.preventDefault(); switchTab('subs'); }
      else if (e.key === '2') { e.preventDefault(); switchTab('minutes'); }
      else if (e.key.toLowerCase() === 'b') { e.preventDefault(); setCollapsed(!document.body.classList.contains('side-collapsed')); }
    });

    navigator.mediaDevices.addEventListener('devicechange', async () => {
      await refreshDevices(false);
      // 之前断开的设备重新出现时自动恢复
      for (const id of ['self', 'peer']) restartCaptureIfError(id);
    });

    api.on.batch(({ upserts, removes }) => { for (const id of removes) remove(id); for (const e of upserts) upsert(e); schedule(); });
    api.on.reset(() => {
      state.entries.clear(); state.order = [];
      for (const el of state.nodes.values()) el.remove();
      state.nodes.clear(); dirty.clear(); removed.clear();
      flushRender(true);
    });
    api.on.channelStatus(renderChannelStatus);
    api.on.service((sv) => { state.service = sv; renderService(); });
    api.on.runState((r) => { state.runState = r; renderRunState(); syncCaptures(); });
    api.on.settings((s) => {
      const langChanged = s.uiLang !== (state.settings && state.settings.uiLang);
      state.settings = s; renderWindows(); renderProvider();
      if ($('#dlgSettings').open) { $('#setAutoStart').checked = s.autoStart !== false; $('#setMeetingDetect').checked = s.meetingDetect !== false; }
      if (langChanged && s.uiLang) { $('#uiLang').value = s.uiLang; window.I18nDom.apply(s.uiLang); applyLayout(); }
    });
    api.on.metrics((m) => { state.metrics = m; renderMetrics(); });
    api.on.windowState((w) => { state.windows = w; renderWindows(); });
  }

  window.addEventListener('error', (e) => api.log('error', 'window', `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => api.log('error', 'promise', String(e.reason && (e.reason.stack || e.reason.message) || e.reason)));

  boot().catch((e) => {
    api.log('error', 'boot', String(e && e.stack || e));
    const b = $('#boot');
    if (b) { b.classList.add('error'); b.textContent = `界面初始化失败：${e && e.message}\n\n请尝试“视图 › 重新加载界面”，或运行“自检”。日志：帮助 › 打开日志文件夹`; }
  });
})();
