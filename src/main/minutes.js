'use strict';
/**
 * 会议纪要：把本场会议的双语记录交给大模型总结，导出 Word / TXT。
 *  - 默认使用火山方舟（豆包大模型，OpenAI 兼容接口），也可填写任意 OpenAI 兼容服务
 *  - 只依据记录内容总结，不编造；金额、数量、日期、型号、货号原样保留
 *  - 长会议分段总结再合并，避免超出模型上下文
 */
const fs = require('fs');
const path = require('path');
const MD = require('../shared/md');
const { classify } = require('./errors');

const ARK_BASE = 'https://ark.cn-beijing.volces.com/api/v3';
const CHUNK_CHARS = 18000;
const LANG_NAMES = { zh: '中文', ja: '日语', en: '英语', ko: '韩语' };
const OUT_LANG = { zh: '简体中文', ja: '日本語', en: 'English', ko: '한국어' };

const pad = (n) => String(n).padStart(2, '0');
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const dateStr = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const who = (e) => (e.channel === 'self' ? '我方' : '对方');

/** 本场会议的有效记录（有原文） */
function meetingEntries(store) {
  const since = store.meetingStart || 0;
  return store.list().filter((e) => e.src && (e.ts || 0) >= since);
}

function meetingInfo(entries) {
  if (!entries.length) return null;
  const start = entries[0].ts;
  const last = entries[entries.length - 1];
  const end = last.endAt || last.ts;
  const langs = new Set();
  for (const e of entries) { if (e.srcLang) langs.add(e.srcLang); }
  const count = { self: 0, peer: 0 };
  for (const e of entries) count[e.channel === 'self' ? 'self' : 'peer']++;
  return { start, end, minutes: Math.max(1, Math.round((end - start) / 60000)), sentences: entries.length, langs: [...langs].map((l) => LANG_NAMES[l] || l), langCodes: [...langs], count };
}

/** 发给大模型的记录：中文为主，外语原文附在后面以便核对人名、数字 */
function transcriptLines(entries) {
  return entries.map((e) => {
    if (e.srcLang === 'zh' || !e.tgt || e.tgtLang !== 'zh') return `[${clock(e.ts)}] ${who(e)}：${e.src}`;
    return `[${clock(e.ts)}] ${who(e)}：${e.tgt}（原文${LANG_NAMES[e.srcLang] || ''}：${e.src}）`;
  });
}

function chunk(lines, size = CHUNK_CHARS) {
  const out = []; let cur = []; let n = 0;
  for (const l of lines) {
    if (n + l.length > size && cur.length) { out.push(cur); cur = []; n = 0; }
    cur.push(l); n += l.length + 1;
  }
  if (cur.length) out.push(cur);
  return out;
}

function systemPrompt(lang) {
  const outLang = OUT_LANG[lang] || OUT_LANG.zh;
  return `你是专业的商务会议记录员，负责根据会议的实时同传记录撰写会议纪要。
规则：
1. 只依据记录内容，不得编造记录中没有的事实、人名、数字或结论；记录不清楚的地方标注“（待确认）”。
2. 金额、数量、单价、折扣、日期、规格、型号、货号等必须与记录完全一致，不得换算或四舍五入。
3. 发言方只用“我方”“对方”称呼，除非记录中明确出现了人名或公司名。
4. 同传记录可能有识别错误或重复，请合并同义内容，去掉寒暄和口头语。
5. 使用 ${outLang} 撰写，语言简洁、正式。
6. 只输出 Markdown，严格使用以下结构（某部分没有内容时写“无”）：

## 会议概要
（3–5 句话概括会议目的、主要内容和结果）

## 主要议题与讨论
### 议题一：……
- 我方：……
- 对方：……
- 结论：……

## 达成的决定
- ……

## 待办事项
| 事项 | 负责方 | 截止时间 |
|---|---|---|
| …… | 我方/对方/双方 | 记录中提到的时间，未提到写“未提及” |

## 关键数据
| 项目 | 内容 |
|---|---|
| …… | …… |

## 未决问题与后续跟进
- ……`;
}

/** “模型 ID”一栏可以填多个（每行一个，或用逗号分隔），按顺序使用 */
function parseModels(v) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\n,，;；]+/)).map((x) => String(x).trim()).filter(Boolean);
  return [...new Set(list)];
}

