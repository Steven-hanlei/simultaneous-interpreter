'use strict';
/**
 * 识别结果 → 字幕记录 → 翻译 的处理管线。
 *  - 语言判定始终限定在当前语言对内（中日模式只产生中日字幕，以此类推）
 *  - 流式译文：只翻译“已说完的分句”，并且只增不改，减少字幕跳动；整句结束后用整句译文校正
 *  - 回声去重：我方麦克风收到的对方声音（扬声器外放）不重复显示
 *  - 会话轮换/重连造成的重复句去除；发言者真实重复的句子（间隔较远）保留
 *  - 术语：识别后按词库纠错，翻译时按固定译法
 */
const { EventEmitter } = require('events');
const L = require('../shared/lang');

const PARTIAL_MIN_GAP_MS = 700;

class Pipeline extends EventEmitter {
  constructor({ store, provider, getProvider, logger, getSettings }) {
    super();
    this.store = store;
    this.getProvider = getProvider || (() => provider);
    this.metrics = { firstText: [], asrFinal: [], translation: [] };
    this.awaitTimers = new Map();
    this.logger = logger;
    this.getSettings = getSettings;
    this.glossary = [];
    this.partialState = new Map(); // entry id -> { from, inflight, at }
    this.translateOk = null;
  }

  setGlossary(text) { this.glossary = L.parseGlossary(text); }

  prepare(text) {
    const corrected = L.applyCorrections(L.cleanText(text), this.glossary);
    return corrected.text;
  }

  langFor(text, serviceLang, pair, direction) {
    if (direction && direction !== 'auto') {
      const [src, tgt] = direction.split('>');
      return { src, tgt, ambiguous: false };
    }
    return L.decideLanguage(text, serviceLang, pair);
  }

  // ---------- 中间结果 ----------
  onDelta(channel, ev) {
    const text = this.prepare(ev.text);
    const existing = this.store.getByKey(ev.key);
    if (existing && existing.finalText) return; // 已有最终结果，迟到的中间结果忽略
    if (!L.hasWords(text)) return; // 不创建空白记录
    const lang = ev.srcLang && ev.tgtLang ? { src: ev.srcLang, tgt: ev.tgtLang, ambiguous: false } : this.langFor(text, null, ev.pair, ev.direction);
    const e = this.store.upsert(ev.key, {
      channel, ts: existing ? existing.ts : ev.at, pair: ev.pair, direction: ev.direction,
      firstDeltaAt: existing ? existing.firstDeltaAt : ev.at,
      src: text, srcLang: lang.src, tgtLang: lang.tgt, ambiguous: lang.ambiguous, status: 'listening',
    });
    // 端到端同传服务自带流式译文，不再单独翻译中间结果
    if (!this.getSettings().saveMode && !this.getProvider().endToEnd) this.maybeTranslatePartial(e);
  }

  maybeTranslatePartial(e) {
    const st = this.partialState.get(e.id) || { from: '', inflight: false, at: 0 };
    this.partialState.set(e.id, st);
    if (st.inflight || Date.now() - st.at < PARTIAL_MIN_GAP_MS) return;
    let ended = L.endedUpTo(e.src);
    // 长句一直没有标点时，按时间先给出整段的临时译文，避免长时间只看到原文
    if (!ended && L.textUnits(e.src).length >= 12 && Date.now() - (st.at || e.firstDeltaAt || 0) >= 1500) ended = e.src.length;
    if (!ended) return;
    const prefix = e.src.slice(0, ended);
    if (prefix.length <= st.from.length + 1) return;
    st.inflight = true;
    st.at = Date.now();
    const { srcLang, tgtLang } = e;
    this.translate(prefix, srcLang, tgtLang, { timeoutMs: 6000 })
      .then((out) => {
        const cur = this.store.entries.get(e.id);
        if (!cur || cur.finalText || cur.srcLang !== srcLang) return; // 已有最终译文，不再覆盖
        st.from = prefix;
        this.store.update(e.id, { tgt: out.text, tgtPartial: true });
      })
      .catch((err) => this.noteTranslateError(err, false))
      .finally(() => { st.inflight = false; });
  }

