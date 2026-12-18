'use strict';
/**
 * 自检：帮助判断问题出在 设备 / 网络 / 服务 / 界面 哪一环。
 * 每项结果：{ group, name, level: 'pass'|'warn'|'fail', detail, advice }
 */
const dns = require('dns').promises;
const { classify } = require('./errors');

async function runSelfCheck(ctx) {
  const { provider, settings, systemPreferences, platform, pingRenderer, devices, channels, net, appVersion, metrics } = ctx;
  const results = [];
  const add = (group, name, level, detail, advice = '') => results.push({ group, name, level, detail, advice });

  // ---------- 界面 ----------
  try {
    const t0 = Date.now();
    const ok = await Promise.race([pingRenderer(), new Promise((r) => setTimeout(() => r(false), 3000))]);
    const ms = Date.now() - t0;
    if (ok) add('界面', '界面响应', ms > 800 ? 'warn' : 'pass', `界面响应 ${ms} ms`, ms > 800 ? '界面较卡，可尝试减少历史记录（清空字幕）或关闭投屏窗口。' : '');
    else add('界面', '界面响应', 'fail', '界面 3 秒内无响应', '请重启软件；若反复出现，请把日志文件发给技术支持。');
  } catch (e) { add('界面', '界面响应', 'fail', String(e.message || e)); }
  add('界面', '软件版本', 'pass', `v${appVersion}（${platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform} ${process.arch}）`);

  // ---------- 设备 ----------
  if (platform === 'darwin' && systemPreferences) {
    const mic = systemPreferences.getMediaAccessStatus('microphone');
    add('设备', '麦克风权限', mic === 'granted' ? 'pass' : 'fail', `macOS 麦克风权限：${zhStatus(mic)}`,
      mic === 'granted' ? '' : '打开“系统设置 › 隐私与安全性 › 麦克风”，勾选“会议同传”，然后重启软件。');
    const scr = systemPreferences.getMediaAccessStatus('screen');
    add('设备', '系统声音录制权限', scr === 'granted' ? 'pass' : 'warn', `屏幕与系统录音权限：${zhStatus(scr)}`,
      scr === 'granted' ? '' : '采集“对方”系统声音需要：系统设置 › 隐私与安全性 › 屏幕与系统录音（或“屏幕录制”），勾选“会议同传”后重启软件。');
  }
  const inputs = (devices || []).filter((d) => d.kind === 'audioinput');
  add('设备', '音频输入设备', inputs.length ? 'pass' : 'fail', inputs.length ? `检测到 ${inputs.length} 个输入设备：${inputs.map((d) => d.label || '未命名').slice(0, 6).join('、')}` : '未检测到任何音频输入设备',
    inputs.length ? '' : '请连接麦克风或会议室设备后点击“刷新设备”；若列表中没有设备名称，通常是麦克风权限未授予。');
  for (const ch of channels) {
    const s = ch.status;
    const c = settings.channels[ch.id];
    if (!c.enabled) { add('设备', `${ch.label}收音`, 'pass', '已关闭（不采集）'); continue; }
    if (s.device === 'open' && s.audio) {
      add('设备', `${ch.label}收音`, s.warn ? 'warn' : 'pass', `设备已打开并收到音频${s.speaking ? '，正在检测到讲话' : ''}${s.warn ? '；' + s.warn : ''}`);
    } else if (s.device === 'open') {
      add('设备', `${ch.label}收音`, 'warn', '设备已打开，但没有收到音频数据', '确认设备未被其他程序独占；信锐等会议室设备请确认会议客户端已把声音输出到虚拟麦克风。');
    } else if (s.device === 'error') {
      add('设备', `${ch.label}收音`, 'fail', s.deviceMsg || '设备打开失败', '点击“刷新设备”或换一个设备；macOS 请检查权限。');
    } else {
      add('设备', `${ch.label}收音`, 'warn', '未开始采集（点击“开始翻译”后才会打开设备）');
    }
  }

  // ---------- 网络 ----------
  const host = { volc: 'openspeech.bytedance.com', youdao: 'openapi.youdao.com' }[provider.id] || 'api.zoom.us';
  try {
    const t0 = Date.now();
    const r = await dns.lookup(host);
    add('网络', '域名解析', 'pass', `${host} → ${r.address}（${Date.now() - t0} ms）`);
  } catch (e) {
    add('网络', '域名解析', 'fail', `无法解析 ${host}（${e.code || e.message}）`, '请检查网络连接或 DNS 设置。');
  }
  try {
    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    const res = await net.fetch(`https://${host}/`, { method: 'HEAD', signal: ac.signal });
    clearTimeout(timer);
    const ms = Date.now() - t0;
    add('网络', 'HTTPS 连接', ms > 1500 ? 'warn' : 'pass', `可以访问 ${host}（HTTP ${res.status}，往返 ${ms} ms）`, ms > 1500 ? '网络往返较慢，字幕延迟会增加；建议使用有线网络或更换网络。' : '');
  } catch (e) {
    const info = classify(e);
    add('网络', 'HTTPS 连接', 'fail', info.text, info.kind === 'cert' ? `公司网络可能进行了 HTTPS 拦截，请联系 IT 放行 ${host}。` : '请检查网络、代理或防火墙设置。');
  }

  // ---------- 服务 ----------
  add('服务', '当前服务', 'pass', provider.name);
  if (!provider.hasCredentials()) {
    add('服务', '凭证', 'fail', '尚未配置', provider.id === 'volc'
      ? '在火山引擎控制台开通“豆包语音 › 同声传译 2.0”，把 API Key（或旧版控制台的 App ID + Access Token）填入“设置 › 翻译服务”。'
      : provider.id === 'youdao'
        ? '在有道智云控制台创建应用并绑定“实时语音翻译”服务，把应用 ID 和应用密钥填入“设置 › 翻译服务”。'
        : '在 zoom.ai 控制台 Configure › API Keys 创建后，填入“设置 › 翻译服务”。');
  } else {
    add('服务', '凭证', 'pass', '已配置（加密保存）');
    if (!provider.endToEnd) {
      try {
        const t0 = Date.now();
        const out = await provider.translate('你好，欢迎参加今天的会议。', 'zh-CN', 'ja-JP', { timeoutMs: 10000 });
        add('服务', '翻译服务', 'pass', `翻译正常（${Date.now() - t0} ms）：${String(out).slice(0, 40)}`);
      } catch (e) {
        add('服务', '翻译服务', 'fail', classify(e).text);
      }
    }
    add('服务', provider.id === 'zoom' ? '实时识别服务' : '同声传译连接', ...(await checkRecognizer(provider)));
  }

  // ---------- 延迟（本次运行的实测数据） ----------
  const fmt = (x) => (x == null ? '—' : `${(x / 1000).toFixed(1)} 秒`);
  if (metrics && metrics.translation && metrics.translation.n) {
    const t = metrics.translation; const f = metrics.firstText;
    const level = t.p50 > 4000 ? 'warn' : 'pass';
    add('延迟', '说完 → 译文出现', level, `中位数 ${fmt(t.p50)}，90% 在 ${fmt(t.p90)} 以内（${t.n} 句）`,
      level === 'warn' ? '延迟偏高：检查网络往返；Zoom 模式可关闭“省流”以显示流式译文；或改用火山同传。' : '');
    if (f && f.n) add('延迟', '开口 → 首字出现', f.p50 > 2500 ? 'warn' : 'pass', `中位数 ${fmt(f.p50)}，90% 在 ${fmt(f.p90)} 以内`);
  } else {
    add('延迟', '实测延迟', 'warn', '本次运行还没有足够的数据', '开始翻译并说几句话后再运行自检，即可看到实测延迟。');
  }
  return results;
}

function checkRecognizer(provider) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const s = provider.createRecognizer({ language: 'zh-CN', candidates: ['zh-CN', 'en-US'], pair: 'zh-en', direction: 'zh>en', vocabulary: [], glossary: [] });
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { s.close(500); } catch (_) { /* ignore */ } resolve(r); };
    const timer = setTimeout(() => finish(['fail', '连接超时（15 秒）', '请检查网络；公司网络可能拦截了 WebSocket（wss）连接。']), 15000);
    s.on('ready', () => {
      s.sendAudio(Buffer.alloc(3200));
      finish(['pass', `连接正常（握手 ${Date.now() - t0} ms）`]);
    });
    s.on('error', (info) => finish(['fail', info.text, info.kind === 'auth' ? '请确认凭证正确，并已开通对应服务。' : '']));
    s.on('closed', () => finish(['fail', '连接被服务端关闭']));
    s.connect().catch((e) => finish(['fail', String(e.message || e)]));
  });
}

function zhStatus(s) {
  return { granted: '已授权', denied: '已拒绝', restricted: '受限制', 'not-determined': '尚未询问', unknown: '未知' }[s] || s;
}

module.exports = { runSelfCheck };