/** 方舟等服务的错误：额度用完 / 模型未开通 → 换下一个模型；限流、过载等临时错误不换 */
function modelUnavailable(status, code, msg) {
  const t = `${code || ''} ${msg || ''}`;
  if (/QuotaExceeded|SetLimitExceeded|AccountQuotaExceeded|FreeTrialExhausted|free (trial )?quota|quota (has been )?(exhausted|exceeded)|exhausted its|inference limit|额度.*(用完|耗尽|已消耗)/i.test(t)) return 'quota';
  if (/AccountOverdue|InsufficientBalance|Arrears|余额不足|欠费/i.test(t)) return 'balance';
  if (status === 404 || /InvalidEndpointOrModel|ModelNotOpen|NotOpen|ModelNotFound|model.*(not ?found|does not exist|not (been )?activated|not open)|未开通/i.test(t)) return 'notOpen';
  return '';
}
const UNAVAILABLE_TEXT = { quota: '额度已用完', balance: '账户余额不足', notOpen: '不存在或未开通' };
const SKIP_MS = { quota: 6 * 3600e3, balance: 30 * 60e3, notOpen: 30 * 60e3 };

class LlmClient {
  constructor({ getConfig, getKey, net, logger, onSwitch }) {
    this.getConfig = getConfig; this.getKey = getKey; this.net = net;
    this.logger = logger; this.onSwitch = onSwitch;
    this.skip = new Map(); // 模型 → { until, why }
    this.lastModel = '';
  }

  models() { return parseModels(this.getConfig().model); }

  /** 依次尝试各个模型：额度用完或未开通时自动换下一个 */
  async chat(messages, opts = {}) {
    const list = this.models();
    if (!list.length) { const e = new Error('尚未填写纪要模型 ID：请在“设置 › 会议纪要”中填写。'); e.status = 400; e.friendly = true; throw e; }
    const now = Date.now();
    // 先用可用的模型；都被跳过时再全部试一遍（额度可能已恢复）
    const usable = list.filter((m) => !(this.skip.get(m) && this.skip.get(m).until > now));
    const order = usable.length ? usable : list;
    const failed = [];
    for (const model of order) {
      try {
        const out = await this.chatWith(model, messages, opts);
        const from = failed.length ? failed[failed.length - 1].model : this.lastModel;
        if (from && from !== model && this.onSwitch) this.onSwitch(from, model, failed);
        this.skip.delete(model);
        this.lastModel = model;
        return out;
      } catch (e) {
        if (!e.unavailable) throw e;
        this.skip.set(model, { until: Date.now() + SKIP_MS[e.unavailable], why: e.unavailable });
        failed.push({ model, why: e.unavailable });
        if (this.logger) this.logger.warn('minutes', `纪要模型 ${model} ${UNAVAILABLE_TEXT[e.unavailable]}，${order.indexOf(model) < order.length - 1 ? '自动换下一个模型' : '没有可换的模型了'}`);
      }
    }
    const detail = failed.map((f) => `${f.model} ${UNAVAILABLE_TEXT[f.why]}`).join('；');
    const e = new Error(`纪要模型都不可用：${detail}。请在火山方舟“开通管理”中开通其他模型，并把模型 ID 加到“设置 › 会议纪要 › 模型 ID”（每行一个，按顺序使用）。`);
    e.status = 429; e.friendly = true; e.allUnavailable = true; throw e;
  }

  /** 逐个测试已填写的模型 */
  async testAll() {
    const out = [];
    for (const model of this.models()) {
      const t0 = Date.now();
      try {
        const text = await this.chatWith(model, [{ role: 'user', content: '请只回复“连接正常”四个字。' }], { maxTokens: 20 });
        this.skip.delete(model);
        out.push({ model, ok: true, ms: Date.now() - t0, text: text.slice(0, 20) });
      } catch (e) {
        if (e.unavailable) this.skip.set(model, { until: Date.now() + SKIP_MS[e.unavailable], why: e.unavailable });
        out.push({ model, ok: false, why: e.unavailable ? UNAVAILABLE_TEXT[e.unavailable] : friendlyError(e).text });
      }
    }
    return out;
  }

