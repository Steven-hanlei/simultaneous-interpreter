'use strict';
/**
 * 火山引擎（豆包语音）同声传译 2.0 接入：
 *   wss://openspeech.bytedance.com/api/v4/ast/v2/translate   （Protobuf 二进制消息）
 *   资源 ID：volc.service_type.10053，模式 s2t（语音 → 原文字幕 + 译文字幕）
 *
 * 端到端“边听边译”：服务端同时返回原文字幕（650/651/652）和译文字幕（653/654/655），
 * 不需要再单独调用翻译接口，延迟更低、上下文更连贯。
 *
 * 语言：
 *   - 中英自动：source = target = "zhen"（服务端原生中英自动双向）
 *   - 指定方向：zh↔ja、zh↔ko、zh↔en（源或目标必须是中文/英文）
 *   - 中日 / 中韩自动：服务端不支持自动切换，本模块同时开两个方向的会话，
 *     每句按检测到的语种只采用正确方向的结果（费用约 2 倍）
 *
 * 协议字段编号参考开源 SDK doubao-speech-go（MIT）中的 astproto 实现与官方文档 6561/1756902。
 */
const { EventEmitter } = require('events');
const crypto = require('crypto');
const WebSocket = require('ws');
const { classify } = require('../errors');
const { systemCA } = require('./zoom');
const L = require('../../shared/lang');

const AST_URL = process.env.MI_VOLC_AST_URL || 'wss://openspeech.bytedance.com/api/v4/ast/v2/translate';
const RESOURCE_ID = 'volc.service_type.10053';

const EV = {
  StartSession: 100, FinishSession: 102, TaskRequest: 200, UpdateConfig: 201,
  SessionStarted: 150, SessionCanceled: 151, SessionFinished: 152, SessionFailed: 153, Usage: 154, AudioMuted: 250,
  SrcStart: 650, SrcResp: 651, SrcEnd: 652, TrStart: 653, TrResp: 654, TrEnd: 655,
};
const STATUS_OK = 20000000;

// ---------------- 极简 Protobuf 编解码（只覆盖本协议用到的类型） ----------------
function varint(n) {
  const out = [];
  let v = BigInt.asUintN(64, BigInt(n));
  while (v >= 0x80n) { out.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; }
  out.push(Number(v));
  return Buffer.from(out);
}
const tag = (field, wire) => varint((field << 3) | wire);
function fStr(field, s) { if (s == null || s === '') return Buffer.alloc(0); const b = Buffer.from(String(s), 'utf8'); return Buffer.concat([tag(field, 2), varint(b.length), b]); }
function fBytes(field, b) { if (!b || !b.length) return Buffer.alloc(0); return Buffer.concat([tag(field, 2), varint(b.length), b]); }
function fMsg(field, b) { return Buffer.concat([tag(field, 2), varint(b.length), b]); }
function fInt(field, n) { if (!n) return Buffer.alloc(0); return Buffer.concat([tag(field, 0), varint(n)]); }
function fBool(field, v) { return v == null ? Buffer.alloc(0) : Buffer.concat([tag(field, 0), varint(v ? 1 : 0)]); }

function encAudio(a) {
  return Buffer.concat([fBytes(1, a.data), fStr(4, a.format), fStr(5, a.codec), fStr(6, a.language), fInt(7, a.rate), fInt(8, a.bits), fInt(9, a.channel), fBytes(14, a.binaryData)]);
}
function encCorpus(c) {
  const parts = [];
  for (const w of c.hotWords || []) parts.push(fStr(9, w));
  for (const [k, v] of Object.entries(c.glossary || {})) parts.push(fMsg(10, Buffer.concat([fStr(1, k), fStr(2, v)])));
  if (c.correctWords && Object.keys(c.correctWords).length) parts.push(fStr(11, JSON.stringify(c.correctWords)));
  return Buffer.concat(parts);
}
function encParams(p) {
  return Buffer.concat([
    fStr(1, p.mode), fStr(2, p.sourceLanguage), fStr(3, p.targetLanguage),
    fBool(8, p.enableSourceLanguageDetect),
    p.corpus ? fMsg(100, encCorpus(p.corpus)) : Buffer.alloc(0),
  ]);
}
function encRequest(r) {
  return Buffer.concat([
    r.sessionId ? fMsg(1, fStr(6, r.sessionId)) : Buffer.alloc(0),
    fInt(2, r.event),
    r.user ? fMsg(3, Buffer.concat([fStr(1, r.user.uid), fStr(3, r.user.platform), fStr(5, r.user.appVersion)])) : Buffer.alloc(0),
    r.sourceAudio ? fMsg(4, encAudio(r.sourceAudio)) : Buffer.alloc(0),
    r.request ? fMsg(6, encParams(r.request)) : Buffer.alloc(0),
    r.denoise != null ? fBool(7, r.denoise) : Buffer.alloc(0),
  ]);
}