  // ---------- 最终结果 ----------
  onFinal(channel, ev) {
    const text = this.prepare(ev.text);
    const existing = this.store.getByKey(ev.key);
    if (!L.hasWords(text)) {
      if (existing) this.store.remove(existing.id);
      return;
    }
    const now = Date.now();
    // 回声：我方麦克风收到了对方（系统声音）的内容
    if (channel === 'self') {
      const peers = this.store.recentFinals('peer', ev.startAt - 8000).map((x) => ({ text: x.finalText, start: x.startAt, end: x.endAt }));
      if (L.isEcho({ text, start: ev.startAt, end: ev.endAt }, peers)) {
        this.logger.info('pipeline', '我方识别结果与对方发言重合，判定为扬声器回声，已忽略');
        if (existing) this.store.remove(existing.id);
        return;
      }
    } else {
      // 对方结果晚到：删除此前被当作我方发言记录下来的回声
      const selfs = this.store.recentFinals('self', ev.startAt - 8000);
      for (const s of selfs) {
        if (L.isEcho({ text: s.finalText, start: s.startAt, end: s.endAt }, [{ text, start: ev.startAt, end: ev.endAt }])) {
          this.logger.info('pipeline', '删除先前记录的扬声器回声');
          this.store.remove(s.id);
        }
      }
    }
    // 会话轮换 / 重连的重叠音频造成的重复
    const sessionOf = (k) => String(k).split(':')[0];
    const dup = this.store.recentFinals(channel, now - 4000).find((x) => sessionOf(x.key) !== sessionOf(ev.key) && L.similarText(x.finalText, text));
    if (dup) {
      this.logger.info('pipeline', '会话切换产生的重复句，已合并');
      if (existing) this.store.remove(existing.id);
      return;
    }

    const [pa, pb] = L.PAIRS[ev.pair] || L.PAIRS['zh-ja'];
    const provided = ev.srcLang && ev.tgtLang && ev.srcLang !== ev.tgtLang && [pa, pb].includes(ev.srcLang) && [pa, pb].includes(ev.tgtLang);
    const lang = provided ? { src: ev.srcLang, tgt: ev.tgtLang, ambiguous: false } : this.langFor(text, ev.language, ev.pair, ev.direction);
    if (provided && ev.pair === 'zh-ja') lang.ambiguous = L.decideLanguage(text, ev.srcLang, 'zh-ja').ambiguous;
    const e = this.store.upsert(ev.key, {
      channel, ts: existing ? existing.ts : ev.startAt || ev.at, pair: ev.pair,
      src: text, finalText: text, srcLang: lang.src, tgtLang: lang.tgt, ambiguous: lang.ambiguous,
      startAt: ev.startAt, endAt: ev.endAt, asrFinalAt: ev.at,
      status: existing && existing.tgtFinal ? 'final' : 'translating',
      // 语言判定变化时，旧的中间译文作废
      tgt: existing && existing.srcLang === lang.src ? existing.tgt : '',
    });
    this.logger.content('pipeline', `${channel} 最终结果 ${lang.src}->${lang.tgt}`, text);
    this.record('firstText', (e.firstDeltaAt || ev.at) - ev.startAt);
    this.record('asrFinal', ev.at - ev.endAt);
    if (ev.awaitTranslation) {
      // 端到端同传：译文由服务端返回（tfinal），设置超时兜底
      if (e.tgtFinal) { this.finishTranslation(e, e.tgt); return; }
      clearTimeout(this.awaitTimers.get(e.id));
      this.awaitTimers.set(e.id, setTimeout(() => {
        this.awaitTimers.delete(e.id);
        const cur = this.store.entries.get(e.id);
        if (cur && cur.status === 'translating') {
          if (cur.tgt) this.store.update(e.id, { status: 'final', tgtPartial: false });
          else this.store.update(e.id, { status: 'error', error: '未收到同传译文（超时 10 秒）' });
        }
      }, 10000));
      return;
    }
    this.translateFinal(e.id, text, lang.src, lang.tgt, 0);
  }

  // ---------- 端到端同传：服务端返回的译文 ----------
  onTranslationDelta(channel, ev) {
    const e = this.store.getByKey(ev.key);
    if (!e || e.tgtFinal) return;
    const text = L.cleanText(ev.text);
    if (!L.hasWords(text)) return;
    this.store.update(e.id, { tgt: text, tgtPartial: true });
  }

  onTranslationFinal(channel, ev) {
    const e = this.store.getByKey(ev.key);
    const text = L.cleanText(ev.text);
    if (!e) return;
    if (!L.hasWords(text)) {
      if (e.finalText && !e.tgt) this.store.update(e.id, { status: 'error', error: '同传服务未返回译文' });
      return;
    }
    if (!e.finalText) { // 译文先于原文定稿到达
      this.store.update(e.id, { tgt: text, tgtPartial: false, tgtFinal: true });
      return;
    }
    this.finishTranslation(e, text);
  }

  finishTranslation(e, text) {
    clearTimeout(this.awaitTimers.get(e.id));
    this.awaitTimers.delete(e.id);
    const missing = L.missingNumbers(e.finalText, text);
    this.store.update(e.id, { tgt: text, tgtPartial: false, tgtFinal: true, status: 'final', error: '', warn: missing.length ? `请核对数字：${missing.join('、')}` : '' });
    if (e.endAt) this.record('translation', Date.now() - e.endAt);
    this.noteTranslateOk();
  }

