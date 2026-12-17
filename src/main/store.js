'use strict';
/**
 * 字幕记录存储：
 *  - 每段发言一条记录，流式中间结果与最终结果更新同一条（按识别条目 key），不会重复追加
 *  - 没有文字的记录不会创建；最终结果为空时删除中间记录
 *  - 变化合并为批次（约 60 ms）推送到所有窗口，主窗口/悬浮字幕/投屏内容一致
 *  - 留档：最终结果按行写入 userData/records/<会议开始时间>.jsonl
 */
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const I18N = require('../shared/i18n');
const tr = (x) => I18N.tr(x);

let idSeq = 0;

class TranscriptStore extends EventEmitter {
  constructor({ recordsDir, logger, getSettings }) {
    super();
    this.recordsDir = recordsDir;
    this.logger = logger;
    this.getSettings = getSettings;
    this.entries = new Map(); // id -> entry
    this.order = [];
    this.byKey = new Map(); // key -> id
    this.pending = new Map(); // id -> entry|null (null = removed)
    this.flushTimer = null;
    this.archiveFile = null;
    this.archived = new Set();
  }

  newMeeting() {
    this.meetingStart = Date.now() - 1000;
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.jsonl`;
    this.archiveFile = path.join(this.recordsDir, name);
  }

  getByKey(key) {
    const id = this.byKey.get(key);
    return id ? this.entries.get(id) : null;
  }

  /** 创建或更新一条记录 */
  upsert(key, patch) {
    let e = this.getByKey(key);
    if (!e) {
      e = {
        id: `e${Date.now().toString(36)}${(++idSeq).toString(36)}`,
        key,
        channel: patch.channel,
        ts: patch.ts || Date.now(),
        src: '', tgt: '', srcLang: null, tgtLang: null, pair: null,
        ambiguous: false, status: 'listening', tgtPartial: false, error: '', warn: '', rev: 0,
      };
      this.entries.set(e.id, e);
      this.order.push(e.id);
      this.byKey.set(key, e.id);
    }
    Object.assign(e, patch);
    e.rev++;
    this.queue(e.id, e);
    return e;
  }

  update(id, patch) {
    const e = this.entries.get(id);
    if (!e) return null;
    Object.assign(e, patch);
    e.rev++;
    this.queue(id, e);
    if (e.status === 'final' || e.status === 'error') this.archive(e);
    return e;
  }

  remove(id) {
    const e = this.entries.get(id);
    if (!e) return;
    this.entries.delete(id);
    this.byKey.delete(e.key);
    const i = this.order.lastIndexOf(id);
    if (i >= 0) this.order.splice(i, 1);
    this.queue(id, null);
  }

  clear() {
    this.entries.clear();
    this.order = [];
    this.byKey.clear();
    this.pending.clear();
    this.emit('reset', []);
  }

  list() { return this.order.map((id) => this.entries.get(id)).filter(Boolean); }

  recentFinals(channel, sinceMs) {
    const out = [];
    for (let i = this.order.length - 1; i >= 0; i--) {
      const e = this.entries.get(this.order[i]);
      if (!e) continue;
      if ((e.endAt || e.ts) < sinceMs) break;
      if (e.channel === channel && e.finalText) out.push(e);
    }
    return out;
  }

  queue(id, e) {
    this.pending.set(id, e ? { ...e } : null);
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 60);
  }

  flush() {
    this.flushTimer = null;
    if (!this.pending.size) return;
    const upserts = []; const removes = [];
    for (const [id, e] of this.pending) { if (e) upserts.push(e); else removes.push(id); }
    this.pending.clear();
    this.emit('batch', { upserts, removes });
  }

  archive(e) {
    const s = this.getSettings();
    if (!s.archive || !this.archiveFile) return;
    try {
      fs.mkdirSync(this.recordsDir, { recursive: true });
      const line = JSON.stringify({
        id: e.id, channel: e.channel, ts: e.ts, srcLang: e.srcLang, tgtLang: e.tgtLang, src: e.src, tgt: e.tgt,
        status: e.status, rev: this.archived.has(e.id) ? 'update' : 'new',
      });
      this.archived.add(e.id);
      fs.appendFileSync(this.archiveFile, line + '\n');
    } catch (err) {
      this.logger.warn('store', '留档写入失败', err.message);
    }
  }

  // ---------- 导出 ----------
  exportAs(format) {
    const items = this.list().filter((e) => e.src);
    const who = (e) => tr(e.channel === 'self' ? '我方' : '对方');
    const en = I18N.getLang() === 'en';
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
    const date = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
    const names = { zh: tr('中文'), ja: tr('日语'), en: tr('英语'), ko: tr('韩语') };
    const untranslated = tr('（未翻译）');
    if (format === 'json') {
      return JSON.stringify(items.map((e) => ({ speaker: who(e), time: new Date(e.ts).toISOString(), sourceLanguage: e.srcLang, targetLanguage: e.tgtLang, source: e.src, translation: e.tgt })), null, 2);
    }
    if (format === 'csv') {
      const q = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
      const rows = [tr('发言方,日期,时间,原文语言,原文,译文语言,译文')];
      for (const e of items) rows.push([who(e), date(e.ts), clock(e.ts), names[e.srcLang] || '', e.src, names[e.tgtLang] || '', e.tgt].map(q).join(','));
      return '﻿' + rows.join('\r\n');
    }
    if (format === 'md') {
      const first = items[0] ? items[0].ts : Date.now();
      const out = [en ? `# Bilingual meeting transcript ${date(first)}` : `# 会议双语记录 ${date(first)}`, ''];
      for (const e of items) {
        out.push(`**${who(e)}** ${clock(e.ts)}  `);
        out.push(`${e.tgt || untranslated}  `);
        out.push(`> ${e.src}`);
        out.push('');
      }
      return out.join('\n');
    }
    if (format === 'srt' || format === 'vtt') {
      const t0 = items[0] ? items[0].ts : Date.now();
      const stamp = (ms) => {
        const v = Math.max(0, ms);
        const h = Math.floor(v / 3600000); const m = Math.floor((v % 3600000) / 60000);
        const sec = Math.floor((v % 60000) / 1000); const mm = v % 1000;
        return `${pad(h)}:${pad(m)}:${pad(sec)}${format === 'srt' ? ',' : '.'}${pad(mm, 3)}`;
      };
      const out = format === 'vtt' ? ['WEBVTT', ''] : [];
      items.forEach((e, i) => {
        const start = (e.startAt || e.ts) - t0;
        const end = Math.max(start + 1500, (e.endAt || e.ts + 3000) - t0);
        if (format === 'srt') out.push(String(i + 1));
        out.push(`${stamp(start)} --> ${stamp(end)}`);
        out.push(`${who(e)}${en ? ': ' : '：'}${e.tgt || ''}`);
        out.push(e.src);
        out.push('');
      });
      return out.join('\n');
    }
    // txt
    const out = [];
    for (const e of items) {
      out.push(`[${date(e.ts)} ${clock(e.ts)}] ${who(e)}`);
      out.push(en ? `Original (${names[e.srcLang] || ''}): ${e.src}` : `原文（${names[e.srcLang] || ''}）：${e.src}`);
      out.push(en ? `Translation (${names[e.tgtLang] || ''}): ${e.tgt || untranslated}` : `译文（${names[e.tgtLang] || ''}）：${e.tgt || untranslated}`);
      out.push('');
    }
    return out.join('\r\n');
  }
}

module.exports = { TranscriptStore };