function readVarint(buf, pos) {
  let result = 0n; let shift = 0n; let b;
  do {
    if (pos >= buf.length) throw new Error('protobuf: varint 越界');
    b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    shift += 7n;
  } while (b & 0x80);
  return [result, pos];
}
function decodeFields(buf) {
  const out = [];
  let pos = 0;
  while (pos < buf.length) {
    let key; [key, pos] = readVarint(buf, pos);
    const field = Number(key >> 3n); const wire = Number(key & 7n);
    if (wire === 0) { let v; [v, pos] = readVarint(buf, pos); out.push({ field, wire, v }); }
    else if (wire === 2) { let len; [len, pos] = readVarint(buf, pos); const n = Number(len); out.push({ field, wire, b: buf.subarray(pos, pos + n) }); pos += n; }
    else if (wire === 5) { out.push({ field, wire, b: buf.subarray(pos, pos + 4) }); pos += 4; }
    else if (wire === 1) { out.push({ field, wire, b: buf.subarray(pos, pos + 8) }); pos += 8; }
    else throw new Error(`protobuf: 不支持的 wire type ${wire}`);
  }
  return out;
}
const i32 = (v) => Number(BigInt.asIntN(32, v));
function decodeResponse(buf) {
  const r = { event: 0, text: '', startTime: 0, endTime: 0, detectedLanguage: '', meta: null, mutedDuration: 0 };
  for (const f of decodeFields(buf)) {
    switch (f.field) {
      case 1: {
        const m = { sessionId: '', sequence: 0, statusCode: 0, message: '' };
        for (const g of decodeFields(f.b)) {
          if (g.field === 1) m.sessionId = g.b.toString('utf8');
          else if (g.field === 2) m.sequence = i32(g.v);
          else if (g.field === 3) m.statusCode = i32(g.v);
          else if (g.field === 4) m.message = g.b.toString('utf8');
        }
        r.meta = m; break;
      }
      case 2: r.event = i32(f.v); break;
      case 4: r.text = f.b.toString('utf8'); break;
      case 5: r.startTime = i32(f.v); break;
      case 6: r.endTime = i32(f.v); break;
      case 8: r.mutedDuration = i32(f.v); break;
      case 9: r.detectedLanguage = f.b.toString('utf8'); break;
      default: break;
    }
  }
  return r;
}

/** 火山错误码 → 用户提示 */
function classifyVolc(code, message) {
  const msg = `${message || ''}（错误码 ${code}）`;
  if (code === 45000001) return { kind: 'protocol', retry: false, text: `火山同传参数错误：${msg}。请检查语言方向是否受支持（源或目标须为中文/英文）。` };
  if (code === 45000002 || code === 45000081) return { kind: 'timeout', retry: true, text: `音频等待超时：${msg}` };
  if (code === 45000151) return { kind: 'protocol', retry: false, text: `音频格式不被接受：${msg}` };
  if (code === 55000031) return { kind: 'rate', retry: true, text: '火山服务繁忙（限流），稍后自动重试。' };
  if (code >= 55000000 && code < 56000000) return { kind: 'server', retry: true, text: `火山服务内部错误：${msg}` };
  if (/auth|unauthor|token|key|permission|resource|grant/i.test(message || '')) return { kind: 'auth', retry: false, text: `火山鉴权失败：${msg}。请检查 API Key 或 App ID / Access Token，并确认已开通“同声传译 2.0”。` };
  if (/quota|balance|arrear|欠费|余额|额度/i.test(message || '')) return { kind: 'quota', retry: false, text: `火山账户额度不足或欠费：${msg}` };
  return { kind: 'unknown', retry: true, text: `火山同传错误：${msg}` };
}