  onDiscard(channel, ev) {
    const e = this.store.getByKey(ev.key);
    if (e) this.store.remove(e.id);
  }

  // ---------- 延迟统计 ----------
  record(kind, ms) {
    if (!Number.isFinite(ms) || ms < 0 || ms > 60000) return;
    const arr = this.metrics[kind];
    arr.push(ms);
    if (arr.length > 60) arr.shift();
    clearTimeout(this.metricsTimer);
    this.metricsTimer = setTimeout(() => this.emit('metrics', this.metricsSummary()), 200);
  }

  metricsSummary() {
    const q = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };
    const out = { provider: this.getProvider().id };
    for (const [k, arr] of Object.entries(this.metrics)) out[k] = { n: arr.length, p50: q(arr, 0.5), p90: q(arr, 0.9) };
    return out;
  }

  resetMetrics() { this.metrics = { firstText: [], asrFinal: [], translation: [] }; this.emit('metrics', this.metricsSummary()); }

  /** 会话结束（切换模式、重连、停止）时，仍停留在“识别中”的句子按已识别内容收尾，不会卡住或丢失 */
  finalizeSession(channel, uid) {
    for (const e of this.store.list()) {
      if (e.channel !== channel || e.status !== 'listening' || !String(e.key).startsWith(uid + ':')) continue;
      this.logger.info('pipeline', '会话结束，未完成的句子按已识别内容收尾');
      if (this.getProvider().endToEnd) {
        // 端到端同传：会话已结束，不会再有译文；保留已识别原文与已有译文
        this.store.update(e.id, { finalText: e.src, status: 'final', tgtPartial: false, warn: e.tgt ? '' : '切换时中断，这句未翻译' });
        continue;
      }
      this.onFinal(channel, { key: e.key, text: e.src, language: null, pair: e.pair, direction: e.direction || 'auto', at: Date.now(), startAt: e.ts, endAt: Date.now() });
    }
  }

  translateFinal(id, text, src, tgt, attempt) {
    this.translate(text, src, tgt, { timeoutMs: 10000 })
      .then((out) => {
        const cur = this.store.entries.get(id);
        if (!cur || cur.finalText !== text) return;
        const missing = L.missingNumbers(text, out.text);
        this.store.update(id, {
          tgt: out.text, tgtPartial: false, status: 'final', error: '',
          warn: missing.length ? `请核对数字：${missing.join('、')}` : '',
        });
        if (cur.endAt) this.record('translation', Date.now() - cur.endAt);
        this.noteTranslateOk();
      })
      .catch((err) => {
        const info = this.noteTranslateError(err, true);
        const cur = this.store.entries.get(id);
        if (!cur || cur.finalText !== text) return;
        if (info.retry && attempt < 2) {
          this.store.update(id, { status: 'translating', error: `${info.text}（重试中）` });
          setTimeout(() => this.translateFinal(id, text, src, tgt, attempt + 1), 1200 * (attempt + 1));
        } else {
          this.store.update(id, { status: 'error', error: info.text });
        }
      });
  }

  /** 带术语保护的翻译 */
  async translate(text, src, tgt, opts) {
    const protectedText = L.protectTerms(text, this.glossary);
    const srcLoc = L.LOCALES[src];
    const tgtLoc = L.LOCALES[tgt];
    let out = await this.getProvider().translate(protectedText.text, srcLoc, tgtLoc, opts);
    if (protectedText.slots.length) {
      const allKept = protectedText.slots.every((s) => new RegExp(`[⟦\\[【［]\\s*${s.id}\\s*[⟧\\]】］]`).test(out));
      if (allKept) out = L.restoreTerms(out, protectedText.slots);
      else out = await this.getProvider().translate(text, srcLoc, tgtLoc, opts); // 占位符被改动时退回普通翻译
    }
    return { text: String(out).trim() };
  }

  noteTranslateOk() {
    if (this.translateOk !== true) {
      this.translateOk = true;
      this.emit('service', { translate: 'ok' });
    }
  }

  noteTranslateError(err, isFinal) {
    const { classify } = require('./errors');
    const info = classify(err);
    this.logger.warn('translate', `翻译失败（${isFinal ? '整句' : '分句'}）：${info.kind}`, err && err.message);
    if (isFinal || !info.retry) {
      this.translateOk = false;
      this.emit('service', { translate: 'error', kind: info.kind, text: info.text });
    }
    return info;
  }
}

module.exports = { Pipeline };
