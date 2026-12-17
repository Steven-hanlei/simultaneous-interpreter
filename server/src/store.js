'use strict';
/**
 * 文件存储：成员、登录凭证（只存哈希）、用量明细（按月 JSON Lines）。
 * 规模在几百人以内足够用，无需安装数据库。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const day = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10); // 按北京时间分天

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.usersFile = path.join(dir, 'users.json');
    this.sessionsFile = path.join(dir, 'sessions.json');
    this.users = this.read(this.usersFile, {});
    this.sessions = this.read(this.sessionsFile, {});
    this.pruneSessions();
  }

  read(f, def) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return def; } }
  write(f, obj) { const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, 1)); fs.renameSync(tmp, f); }

  // ---------- 成员 ----------
  upsertUser(userId, info) {
    const u = this.users[userId] || { userId, createdAt: Date.now(), disabled: false };
    Object.assign(u, info, { userId, lastLoginAt: Date.now() });
    this.users[userId] = u;
    this.write(this.usersFile, this.users);
    return u;
  }
  getUser(userId) { return this.users[userId] || null; }
  setDisabled(userId, disabled) {
    const u = this.users[userId]; if (!u) return null;
    u.disabled = !!disabled; this.write(this.usersFile, this.users);
    if (disabled) this.revokeUser(userId);
    return u;
  }

  // ---------- 登录凭证 ----------
  createSession(userId, days, device) {
    const token = 'tsk_' + crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    this.sessions[sha(token)] = { userId, createdAt: now, expiresAt: now + days * 86400e3, device: String(device || '').slice(0, 80), lastSeenAt: now };
    this.write(this.sessionsFile, this.sessions);
    return { token, expiresAt: now + days * 86400e3 };
  }
  checkToken(token) {
    if (!token) return null;
    const s = this.sessions[sha(token)];
    if (!s || s.expiresAt < Date.now()) return null;
    const u = this.users[s.userId];
    if (!u || u.disabled) return null;
    if (Date.now() - s.lastSeenAt > 3600e3) { s.lastSeenAt = Date.now(); this.write(this.sessionsFile, this.sessions); }
    return { user: u, session: s };
  }
  revokeToken(token) { delete this.sessions[sha(token)]; this.write(this.sessionsFile, this.sessions); }
  revokeUser(userId) {
    for (const [k, s] of Object.entries(this.sessions)) if (s.userId === userId) delete this.sessions[k];
    this.write(this.sessionsFile, this.sessions);
  }
  pruneSessions() {
    let n = 0;
    for (const [k, s] of Object.entries(this.sessions)) if (s.expiresAt < Date.now()) { delete this.sessions[k]; n++; }
    if (n) this.write(this.sessionsFile, this.sessions);
  }
  activeSessions() {
    const out = {};
    for (const s of Object.values(this.sessions)) if (s.expiresAt > Date.now()) out[s.userId] = (out[s.userId] || 0) + 1;
    return out;
  }

  // ---------- 用量 ----------
  /** kind: 'ast'（同传：audioSec 音频秒数、connSec 连接秒数）或 'llm'（纪要：model, inTokens, outTokens） */
  addUsage(rec) {
    const r = { t: Date.now(), ...rec };
    const f = path.join(this.dir, `usage-${day(r.t).slice(0, 7)}.jsonl`);
    fs.appendFileSync(f, JSON.stringify(r) + '\n');
  }
  /** 汇总 [from, to] 日期（含）的用量：按成员、按天 */
  usage(from, to) {
    const files = fs.readdirSync(this.dir).filter((f) => /^usage-\d{4}-\d{2}\.jsonl$/.test(f))
      .filter((f) => { const m = f.slice(6, 13); return m >= from.slice(0, 7) && m <= to.slice(0, 7); }).sort();
    const rows = new Map();
    for (const f of files) {
      for (const line of fs.readFileSync(path.join(this.dir, f), 'utf8').split('\n')) {
        if (!line) continue;
        let r; try { r = JSON.parse(line); } catch (_) { continue; }
        const d = day(r.t);
        if (d < from || d > to) continue;
        const k = `${d}|${r.userId}`;
        const row = rows.get(k) || { date: d, userId: r.userId, astSessions: 0, audioSec: 0, connSec: 0, llmCalls: 0, inTokens: 0, outTokens: 0, models: {} };
        if (r.kind === 'ast') { row.astSessions++; row.audioSec += r.audioSec || 0; row.connSec += r.connSec || 0; }
        if (r.kind === 'llm') {
          row.llmCalls++; row.inTokens += r.inTokens || 0; row.outTokens += r.outTokens || 0;
          if (r.model) row.models[r.model] = (row.models[r.model] || 0) + (r.inTokens || 0) + (r.outTokens || 0);
        }
        rows.set(k, row);
      }
    }
    return [...rows.values()].map((r) => ({ ...r, name: (this.users[r.userId] || {}).name || r.userId, department: (this.users[r.userId] || {}).department || '' }))
      .sort((a, b) => (a.date === b.date ? a.userId.localeCompare(b.userId) : b.date.localeCompare(a.date)));
  }
}

module.exports = { Store, sha, day };