// ---------------- 单个同传会话 ----------------
class AstSession extends EventEmitter {
  constructor(o) {
    super();
    this.o = o; // { creds, source, target, corpus, net, tagPrefix }
    this.ws = null;
    this.state = 'idle';
    this.sessionId = crypto.randomUUID();
    this.srcSeq = 0;
    this.curSrc = null; this.srcAcc = '';
    this.curTr = null; this.trAcc = '';
    this.pendingTr = []; // 等待译文的原文片段 [{ id, start }]
  }

  url() { const c = this.o.creds; return c.enterprise ? c.enterprise.url : AST_URL; }

  headers() {
    const c = this.o.creds;
    const h = { 'X-Api-Resource-Id': RESOURCE_ID, 'X-Api-Connect-Id': crypto.randomUUID() };
    // 企业账号：只带登录凭证，火山引擎密钥由公司服务器加上
    if (c.enterprise) { h.Authorization = `Bearer ${c.enterprise.token}`; return h; }
    if (c.apiKey) h['X-Api-Key'] = c.apiKey;
    else { h['X-Api-App-Key'] = c.appId; h['X-Api-Access-Key'] = c.token; }
    return h;
  }

  async connect() {
    const c = this.o.creds;
    if (!c.enterprise && !c.apiKey && !(c.appId && c.token)) {
      this.state = 'closed';
      this.emit('error', { kind: 'auth', retry: false, fatal: true, text: '尚未配置火山引擎凭证：请在“设置”中填写 API Key（新版控制台），或 App ID + Access Token（旧版控制台）。' });
      this.emit('closed', { code: 0, reason: 'no-key', expected: false });
      return;
    }
    this.state = 'connecting';
    let agent;
    try { agent = this.o.net && (await this.o.net.agentFor(this.url())); } catch (_) { agent = undefined; }
    if (this.state !== 'connecting') return;
    const ws = new WebSocket(this.url(), { headers: this.headers(), handshakeTimeout: 12000, agent, ca: agent ? undefined : systemCA(), perMessageDeflate: false });
    this.ws = ws;
    const readyTimer = setTimeout(() => {
      if (this.state === 'connecting') { this.emit('error', { ...classify({ code: 'ETIMEDOUT', message: 'StartSession 无响应' }), fatal: true }); this.terminate(); }
    }, 15000);
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => { if (body.length < 2000) body += d; });
      res.on('end', () => {
        const ent = this.o.creds.enterprise;
        const entAuth = ent && res.statusCode === 401 && /"Unauthorized"/.test(body);
        if (entAuth && ent.onUnauthorized) ent.onUnauthorized();
        const info = entAuth
          ? { kind: 'auth', retry: false, text: '企业账号登录已过期或已被停用：请在“设置 › 企业账号”中重新用企业微信扫码登录。' }
          : res.statusCode === 401 || res.statusCode === 403
            ? { kind: 'auth', retry: false, text: `火山鉴权失败（HTTP ${res.statusCode}）：${ent ? '公司服务器上的火山引擎凭证有误，请联系管理员。' : `请检查凭证，并确认已开通“同声传译 2.0”（资源 ${RESOURCE_ID}）。`}${body.slice(0, 120)}` }
            : res.statusCode === 502 && ent
              ? { kind: 'network', retry: true, text: `公司服务器暂时连不上火山引擎：${body.slice(0, 120)}` }
              : classify({ status: res.statusCode, message: body || res.statusMessage });
        this.emit('error', { ...info, fatal: true, status: res.statusCode });
        this.terminate();
      });
    });
    ws.on('open', () => {
      this.send({
        event: EV.StartSession,
        sessionId: this.sessionId,
        user: { uid: 'meeting-interpreter', platform: process.platform, appVersion: this.o.appVersion || '' },
        sourceAudio: { format: 'wav', codec: 'raw', rate: 16000, bits: 16, channel: 1 },
        request: {
          mode: 's2t',
          sourceLanguage: this.o.source,
          targetLanguage: this.o.target,
          enableSourceLanguageDetect: true,
          corpus: this.o.corpus,
        },
        denoise: false,
      });
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) { // 个别错误以文本返回
        const t = data.toString();
        this.emit('error', { kind: 'unknown', retry: true, fatal: false, text: `火山返回：${t.slice(0, 200)}` });
        return;
      }
      let r;
      try { r = decodeResponse(data); } catch (e) { this.emit('error', { kind: 'protocol', retry: true, fatal: false, text: `无法解析火山返回数据：${e.message}` }); return; }
      clearTimeout(readyTimer);
      this.onResponse(r);
    });
    ws.on('error', (err) => {
      if (this.state === 'closing' || this.state === 'closed') return;
      this.emit('error', { ...classify(err), fatal: true });
    });
    ws.on('close', (code, reason) => {
      clearTimeout(readyTimer);
      const was = this.state;
      this.state = 'closed';
      this.emit('closed', { code, reason: String(reason || ''), expected: was === 'closing' });
    });
  }

  onResponse(r) {
    const code = r.meta && r.meta.statusCode;
    if (code && code !== STATUS_OK) {
      const info = classifyVolc(code, r.meta.message);
      this.emit('error', { ...info, fatal: !info.retry || r.event === EV.SessionFailed });
      if (r.event === EV.SessionFailed || !info.retry) this.terminate();
      return;
    }
    const p = this.o.tagPrefix || '';
    switch (r.event) {
      case EV.SessionStarted:
        if (this.state === 'connecting') { this.state = 'ready'; this.emit('ready', { sessionId: this.sessionId }); }
        break;
      case EV.SessionFailed: case EV.SessionCanceled:
        this.emit('error', { kind: 'server', retry: true, fatal: true, text: '火山同传会话失败，正在重连' });
        this.terminate();
        break;
      case EV.SessionFinished:
        this.emit('serverClosed', {});
        break;
      case EV.SrcStart:
        this.curSrc = `${p}${++this.srcSeq}`; this.srcAcc = '';
        this.pendingTr.push({ id: this.curSrc, start: r.startTime });
        this.emit('speech', { itemId: this.curSrc, started: true });
        break;
      case EV.SrcResp:
        if (!this.curSrc) { this.curSrc = `${p}${++this.srcSeq}`; this.pendingTr.push({ id: this.curSrc, start: r.startTime }); }
        this.srcAcc = mergePartial(this.srcAcc, r.text);
        this.emit('delta', { itemId: this.curSrc, text: this.srcAcc, source: this.o.source });
        break;
      case EV.SrcEnd: {
        const id = this.curSrc || `${p}${++this.srcSeq}`;
        const text = r.text || this.srcAcc;
        this.curSrc = null; this.srcAcc = '';
        this.emit('final', {
          itemId: id, text, startMs: r.startTime, endMs: r.endTime,
          language: r.detectedLanguage || null, source: this.o.source, target: this.o.target, awaitTranslation: true,
        });
        break;
      }
      case EV.TrStart: {
        // 译文片段对应最早一个尚未收到译文的原文片段（优先按起始时间匹配）
        let idx = this.pendingTr.findIndex((x) => r.startTime && x.start === r.startTime);
        if (idx < 0) idx = 0;
        const hit = this.pendingTr.splice(idx, 1)[0];
        this.curTr = hit ? hit.id : (this.curSrc || `${p}${this.srcSeq}`);
        this.trAcc = '';
        break;
      }
      case EV.TrResp:
        if (!this.curTr) { const hit = this.pendingTr.shift(); this.curTr = hit ? hit.id : `${p}${this.srcSeq}`; }
        this.trAcc = mergePartial(this.trAcc, r.text);
        this.emit('tdelta', { itemId: this.curTr, text: this.trAcc });
        break;
      case EV.TrEnd: {
        if (!this.curTr) { const hit = this.pendingTr.shift(); this.curTr = hit ? hit.id : `${p}${this.srcSeq}`; }
        this.emit('tfinal', { itemId: this.curTr, text: r.text || this.trAcc });
        this.curTr = null; this.trAcc = '';
        break;
      }
      default: break;
    }
  }

  send(req) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(encRequest(req));
  }

  sendAudio(buf) {
    if (this.state !== 'ready' || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    if (this.ws.bufferedAmount > 512 * 1024) { this.emit('congested', {}); return false; }
    this.ws.send(encRequest({ event: EV.TaskRequest, sessionId: this.sessionId, sourceAudio: { binaryData: buf } }));
    return true;
  }

  updateCorpus(corpus) {
    this.o.corpus = corpus;
    if (this.state === 'ready') this.send({ event: EV.UpdateConfig, sessionId: this.sessionId, request: { mode: 's2t', corpus } });
  }

  close(waitMs = 3000) {
    if (!this.ws || this.state === 'closed' || this.state === 'closing') return;
    if (this.state === 'connecting') { this.terminate(); return; }
    this.state = 'closing';
    this.send({ event: EV.FinishSession, sessionId: this.sessionId });
    this.closeTimer = setTimeout(() => this.terminate(), waitMs);
    this.once('serverClosed', () => { clearTimeout(this.closeTimer); this.closeTimer = setTimeout(() => this.terminate(), 300); });
  }

  terminate() {
    clearTimeout(this.closeTimer);
    if (this.state !== 'closed') this.state = 'closing';
    try { if (this.ws) this.ws.terminate(); } catch (_) { /* ignore */ }
    if (!this.ws) { this.state = 'closed'; this.emit('closed', { code: 0, reason: 'terminated', expected: true }); }
  }
}

