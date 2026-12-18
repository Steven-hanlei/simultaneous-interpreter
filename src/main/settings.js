'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  provider: 'volc',
  channels: {
    self: { enabled: true, deviceId: 'default', deviceLabel: '', pair: 'zh-ja', direction: 'auto', processing: true },
    peer: { enabled: true, deviceId: 'system', deviceLabel: '系统声音（电脑播放的声音）', pair: 'zh-ja', direction: 'auto', processing: false },
  },
  fontSize: 26,
  theme: 'dark',
  saveMode: false,
  historyMode: false,
  sideCollapsed: false,
  autoStart: true,
  closeToTray: true,
  meetingDetect: true,
  trayHintShown: false,
  update: { auto: true, repo: '', skipVersion: '', lastCheck: 0, cleanupFile: '' },
  alwaysOnTop: false,
  hotwords: [],
  glossary: '',
  archive: true,
  logContent: false,
  projector: { displayId: null, fontSize: 44, lines: 4 },
  float: { bounds: null, fontSize: 28, opacity: 0.85 },
  windowBounds: null,
  // 企业账号（企业微信扫码登录）：登录后同传与纪要由公司服务器统一提供；登录凭证加密保存在 secrets（entToken）
  enterprise: { url: '', user: null, expiresAt: 0 },
  privacyAcknowledged: false,
  // 纪要模型按顺序使用：前一个额度用完 / 未开通时自动换下一个（火山方舟各模型分别有免费额度）
  // auto：点击“停止”后自动生成纪要；live：会议进行中也每 intervalSec 秒更新（默认关闭，较费额度）
  minutes: { auto: true, live: false, provider: 'ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: '', lang: 'zh', includeTranscript: true, intervalSec: 45 },
};
const ARK_MODELS = [
  'doubao-seed-2-2-turbo-261215',
  'deepseek-v4-1-flash-261214',
  'glm-5-4-261123',
  'deepseek-v4-1-flash-economy-261214',
  'deepseek-v4-flash-ga-260731',
  'glm-5-3-flash-260828',
  'coze-2-2-turbo-261215',
  'deepseek-v4-pro-ga-260813',
  'kimi-k3-1-pro-261024',
  'doubao-seed-2-1-lite-260915',
];
DEFAULTS.minutes.model = ARK_MODELS.join('\n');
const OLD_DEFAULT_MODELS = ['doubao-seed-1-6-251015', 'doubao-seed-2-1-lite-260915'];

function deepMerge(base, over) {
  if (over === null) return null; // 明确设为 null（如退出企业账号时清除成员信息）
  if (Array.isArray(base)) return Array.isArray(over) ? over : base;
  if (base && typeof base === 'object') {
    const out = { ...base };
    if (over && typeof over === 'object' && !Array.isArray(over)) {
      for (const k of Object.keys(over)) out[k] = k in base ? deepMerge(base[k], over[k]) : over[k];
    }
    return out;
  }
  return over === undefined ? base : over;
}

/**
 * 设置保存到 userData/settings.json；API Key 单独使用系统钥匙串加密（safeStorage）保存到 credentials.bin，
 * 不会写入设置文件、日志或导出记录。
 */
class SettingsStore {
  constructor(dir, safeStorage, logger) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.credFile = path.join(dir, 'credentials.bin');
    this.safeStorage = safeStorage;
    this.logger = logger;
    this.data = this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // 旧版本保存的默认纪要模型自动换成新默认值（用户自己填的模型不改）
      // 旧版本只有一个默认模型：换成新的多模型列表（用户自己改过的不动）
      if (raw.minutes && OLD_DEFAULT_MODELS.includes(String(raw.minutes.model || '').trim())) raw.minutes.model = DEFAULTS.minutes.model;
      return deepMerge(DEFAULTS, raw);
    } catch (_) {
      return JSON.parse(JSON.stringify(DEFAULTS));
    }
  }

  get() { return this.data; }

  update(patch) {
    this.data = deepMerge(this.data, patch || {});
    this.save();
    return this.data;
  }

  save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.logger && this.logger.error('settings', '保存设置失败', e.message);
    }
  }

  // ---------- 凭证（API Key 等），统一加密保存 ----------
  readSecrets() {
    try {
      const buf = fs.readFileSync(this.credFile);
      let raw;
      if (buf.slice(0, 4).toString() === 'PLN:') raw = Buffer.from(buf.slice(4).toString(), 'base64').toString('utf8');
      else raw = this.safeStorage.decryptString(buf);
      try {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
      } catch (_) { /* 旧版本只保存了一个 Zoom Key */ }
      return { zoomKey: raw };
    } catch (_) {
      return {};
    }
  }

  writeSecrets(obj) {
    const clean = {};
    for (const [k, v] of Object.entries(obj)) if (v) clean[k] = String(v).trim();
    if (!Object.keys(clean).length) { try { fs.unlinkSync(this.credFile); } catch (_) { /* ignore */ } return { secure: true }; }
    fs.mkdirSync(this.dir, { recursive: true });
    const raw = JSON.stringify(clean);
    if (this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
      fs.writeFileSync(this.credFile, this.safeStorage.encryptString(raw), { mode: 0o600 });
      return { secure: true };
    }
    fs.writeFileSync(this.credFile, 'PLN:' + Buffer.from(raw, 'utf8').toString('base64'), { mode: 0o600 });
    return { secure: false };
  }

  getSecret(name) { return this.readSecrets()[name] || ''; }

  /** 合并更新部分凭证；值为空字符串表示清除 */
  setSecrets(patch) {
    const cur = this.readSecrets();
    for (const [k, v] of Object.entries(patch)) cur[k] = v;
    return this.writeSecrets(cur);
  }

  allSecretValues() { return Object.values(this.readSecrets()).filter(Boolean); }

  // 兼容旧接口
  getApiKey() { return this.getSecret('zoomKey'); }
  setApiKey(key) { return this.setSecrets({ zoomKey: key }); }

  credentialHints() {
    const s = this.readSecrets();
    const mask = (k) => (!k ? '' : k.length > 8 ? `已保存（••••${k.slice(-4)}）` : '已保存');
    return { zoomKey: mask(s.zoomKey), volcKey: mask(s.volcKey), volcAppId: s.volcAppId ? `已保存（${s.volcAppId}）` : '', volcToken: mask(s.volcToken), youdaoAppKey: s.youdaoAppKey ? `已保存（${s.youdaoAppKey.slice(0, 6)}…）` : '', youdaoSecret: mask(s.youdaoSecret), llmKey: mask(s.llmKey), entToken: s.entToken ? '已登录' : '' };
  }

  apiKeyHint() {
    const h = this.credentialHints();
    if (h.entToken && (this.data.provider === 'volc' || this.data.provider === 'youdao')) return '企业账号';
    if (this.data.provider === 'youdao') return h.youdaoAppKey && h.youdaoSecret ? '已保存（有道）' : '';
    if (this.data.provider === 'volc') return h.volcKey || (h.volcAppId && h.volcToken ? '已保存（App ID + Token）' : '');
    return h.zoomKey;
  }
}

module.exports = { ARK_MODELS, SettingsStore, DEFAULTS };