  /** 读取服务上的模型列表（OpenAI 兼容的 GET /models；不支持时返回 null） */
  async listModels() {
    const key = this.getKey();
    if (!key) { const e = new Error('请先填写并保存 API Key'); e.friendly = true; throw e; }
    const base = String(this.getConfig().baseUrl || ARK_BASE).replace(/\/+$/, '');
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 15000);
    try {
      const res = await this.net.fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: ac.signal });
      if (!res.ok) return null;
      const j = await res.json().catch(() => null);
      const data = j && (j.data || j.models || j.Items || (j.Result && j.Result.Items));
      if (!Array.isArray(data)) return null;
      return data.map((m) => (typeof m === 'string' ? m : m.id || m.ID || m.Name || m.name)).filter(Boolean);
    } catch (_) { return null; } finally { clearTimeout(t); }
  }

  /** 流式调用 OpenAI 兼容的 chat/completions；onDelta 收到增量文本 */
  async chatWith(model, messages, { onDelta, signal, maxTokens = 4096 } = {}) {
    const cfg = this.getConfig();
    const key = this.getKey();
    if (!key) { const e = new Error('尚未配置纪要服务的 API Key'); e.status = 401; throw e; }
    const base = String(cfg.baseUrl || ARK_BASE).replace(/\/+$/, '');
    const body = { model, messages, stream: true, temperature: 0.2, max_tokens: maxTokens };
    if (cfg.ark || /volces\.com|volcengine/.test(base)) body.thinking = { type: 'disabled' }; // 方舟（含经公司服务器访问）：关闭深度思考，加快生成
    const ac = new AbortController();
    if (signal) signal.addEventListener('abort', () => ac.abort(), { once: true });
    let idle = setTimeout(() => ac.abort(), 60000);
    let res;
    const post = () => this.net.fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    try {
      res = await post();
      // 有的模型（如始终深度思考的模型）不接受“关闭深度思考”参数：去掉该参数重发一次
      if (res.status === 400 && body.thinking) {
        const raw = await res.clone().text().catch(() => '');
        if (/thinking/i.test(raw)) { delete body.thinking; body.max_tokens = Math.max(maxTokens, 8192); res = await post(); }
      }
    } catch (e) {
      clearTimeout(idle);
      if (signal && signal.aborted) { const c = new Error('已取消'); c.cancelled = true; throw c; }
      if (ac.signal.aborted) { const t = new Error('纪要服务响应超时'); t.code = 'ETIMEDOUT'; throw t; }
      throw e;
    }
    if (!res.ok) {
      clearTimeout(idle);
      const raw = await res.text().catch(() => '');
      let msg = raw.slice(0, 300); let code = '';
      try { const j = JSON.parse(raw); code = (j.error && j.error.code) || ''; msg = (j.error && (j.error.message || j.error.code)) || msg; } catch (_) { /* ignore */ }
      const why = modelUnavailable(res.status, code, msg);
      if (why) {
        const e = new Error(`纪要模型 ${model} ${UNAVAILABLE_TEXT[why]}`); e.status = res.status; e.unavailable = why; e.friendly = true; throw e;
      }
      const e = new Error(msg || res.statusText); e.status = res.status; throw e;
    }
    // 解析 SSE；也兼容不支持流式、直接返回 JSON 的服务
    const ctype = res.headers.get('content-type') || '';
    let text = '';
    if (!/event-stream/.test(ctype)) {
      clearTimeout(idle);
      const j = await res.json();
      text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      if (onDelta) onDelta(text, text);
      return text;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        clearTimeout(idle); idle = setTimeout(() => ac.abort(), 60000);
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          let j; try { j = JSON.parse(data); } catch (_) { continue; }
          if (j.error) {
            const why = !text && modelUnavailable(0, j.error.code, j.error.message);
            const e = new Error(why ? `纪要模型 ${model} ${UNAVAILABLE_TEXT[why]}` : j.error.message || '纪要服务返回错误'); e.status = 500; if (why) { e.unavailable = why; e.friendly = true; } throw e;
          }
          const d = j.choices && j.choices[0] && j.choices[0].delta;
          if (d && d.content) { text += d.content; if (onDelta) onDelta(d.content, text); }
        }
      }
    } catch (e) {
      if (signal && signal.aborted) { const c = new Error('已取消'); c.cancelled = true; throw c; }
      if (ac.signal.aborted) { const t = new Error('纪要服务长时间无响应'); t.code = 'ETIMEDOUT'; throw t; }
      throw e;
    } finally {
      clearTimeout(idle);
    }
    return text;
  }
}