/** 流式片段合并：服务端可能返回累计文本，也可能返回增量文本，两种都兼容 */
function mergePartial(acc, t) {
  const next = String(t || '');
  if (!acc) return next;
  if (!next) return acc;
  const a = L.normalizeForCompare(acc); const b = L.normalizeForCompare(next);
  if (!a) return next;
  if (b.startsWith(a.slice(0, Math.min(2, a.length))) && b.length >= a.length * 0.6) return next; // 累计文本：直接替换
  return acc + next; // 增量
}

// ---------------- 对外的识别器：单会话或“双向并行” ----------------
class VolcRecognizer extends EventEmitter {
  /**
   * @param {object} o { creds, pair, direction, corpus, net, appVersion }
   */
  constructor(o) {
    super();
    this.o = o;
    this.state = 'idle';
    const [a, b] = L.PAIRS[o.pair] || L.PAIRS['zh-ja'];
    this.rejected = new Set();
    const mk = (source, target, tagPrefix) => new AstSession({ creds: o.creds, source, target, corpus: o.corpus, net: o.net, tagPrefix, appVersion: o.appVersion });
    if (o.direction && o.direction !== 'auto') {
      const [src, tgt] = o.direction.split('>');
      this.mode = 'single';
      this.sessions = [mk(src, tgt, 'S')];
    } else if (o.pair === 'zh-en') {
      this.mode = 'zhen';
      this.sessions = [mk('zhen', 'zhen', 'Z')];
    } else {
      this.mode = 'dual';
      this.sessions = [mk(a, b, 'A'), mk(b, a, 'B')];
      this.active = 0; // 当前显示中间结果的会话
      this.accepted = []; // 已采用的片段 [{ s, e }]
    }
    this.sessions.forEach((s, i) => this.wire(s, i));
  }

