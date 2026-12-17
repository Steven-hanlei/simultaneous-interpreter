'use strict';
const fs = require('fs');
const path = require('path');

/**
 * 日志：按天写入 userData/logs。
 * - 自动脱敏：API Key、Bearer 令牌、x-api-key 一律替换为 ***。
 * - 默认不记录会议内容；文本类内容通过 logger.content() 记录，只有用户在设置中开启后才写入原文，否则只写长度。
 */
class Logger {
  constructor(dir) {
    this.dir = dir;
    this.secrets = new Set();
    this.includeContent = false;
    this.recent = [];
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* ignore */ }
    this.cleanup();
  }

  addSecret(s) { if (s && s.length >= 6) this.secrets.add(s); }
  removeSecret(s) { this.secrets.delete(s); }

  file() {
    const d = new Date();
    const name = `app-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.log`;
    return path.join(this.dir, name);
  }

  redact(s) {
    let out = String(s);
    for (const sec of this.secrets) out = out.split(sec).join('***');
    out = out.replace(/(Bearer\s+)[A-Za-z0-9._\-~+/=]{8,}/gi, '$1***');
    out = out.replace(/(x-api-key["'\s:=]+)[A-Za-z0-9._\-~+/=]{8,}/gi, '$1***');
    out = out.replace(/(api[_-]?key["'\s:=]+)[A-Za-z0-9._\-~+/=]{8,}/gi, '$1***');
    return out;
  }

  write(level, scope, msg, extra) {
    let line = `${new Date().toISOString()} [${level}] [${scope}] ${msg}`;
    if (extra !== undefined) {
      try { line += ' ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)); } catch (_) { /* ignore */ }
    }
    line = this.redact(line);
    this.recent.push(line);
    if (this.recent.length > 300) this.recent.shift();
    try { fs.appendFileSync(this.file(), line + '\n'); } catch (_) { /* ignore */ }
    if (process.env.MI_DEBUG) console.log(line);
  }

  info(scope, msg, extra) { this.write('INFO', scope, msg, extra); }
  warn(scope, msg, extra) { this.write('WARN', scope, msg, extra); }
  error(scope, msg, extra) { this.write('ERROR', scope, msg, extra); }

  /** 会议内容：默认只记录长度 */
  content(scope, label, text) {
    if (this.includeContent) this.write('TEXT', scope, label, String(text));
    else this.write('TEXT', scope, label, `(内容未记录，${String(text || '').length} 字)`);
  }

  cleanup() {
    try {
      const files = fs.readdirSync(this.dir).filter((f) => f.startsWith('app-') && f.endsWith('.log')).sort();
      while (files.length > 14) fs.unlinkSync(path.join(this.dir, files.shift()));
    } catch (_) { /* ignore */ }
  }
}

module.exports = { Logger };
