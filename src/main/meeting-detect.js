'use strict';
/**
 * 会议检测：判断电脑上是否正在开会（只读系统信息，不读取会议内容）。
 *  - Windows：系统“隐私 › 麦克风”使用记录（注册表 CapabilityAccessManager）中，
 *    LastUsedTimeStop 为 0 表示该程序正在使用麦克风；程序是会议软件或浏览器即判定为开会。
 *  - macOS：会议软件在通话期间会持有“阻止显示器休眠”电源断言（pmset -g assertions），
 *    浏览器网页会议会出现 “WebRTC has active PeerConnections”；Zoom 会议中还会运行 CptHost 进程。
 */
const { execFile } = require('child_process');

const APPS = [
  [/wemeet|tencentmeeting|voovmeeting/i, '腾讯会议'],
  [/msteams|ms-teams|\bteams\b|microsoft teams/i, 'Microsoft Teams'],
  [/zoom|cpthost/i, 'Zoom'],
  [/dingtalk|钉钉/i, '钉钉'],
  [/feishu|lark|飞书/i, '飞书'],
  [/wxwork|wecom|企业微信/i, '企业微信'],
  [/webex|ciscocollabhost/i, 'Webex'],
  [/sangfor|sundray|xinrui|信锐/i, '信锐会议'],
  [/skype/i, 'Skype'],
  [/slack/i, 'Slack'],
  [/facetime|avconferenced/i, 'FaceTime'],
  [/wechat|weixin|微信/i, '微信'],
  [/chrome|msedge|edge|firefox|safari|360se|360chrome|qqbrowser|sogouexplorer|brave|opera|arc/i, '网页会议'],
];
const SELF = /会议同传|同声传译|meeting.?interpreter|electron/i;

function appName(text) {
  if (SELF.test(text)) return null;
  for (const [re, name] of APPS) if (re.test(text)) return name;
  return null;
}

/** 解析 reg query 输出：返回正在使用麦克风的程序标识 */
function parseWindowsMicUsage(out) {
  const inUse = [];
  let key = null; let start = null; let stop = null;
  const flush = () => { if (key && start && start !== '0x0' && stop === '0x0') inUse.push(key); start = null; stop = null; };
  for (const raw of String(out).split(/\r?\n/)) {
    const line = raw.trim();
    if (/^HKEY_/i.test(line)) { flush(); key = line.split('\\').slice(-1)[0].replace(/#/g, '\\'); continue; }
    const m = line.match(/^LastUsedTime(Start|Stop)\s+REG_QWORD\s+(0x[0-9a-f]+)/i);
    if (m) { if (m[1].toLowerCase() === 'start') start = m[2].toLowerCase(); else stop = m[2].toLowerCase(); }
  }
  flush();
  return inUse;
}

/** 解析 pmset -g assertions：返回持有防休眠断言的进程与说明 */
function parseMacAssertions(out) {
  const res = [];
  for (const line of String(out).split('\n')) {
    const m = line.match(/pid\s+\d+\(([^)]+)\):.*?(PreventUserIdleDisplaySleep|PreventUserIdleSystemSleep|NoDisplaySleepAssertion|NoIdleSleepAssertion)/);
    if (!m) continue;
    const named = line.match(/named:\s*"([^"]*)"/);
    res.push({ proc: m[1], type: m[2], name: named ? named[1] : '' });
  }
  return res;
}

function decode(buf) {
  const utf = buf.toString('utf8');
  if (!utf.includes('\ufffd')) return utf;
  try { return new TextDecoder('gbk').decode(buf); } catch (_) { return utf; }
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'buffer', timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err && !stdout ? '' : decode(stdout || Buffer.alloc(0))));
  });
}

/** 返回 { inMeeting, apps: [名称] } */
async function detect() {
  const apps = new Set();
  if (process.platform === 'win32') {
    const keys = ['HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'];
    for (const k of keys) {
      const out = await run('reg', ['query', k, '/s']);
      for (const id of parseWindowsMicUsage(out)) { const n = appName(id); if (n) apps.add(n); }
    }
  } else if (process.platform === 'darwin') {
    const out = await run('/usr/bin/pmset', ['-g', 'assertions']);
    for (const a of parseMacAssertions(out)) {
      const browser = /chrome|edge|firefox|safari|arc|brave|opera/i.test(a.proc);
      if (browser) { if (/webrtc|peerconnection|video wake lock|meet/i.test(a.name)) apps.add('网页会议'); continue; }
      const n = appName(`${a.proc} ${a.name}`);
      if (n && n !== '网页会议') apps.add(n);
    }
    const ps = await run('/bin/ps', ['-Axo', 'comm']);
    if (/CptHost/.test(ps)) apps.add('Zoom');
  }
  return { inMeeting: apps.size > 0, apps: [...apps] };
}

/**
 * 定时检测；从“未开会”变为“开会中”时回调一次（同一场会议不重复提醒）。
 */
class MeetingWatcher {
  constructor({ onMeetingStart, isEnabled, isTranslating, logger, intervalMs = 10000 }) {
    Object.assign(this, { onMeetingStart, isEnabled, isTranslating, logger, intervalMs });
    this.inMeeting = false; this.timer = null; this.busy = false; this.lastNotify = 0;
  }

  start() { if (!this.timer && (process.platform === 'win32' || process.platform === 'darwin')) this.timer = setInterval(() => this.tick(), this.intervalMs); }
  stop() { clearInterval(this.timer); this.timer = null; }

  async tick() {
    if (this.busy || !this.isEnabled()) return;
    this.busy = true;
    try {
      const r = await detect();
      if (r.inMeeting && !this.inMeeting) {
        this.logger.info('meeting', `检测到会议：${r.apps.join('、')}`);
        if (!this.isTranslating() && Date.now() - this.lastNotify > 10 * 60 * 1000) { this.lastNotify = Date.now(); this.onMeetingStart(r.apps); }
      } else if (!r.inMeeting && this.inMeeting) {
        this.logger.info('meeting', '会议已结束');
      }
      this.inMeeting = r.inMeeting;
    } catch (e) {
      this.logger.warn('meeting', '会议检测出错', e.message);
    } finally { this.busy = false; }
  }
}

module.exports = { MeetingWatcher, detect, parseWindowsMicUsage, parseMacAssertions, appName };