  wire(s, i) {
    s.on('ready', () => {
      if (this.sessions.every((x) => x.state === 'ready') && this.state !== 'ready') { this.state = 'ready'; this.emit('ready', {}); }
    });
    s.on('error', (e) => this.emit('error', e));
    s.on('congested', (e) => this.emit('congested', e));
    s.on('speech', (e) => this.emit('speech', e));
    s.on('closed', (e) => {
      // 任一会话异常断开：关闭其余会话，统一由通道重连
      if (!e.expected) for (const x of this.sessions) if (x !== s) x.terminate();
      if (this.sessions.every((x) => x.state === 'closed') && this.state !== 'closed') {
        const expected = this.state === 'closing';
        this.state = 'closed';
        this.emit('closed', { code: e.code, reason: e.reason, expected });
      }
    });
    s.on('delta', (e) => {
      if (this.mode === 'dual' && i !== this.active) return;
      this.emit('delta', { itemId: e.itemId, text: e.text });
    });
    s.on('final', (e) => {
      const langs = this.langsFor(s, e);
      if (!langs) { this.rejected.add(e.itemId); this.emit('discard', { itemId: e.itemId }); return; }
      if (this.mode === 'dual') {
        // 两个方向都采用了同一段话（检测不一致）时，只保留先到的
        const overlap = this.accepted.find((x) => Math.min(x.e, e.endMs) - Math.max(x.s, e.startMs) > 0.5 * Math.max(1, e.endMs - e.startMs));
        if (overlap) { this.rejected.add(e.itemId); this.emit('discard', { itemId: e.itemId }); return; }
        this.accepted.push({ s: e.startMs, e: e.endMs });
        if (this.accepted.length > 50) this.accepted.shift();
        this.active = i;
      }
      this.emit('final', { itemId: e.itemId, text: e.text, language: langs.src, srcLang: langs.src, tgtLang: langs.tgt, startMs: e.startMs, endMs: e.endMs, awaitTranslation: true });
    });
    s.on('tdelta', (e) => { if (!this.rejected.has(e.itemId)) this.emit('tdelta', e); });
    s.on('tfinal', (e) => { if (!this.rejected.has(e.itemId)) this.emit('tfinal', e); });
  }