const NOTE_PROMPT = '你是会议记录员。请从下面这段会议同传记录中提取要点：讨论的议题、双方观点、决定、待办（含负责方与时间）、所有金额/数量/日期/型号/货号（原样保留）。只依据记录，不编造。用简洁的中文要点列表输出。';

function headLine(info) {
  return `会议日期：${dateStr(info.start)}；时间：${clock(info.start)}–${clock(info.end)}（约 ${info.minutes} 分钟）；使用语言：${info.langs.join('、')}。`;
}

/**
 * 根据“已压缩的早期要点 + 最近的原始记录”写纪要（一次模型调用）。
 * notes: [{ from, to, text }]，lines: 尚未压缩的原始记录行
 */
async function writeMinutes({ info, notes, lines, llm, lang, signal, onDelta, final }) {
  const parts = [];
  if (notes.length) parts.push(`【会议前段要点（已整理）】\n${notes.map((n) => `（${n.from}–${n.to}）\n${n.text}`).join('\n\n')}`);
  if (lines.length) parts.push(`【${notes.length ? '之后的' : ''}会议同传记录（[时间] 发言方：内容）】\n${lines.join('\n')}`);
  const status = final ? '会议已结束，请输出最终版纪要。' : '会议仍在进行中，请根据目前为止的内容输出纪要（后续会继续更新）。';
  const md = await llm.chat([
    { role: 'system', content: systemPrompt(lang) },
    { role: 'user', content: `${headLine(info)}${status}\n\n${parts.join('\n\n')}` },
  ], { signal, onDelta });
  if (!md.trim()) throw Object.assign(new Error('纪要服务没有返回内容'), { friendly: true });
  return tidy(md);
}

/** 一次性生成（会后单独生成 / 测试用）：长会议先分段提取要点再合并 */
async function generateMinutes({ entries, llm, lang = 'zh', model, progress = () => {}, signal }) {
  const info = meetingInfo(entries);
  if (!info) throw Object.assign(new Error('本场会议还没有可总结的字幕'), { friendly: true });
  const lines = transcriptLines(entries);
  const chunks = chunk(lines);
  const notes = [];
  let rest = lines;
  if (chunks.length > 1) {
    for (let i = 0; i < chunks.length; i++) {
      progress({ stage: 'chunk', done: i, total: chunks.length });
      notes.push({ from: chunks[i][0].slice(1, 9), to: chunks[i][chunks[i].length - 1].slice(1, 9), text: await llm.chat([{ role: 'system', content: NOTE_PROMPT }, { role: 'user', content: chunks[i].join('\n') }], { signal, maxTokens: 2048 }) });
    }
    rest = [];
  }
  progress({ stage: 'final' });
  const markdown = await writeMinutes({ info, notes, lines: rest, llm, lang, signal, final: true });
  return { markdown, info, model, lang, createdAt: Date.now(), final: true };
}

/**
 * 会议中自动更新纪要：每隔 intervalSec 秒，若有新的发言就更新一次；停止后生成最终版。
 * 增量方式：较早的记录压缩成要点后不再重复发送，每次更新的请求量保持稳定。
 */
