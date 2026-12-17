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
  privacyAcknowledged: false,
  minutes: { auto: true, provider: 'ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-2-1-lite-260915', lang: 'zh', includeTranscript: true, intervalSec: 45 },
};

function deepMerge(base, over) {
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
      if (raw.minutes && raw.minutes.model === 'doubao-seed-1-6-251015') raw.minutes.model = DEFAULTS.minutes.model;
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
    return { zoomKey: mask(s.zoomKey), volcKey: mask(s.volcKey), volcAppId: s.volcAppId ? `已保存（${s.volcAppId}）` : '', volcToken: mask(s.volcToken), llmKey: mask(s.llmKey) };
  }

  apiKeyHint() {
    const h = this.credentialHints();
    if (this.data.provider === 'volc') return h.volcKey || (h.volcAppId && h.volcToken ? '已保存（App ID + Token）' : '');
    return h.zoomKey;
  }
}

module.exports = { SettingsStore, DEFAULTS };