  /** 判断该句的实际语言；双向模式下语言不符时返回 null（丢弃） */
  langsFor(s, e) {
    const pair = this.o.pair;
    if (this.mode === 'single') return { src: s.o.source, tgt: s.o.target };
    const det = L.normLang(e.language);
    if (this.mode === 'zhen') {
      const d = L.decideLanguage(e.text, det, 'zh-en');
      return { src: d.src, tgt: d.tgt };
    }
    // dual：优先使用服务端检测到的语种，没有时用文字特征判断
    const [a, b] = L.PAIRS[pair];
    const detected = det === a || det === b ? det : L.decideLanguage(e.text, null, pair).src;
    return detected === s.o.source ? { src: s.o.source, tgt: s.o.target } : null;
  }

  async connect() {
    this.state = 'connecting';
    await Promise.all(this.sessions.map((s) => s.connect()));
  }

  sendAudio(buf) {
    let ok = false;
    for (const s of this.sessions) ok = s.sendAudio(buf) || ok;
    return ok;
  }

  updateVocabulary(phrases, glossary) { const corpus = buildCorpus(phrases, glossary); for (const s of this.sessions) s.updateCorpus(corpus); }

  close(waitMs) { this.state = 'closing'; for (const s of this.sessions) s.close(waitMs); }

  terminate() { this.state = 'closing'; for (const s of this.sessions) s.terminate(); }
}

class VolcProvider {
  constructor({ getCreds, net, logger, appVersion }) {
    this.id = 'volc';
    this.name = '火山引擎（豆包同声传译 2.0）';
    this.endToEnd = true; // 识别与翻译由同一服务完成
    this.getCreds = getCreds;
    this.net = net;
    this.logger = logger;
    this.appVersion = appVersion;
  }

  hasCredentials() { const c = this.getCreds(); return !!(c.enterprise || c.apiKey || (c.appId && c.token)); }

  /** opts: { pair, direction, vocabulary, glossary } */
  createRecognizer(opts) {
    return new VolcRecognizer({ creds: this.getCreds(), pair: opts.pair, direction: opts.direction, corpus: buildCorpus(opts.vocabulary, opts.glossary), net: this.net, appVersion: this.appVersion });
  }

  // 端到端同传不单独翻译文本
  async translate() { const e = new Error('火山同传模式下译文由同传服务直接返回'); e.status = 400; throw e; }
}

/** 热词、纠错词、术语表 → 同传 corpus（总条目不超过 1000） */
function buildCorpus(vocabulary, glossary) {
  const corpus = { hotWords: (vocabulary || []).slice(0, 300), glossary: {}, correctWords: {} };
  for (const g of glossary || []) {
    if (g.translation) corpus.glossary[g.term] = g.translation;
    for (const h of g.heard) corpus.correctWords[h] = g.term;
  }
  return corpus;
}

module.exports = { VolcProvider, VolcRecognizer, AstSession, encRequest, decodeResponse, mergePartial, buildCorpus, EV, classifyVolc, _pb: { fStr, fInt, fMsg, fBytes, fBool, varint } };