class MinutesManager {
  constructor({ store, llm, getSettings, hasKey, logger, onUpdate, saveDir }) {
    Object.assign(this, { store, llm, getSettings, hasKey, logger, onUpdate, saveDir });
    this.reset();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  cfg() { return this.getSettings().minutes || {}; }
  interval() { return process.env.MI_MIN_INTERVAL_MS ? +process.env.MI_MIN_INTERVAL_MS : Math.max(30, Number(this.cfg().intervalSec) || 45) * 1000; }

  reset() {
    if (this.ac) this.ac.abort();
    this.meetingStart = this.store.meetingStart || 0;
    this.notes = []; this.covered = 0; this.lastSig = ''; this.result = null;
    this.generating = false; this.error = ''; this.blocked = false; this.lastAt = 0;
    this.nextAt = Date.now() + this.interval();
    this.running = false; this.pendingFinal = false;
    this.since = 0;
    this.emit();
  }

  /** “清空纪要”：丢弃当前纪要，之后只总结清空之后的发言（字幕记录不受影响） */
  clear() {
    const running = this.running;
    const t = Date.now();
    this.reset();
    this.since = t;
    this.running = running;
    this.nextAt = Date.now() + this.interval();
    this.logger.info('minutes', '已清空会议纪要，之后只总结新的发言');
    this.emit();
    return this.status();
  }

  entries() { return meetingEntries(this.store).filter((e) => e.status !== 'listening' && (e.ts || 0) >= (this.since || 0)); }

  status() {
    const entries = this.entries();
    const cfg = this.cfg();
    return {
      hasKey: this.hasKey(), auto: cfg.auto !== false, live: this.live(), interval: this.interval() / 1000, running: this.running,
      generating: this.generating, error: this.error, blocked: this.blocked, lastAt: this.lastAt,
      nextAt: this.running && this.live() ? this.nextAt : 0,
      sentences: entries.length, info: meetingInfo(entries), result: this.result,
      upToDate: this.lastSig === this.sig(entries), cleared: !!this.since,
      model: this.llm.lastModel || parseModels(cfg.model)[0] || '', switchNote: this.switchNote || '',
    };
  }

  emit() { if (this.onUpdate) this.onUpdate(this.status()); }

  sig(entries) { const l = entries[entries.length - 1]; return `${entries.length}:${l ? l.id + ':' + (l.tgt || '').length : ''}`; }

  /** 会议开始 / 继续 / 暂停 / 停止 */
  setRunState(rs) {
    if (rs === 'running') {
      if ((this.store.meetingStart || 0) !== this.meetingStart) this.reset();
      this.running = true; this.nextAt = Date.now() + this.interval(); this.emit();
    } else {
      this.running = false;
      if (rs === 'stopped' && this.cfg().auto !== false) this.requestFinal();
      else this.emit();
    }
  }

  /** 会议进行中是否定时更新（默认关闭：只在点击“停止”后生成，节省额度） */
  live() { const c = this.cfg(); return c.auto !== false && c.live === true; }

  tick() {
    if (!this.running || this.generating || this.blocked || !this.live() || !this.hasKey()) return;
    if (Date.now() < this.nextAt) return;
    this.nextAt = Date.now() + this.interval();
    const entries = this.entries();
    if (entries.length < 2 || this.sig(entries) === this.lastSig) { this.emit(); return; }
    this.update({ final: false });
  }

  requestFinal() {
    if (this.generating) { this.pendingFinal = true; this.emit(); return; }
    const entries = this.entries();
    if (entries.length < 2 || !this.hasKey()) { this.emit(); return; }
    if (this.result && this.result.final && this.sig(entries) === this.lastSig) { this.emit(); return; }
    this.update({ final: true });
  }

  /** 手动“立即更新” */
  updateNow() {
    if (this.generating) return this.status();
    this.blocked = false;
    this.update({ final: !this.running });
    return this.status();
  }

  async update({ final }) {
    const entries = this.entries();
    const info = meetingInfo(entries);
    if (!info) { this.emit(); return; }
    this.generating = true; this.error = ''; this.emit();
    const ac = new AbortController(); this.ac = ac;
    const lang = this.cfg().lang || 'zh';
    const t0 = Date.now();
    try {
      // 记录被“清空”过时，从头开始
      if (this.covered > entries.length) { this.covered = 0; }
      // 未压缩部分过长时，把较早的一段压缩成要点（每段只压缩一次）
      let rest = entries.slice(this.covered);
      while (transcriptLines(rest).join('\n').length > CHUNK_CHARS) {
        const part = chunk(transcriptLines(rest))[0];
        const text = await this.llm.chat([{ role: 'system', content: NOTE_PROMPT }, { role: 'user', content: part.join('\n') }], { signal: ac.signal, maxTokens: 2048 });
        this.notes.push({ from: part[0].slice(1, 9), to: part[part.length - 1].slice(1, 9), text });
        this.covered += part.length;
        rest = entries.slice(this.covered);
      }
      const markdown = await writeMinutes({ info, notes: this.notes, lines: transcriptLines(rest), llm: this.llm, lang, signal: ac.signal, final });
      this.result = { markdown, info, model: this.llm.lastModel || parseModels(this.cfg().model)[0] || '', lang, createdAt: Date.now(), final };
      this.lastSig = this.sig(entries);
      this.lastAt = Date.now();
      if (final && this.saveDir) saveCopy(this.saveDir, this.result);
      this.logger.info('minutes', `纪要已${final ? '生成最终版' : '更新'}：${entries.length} 句，用时 ${Math.round((Date.now() - t0) / 1000)} 秒`);
    } catch (err) {
      const f = friendlyError(err);
      if (!f.cancelled) {
        this.error = f.text;
        this.logger.warn('minutes', `纪要更新失败：${f.text}`, err && err.message);
        // 鉴权 / 模型错误：暂停自动更新，避免反复失败；修改设置或点击“立即更新”后恢复
        if (err && (err.friendly || err.allUnavailable || err.status === 401 || err.status === 403 || err.status === 400)) this.blocked = true;
      }
    } finally {
      if (this.ac === ac) this.ac = null;
      this.generating = false;
      this.nextAt = Date.now() + this.interval();
      this.emit();
      if (this.pendingFinal) { this.pendingFinal = false; this.requestFinal(); }
    }
  }

  settingsChanged() { this.blocked = false; this.error = ''; this.emit(); }

  dispose() { clearInterval(this.timer); if (this.ac) this.ac.abort(); }
}

/** 去掉模型可能包裹的代码块标记 */
function tidy(md) {
  return String(md).replace(/^\s*```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim();
}

/** 导出文件的标题与表头，跟随“纪要语言” */
const HEADS = {
  zh: { title: '会议纪要', date: '会议日期', time: '会议时间', langs: '会议语言', count: '发言记录', by: '生成方式', appendix: '附录：双语记录', colTime: '时间', colWho: '发言方', colSrc: '原文', colTgt: '译文', us: '我方', them: '对方', sep: '、', colon: '：',
    timeVal: (a, b, m) => `${a} – ${b}（约 ${m} 分钟）`, countVal: (n, x, y) => `共 ${n} 句（我方 ${x} 句，对方 ${y} 句）`, byVal: (m) => `会议同传自动记录，由 ${m} 整理，请人工核对关键信息`,
    srcLine: (l, t) => `原文（${l}）：${t}`, tgtLine: (l, t) => `译文（${l}）：${t}`, names: { zh: '中文', ja: '日语', en: '英语', ko: '韩语' } },
  en: { title: 'Meeting Minutes', date: 'Date', time: 'Time', langs: 'Languages', count: 'Transcript', by: 'Prepared by', appendix: 'Appendix: Bilingual Transcript', colTime: 'Time', colWho: 'Speaker', colSrc: 'Original', colTgt: 'Translation', us: 'Our side', them: 'Other side', sep: ', ', colon: ': ',
    timeVal: (a, b, m) => `${a} – ${b} (about ${m} min)`, countVal: (n, x, y) => `${n} sentences (our side ${x}, other side ${y})`, byVal: (m) => `Recorded by Meeting Interpreter and summarized by ${m}; please verify key details`,
    srcLine: (l, t) => `Original (${l}): ${t}`, tgtLine: (l, t) => `Translation (${l}): ${t}`, names: { zh: 'Chinese', ja: 'Japanese', en: 'English', ko: 'Korean' } },
  ja: { title: '議事録', date: '日付', time: '時間', langs: '使用言語', count: '発言記録', by: '作成方法', appendix: '付録：対訳記録', colTime: '時刻', colWho: '発言者', colSrc: '原文', colTgt: '訳文', us: '当方', them: '先方', sep: '、', colon: '：',
    timeVal: (a, b, m) => `${a} – ${b}（約 ${m} 分）`, countVal: (n, x, y) => `計 ${n} 件（当方 ${x} 件、先方 ${y} 件）`, byVal: (m) => `会議同時通訳で自動記録し、${m} が要約。重要事項はご確認ください`,
    srcLine: (l, t) => `原文（${l}）：${t}`, tgtLine: (l, t) => `訳文（${l}）：${t}`, names: { zh: '中国語', ja: '日本語', en: '英語', ko: '韓国語' } },
  ko: { title: '회의록', date: '날짜', time: '시간', langs: '사용 언어', count: '발언 기록', by: '작성 방식', appendix: '부록: 대역 기록', colTime: '시각', colWho: '발언자', colSrc: '원문', colTgt: '번역', us: '우리 측', them: '상대 측', sep: ', ', colon: ': ',
    timeVal: (a, b, m) => `${a} – ${b} (약 ${m}분)`, countVal: (n, x, y) => `총 ${n}건 (우리 측 ${x}건, 상대 측 ${y}건)`, byVal: (m) => `회의 동시통역으로 자동 기록, ${m}이(가) 요약. 주요 내용은 확인해 주세요`,
    srcLine: (l, t) => `원문(${l}): ${t}`, tgtLine: (l, t) => `번역(${l}): ${t}`, names: { zh: '중국어', ja: '일본어', en: '영어', ko: '한국어' } },
};
const heads = (r) => HEADS[r && r.lang] || HEADS.zh;
const whoIn = (H, e) => (e.channel === 'self' ? H.us : H.them);

function infoLines(r) {
  const i = r.info; const H = heads(r);
  const langs = (i.langCodes || []).length ? i.langCodes.map((c) => H.names[c] || c) : i.langs;
  return [
    [H.date, dateStr(i.start)],
    [H.time, H.timeVal(clock(i.start), clock(i.end), i.minutes)],
    [H.langs, langs.join(H.sep)],
    [H.count, H.countVal(i.sentences, i.count.self, i.count.peer)],
    [H.by, H.byVal(r.model || 'AI')],
  ];
}

// ---------------- 导出：TXT ----------------
function toTxt(result, entries, includeTranscript) {
  const H = heads(result);
  const out = [H.title, '========', ''];
  for (const [k, v] of infoLines(result)) out.push(`${k}${H.colon}${v}`);
  out.push('', MD.toText(result.markdown));
  if (includeTranscript && entries.length) {
    out.push('', `【${H.appendix}】`, '');
    for (const e of entries) {
      out.push(`[${clock(e.ts)}] ${whoIn(H, e)}`);
      out.push(`  ${H.srcLine(H.names[e.srcLang] || '', e.src)}`);
      if (e.tgt) out.push(`  ${H.tgtLine(H.names[e.tgtLang] || '', e.tgt)}`);
    }
  }
  return '﻿' + out.join('\r\n') + '\r\n';
}

// ---------------- 导出：Word ----------------
async function toDocx(result, entries, includeTranscript) {
  const d = require('docx');
  const FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: 'Microsoft YaHei', cs: 'Calibri' };
  const run = (r, extra = {}) => new d.TextRun({ text: r.text, bold: r.bold || extra.bold, size: extra.size, color: extra.color, font: FONT });
  const runs = (rs, extra) => {
    const out = [];
    rs.forEach((r) => r.text.split('\n').forEach((t, i) => { if (i) out.push(new d.TextRun({ break: 1 })); out.push(run({ ...r, text: t }, extra)); }));
    return out;
  };
  const border = { style: d.BorderStyle.SINGLE, size: 4, color: 'BFC8D2' };
  const borders = { top: border, bottom: border, left: border, right: border };
  const cell = (rs, { header = false, width } = {}) => new d.TableCell({
    children: [new d.Paragraph({ children: runs(rs, { bold: header, size: 21 }), spacing: { before: 40, after: 40 } })],
    shading: header ? { type: d.ShadingType.CLEAR, fill: 'E8EEF4', color: 'auto' } : undefined,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    width: width ? { size: width, type: d.WidthType.PERCENTAGE } : undefined,
    borders,
  });
  const table = (header, rows, widths) => new d.Table({
    width: { size: 100, type: d.WidthType.PERCENTAGE },
    rows: [
      ...(header ? [new d.TableRow({ tableHeader: true, children: header.map((c, k) => cell(c, { header: true, width: widths && widths[k] })) })] : []),
      ...rows.map((r) => new d.TableRow({ children: (header || r).map((_, k) => cell(r[k] || [{ text: '', bold: false }], { width: widths && widths[k] })) })),
    ],
  });

  const children = [];
  children.push(new d.Paragraph({ heading: d.HeadingLevel.TITLE, alignment: d.AlignmentType.CENTER, children: [run({ text: heads(result).title, bold: true }, { size: 40 })], spacing: { after: 200 } }));
  children.push(table(null, infoLines(result).map(([k, v]) => [[{ text: k, bold: true }], [{ text: v, bold: false }]]), [22, 78]));
  children.push(new d.Paragraph({ text: '' }));

  for (const b of MD.parse(result.markdown)) {
    if (b.type === 'h') {
      if (b.level === 1 && /会议纪要|Meeting Minutes|議事録|회의록/i.test(MD.plain(b.runs))) continue; // 标题已经有了
      const level = b.level <= 2 ? d.HeadingLevel.HEADING_1 : b.level === 3 ? d.HeadingLevel.HEADING_2 : d.HeadingLevel.HEADING_3;
      children.push(new d.Paragraph({ heading: level, children: runs(b.runs, { bold: true }), spacing: { before: 240, after: 100 } }));
    } else if (b.type === 'p' || b.type === 'quote') {
      children.push(new d.Paragraph({ children: runs(b.runs, { size: 22 }), spacing: { after: 120, line: 320 } }));
    } else if (b.type === 'ul' || b.type === 'ol') {
      for (const it of b.items) {
        children.push(new d.Paragraph({
          children: runs(it.runs, { size: 22 }),
          numbering: { reference: b.type === 'ol' ? 'num' : 'bullet', level: it.level },
          spacing: { after: 60, line: 300 },
        }));
      }
    } else if (b.type === 'table') {
      const n = b.header.length;
      children.push(table(b.header, b.rows, n === 3 ? [50, 20, 30] : n === 2 ? [30, 70] : undefined));
      children.push(new d.Paragraph({ text: '', spacing: { after: 60 } }));
    }
  }

  if (includeTranscript && entries.length) {
    children.push(new d.Paragraph({ children: [new d.PageBreak()] }));
    children.push(new d.Paragraph({ heading: d.HeadingLevel.HEADING_1, children: [run({ text: heads(result).appendix, bold: true })], spacing: { after: 120 } }));
    children.push(table(
      [[{ text: heads(result).colTime, bold: true }], [{ text: heads(result).colWho, bold: true }], [{ text: heads(result).colSrc, bold: true }], [{ text: heads(result).colTgt, bold: true }]],
      entries.map((e) => [[{ text: clock(e.ts) }], [{ text: whoIn(heads(result), e) }], [{ text: e.src }], [{ text: e.tgt || '' }]]),
      [12, 10, 39, 39],
    ));
  }

  const doc = new d.Document({
    creator: '会议同传',
    title: `${heads(result).title} ${dateStr(result.info.start)}`,
    styles: {
      default: { document: { run: { font: FONT, size: 22 } } },
      paragraphStyles: [
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 30, bold: true, color: '1F4E79', font: FONT }, paragraph: { spacing: { before: 280, after: 120 }, outlineLevel: 0 } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 25, bold: true, color: '2E75B6', font: FONT }, paragraph: { spacing: { before: 200, after: 80 }, outlineLevel: 1 } },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size: 23, bold: true, font: FONT }, paragraph: { spacing: { before: 160, after: 60 }, outlineLevel: 2 } },
      ],
    },
    numbering: {
      config: [
        { reference: 'bullet', levels: [0, 1, 2, 3].map((l) => ({ level: l, format: d.LevelFormat.BULLET, text: ['•', '◦', '▪', '•'][l], alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 420 + l * 360, hanging: 260 } } } })) },
        { reference: 'num', levels: [0, 1, 2, 3].map((l) => ({ level: l, format: l === 0 ? d.LevelFormat.DECIMAL : d.LevelFormat.LOWER_LETTER, text: `%${l + 1}.`, alignment: d.AlignmentType.LEFT, style: { paragraph: { indent: { left: 420 + l * 360, hanging: 300 } } } })) },
      ],
    },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1300, bottom: 1300, left: 1300, right: 1300 } } },
      children,
    }],
  });
  return d.Packer.toBuffer(doc);
}

function saveCopy(dir, result) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date(result.info.start);
    const name = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.minutes.md`;
    fs.writeFileSync(path.join(dir, name), result.markdown, 'utf8');
    return path.join(dir, name);
  } catch (_) { return null; }
}

function friendlyError(e) {
  if (e && e.cancelled) return { cancelled: true, text: '已取消' };
  if (e && e.friendly) return { text: e.message };
  const info = classify(e);
  if (info.kind === 'auth') return { text: '纪要服务鉴权失败：请检查“设置 › 会议纪要”中的 API Key，并确认已开通所填模型。' };
  return { text: info.text };
}

module.exports = { parseModels, modelUnavailable, generateMinutes, MinutesManager, writeMinutes, LlmClient, toTxt, toDocx, meetingEntries, meetingInfo, transcriptLines, chunk, systemPrompt, saveCopy, friendlyError, tidy, ARK_BASE };
