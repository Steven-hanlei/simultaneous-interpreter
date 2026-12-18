'use strict';
/**
 * 有道智云 · 实时语音翻译 接入
 *   wss://openapi.youdao.com/stream_speech_trans?appKey&salt&curtime&sign&signType=v4&from&to&format=wav&channel=1&rate=16000&version=v1
 *   sign = sha256(应用ID + salt + curtime + 应用密钥)
 *   音频：16 kHz、16 bit、单声道 PCM，二进制消息；结束时发送二进制消息 {"end": "true"}
 *   返回：{"action":"started"|"recognition"|"error","errorCode":"0","result":{segId,partial,context,tranContent,bg,ed}}
 *
 * 语言：每个连接固定一个方向（from → to），服务端不返回语种。
 *   - 指定方向：一个连接
 *   - 中英自动：两个连接都用“中英混合”识别（enzh），分别译成中文和英文，按识别出的文字判断说的是中文还是英文
 *   - 中日 / 中韩自动：无法可靠判断语种，按“我方说中文、对方说外语”的常见会议方式固定方向
 *   - 单个连接最长 1 小时：通道在 55 分钟时自动换新连接
 */
const { EventEmitter } = require('events');
const crypto = require('crypto');
const WebSocket = require('ws');
const { classify } = require('../errors');
const { systemCA } = require('./zoom');
const L = require('../../shared/lang');

const ydUrl = () => process.env.MI_YOUDAO_URL || 'wss://openapi.youdao.com/stream_speech_trans';
const CODE = { zh: 'zh-CHS', en: 'en-class', ja: 'ja', ko: 'ko', enzh: 'enzh' };
const END = Buffer.from('{"end": "true"}');

const ERR = {
  101: '缺少必填参数或参数格式错误', 102: '不支持的语言', 108: '应用 ID 无效', 110: '应用没有绑定“实时语音翻译”服务',
  202: '签名校验失败：请检查应用 ID 和应用密钥', 203: '服务器 IP 不在有道应用的 IP 白名单中', 206: '时间戳无效（请检查电脑时间）', 207: '重复请求',
  304: '会话闲置超时', 401: '有道账户已欠费', 411: '请求过于频繁', 412: '长请求过于频繁', 4412: '超过单次最长时长',
};
const AUTH = new Set([101, 102, 108, 110, 202, 203, 206, 401]);

/** 有道错误码 → 通道统一的错误信息 */
function classifyYoudao(code) {
  const n = Number(code);
  const what = ERR[n] || `错误码 ${code}`;
  if (AUTH.has(n)) return { kind: 'auth', retry: false, text: `有道实时语音翻译：${what}（${code}）` };
  if (n === 411 || n === 412) return { kind: 'rate', retry: true, text: `有道实时语音翻译：${what}，稍后自动重试` };
  if (n === 304 || n === 4412) return { kind: 'server', retry: true, text: `有道实时语音翻译：${what}，正在重新连接` };
  if (n >= 3001 && n <= 3010) return { kind: 'protocol', retry: false, text: `有道实时语音翻译：音频格式或语言不受支持（${code}）` };
  return { kind: 'server', retry: true, text: `有道实时语音翻译：${what}` };
}

function signedUrl(base, creds, from, to) {
  const u = new URL(base);
  const q = { from, to, format: 'wav', channel: '1', rate: '16000', version: 'v1', transPattern: 'stream' };
  if (!creds.enterprise) {
    const salt = crypto.randomUUID(); const curtime = String(Math.floor(Date.now() / 1000));
    Object.assign(q, { appKey: creds.appKey, salt, curtime, signType: 'v4', sign: crypto.createHash('sha256').update(creds.appKey + salt + curtime + creds.appSecret).digest('hex') });
  }
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

// ---------------- 单个连接 ----------------
class YoudaoSession extends EventEmitter {
  /** o: { creds, source, target, net, tag } source/target 为有道语言代码 */
  constructor(o) {
    super();
    this.o = o;
    this.state = 'idle';
    this.sentBytes = 0; // 用于估算句子起止时间（部分语言不返回 bg/ed）
    this.segs = new Map(); // segId → { startMs, src, tr }
  }

  async connect() {
    const c = this.o.creds;
    if (!c.enterprise && !(c.appKey && c.appSecret)) {
      this.emit('error', { kind: 'auth', retry: false, fatal: true, text: '尚未配置有道凭证：请在“设置”中填写有道智云的应用 ID 和应用密钥。' });
      this.emit('closed', { code: 0, reason: 'no-key', expected: false });
      return;
    }
    this.state = 'connecting';
    const url = c.enterprise ? signedUrl(c.enterprise.url, c, this.o.source, this.o.target) : signedUrl(ydUrl(), c, this.o.source, this.o.target);
    let agent;
    try { agent = this.o.net && (await this.o.net.agentFor(url)); } catch (_) { agent = undefined; }
    if (this.state !== 'connecting') return;
    const headers = c.enterprise ? { Authorization: `Bearer ${c.enterprise.token}` } : {};
    const ws = new WebSocket(url, { headers, agent, ca: systemCA(), handshakeTimeout: 12000, perMessageDeflate: false });
    this.ws = ws;
    const startTimer = setTimeout(() => { if (this.state === 'connecting') { this.emit('error', { ...classify({ code: 'ETIMEDOUT', message: '有道未返回 started' }), fatal: true }); this.terminate(); } }, 15000);
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d) => { if (body.length < 2000) body += d; });
      const done = () => {
        if (this.state === 'closed') return;
        const entAuth = c.enterprise && res.statusCode === 401 && /"Unauthorized"/.test(body);
        if (entAuth && c.enterprise.onUnauthorized) c.enterprise.onUnauthorized();
        const info = entAuth
          ? { kind: 'auth', retry: false, text: '企业账号登录已过期或已被停用：请在“设置 › 企业账号”中重新用企业微信扫码登录。' }
          : res.statusCode === 503 && c.enterprise
            ? { kind: 'auth', retry: false, text: '公司服务器没有配置有道实时语音翻译，请联系管理员，或在设置中换用火山引擎。' }
            : classify({ status: res.statusCode, message: body || res.statusMessage });
        this.emit('error', { ...info, fatal: true, status: res.statusCode });
        this.state = 'closed';
        this.emit('closed', { code: res.statusCode, reason: 'handshake', expected: false });
      };
      res.on('end', done); res.on('close', done);
    });
    ws.on('message', (data, isBinary) => {
      let j;
      try { j = JSON.parse(Buffer.from(data).toString('utf8')); } catch (_) { return; }
      this.onMessage(j);
    });
    ws.on('error', (err) => { clearTimeout(startTimer); if (this.state !== 'closed') this.emit('error', { ...classify(err), fatal: true }); });
    ws.on('close', (code, reason) => {
      clearTimeout(startTimer);
      if (this.state === 'closed') return;
      const was = this.state; this.state = 'closed';
      this.emit('closed', { code, reason: String(reason || ''), expected: was === 'closing' });
    });
    this.startTimer = startTimer;
  }

  onMessage(j) {
    if (j.action === 'started') {
      clearTimeout(this.startTimer);
      if (j.errorCode && j.errorCode !== '0') { this.emit('error', { ...classifyYoudao(j.errorCode), fatal: true }); this.terminate(); return; }
      if (this.state === 'connecting') { this.state = 'ready'; this.emit('ready', {}); }
      return;
    }
    if (j.action === 'error' || (j.errorCode && j.errorCode !== '0')) {
      clearTimeout(this.startTimer);
      const info = classifyYoudao(j.errorCode);
      this.emit('error', { ...info, fatal: true });
      this.terminate();
      return;
    }
    if (j.action !== 'recognition' || !j.result) return;
    const r = typeof j.result === 'string' ? (() => { try { return JSON.parse(j.result); } catch (_) { return {}; } })() : j.result;
    const id = `${this.o.tag}${r.segId}`;
    const nowMs = Math.round(this.sentBytes / 32);
    let seg = this.segs.get(id);
    if (!seg) {
      seg = { startMs: typeof r.bg === 'number' ? r.bg : Math.max(0, nowMs - 1500), src: '', tr: '' };
      this.segs.set(id, seg);
      if (this.segs.size > 200) this.segs.delete(this.segs.keys().next().value);
      this.emit('speech', { itemId: id, started: true });
    }
    seg.src = String(r.context || ''); seg.tr = String(r.tranContent || '');
    if (r.partial !== false) {
      if (seg.src) this.emit('delta', { itemId: id, text: seg.src });
      if (seg.tr) this.emit('tdelta', { itemId: id, text: seg.tr });
      return;
    }
    if (seg.final) return;
    seg.final = true;
    const endMs = typeof r.ed === 'number' ? r.ed : nowMs;
    this.emit('final', { itemId: id, text: seg.src, startMs: seg.startMs, endMs });
    this.emit('tfinal', { itemId: id, text: seg.tr });
  }

  sendAudio(buf) {
    if (this.state !== 'ready' || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    if (this.ws.bufferedAmount > 512 * 1024) { this.emit('congested', {}); return false; }
    this.ws.send(buf, { binary: true });
    this.sentBytes += buf.length;
    return true;
  }

  close(waitMs = 3000) {
    if (!this.ws || this.state === 'closed') { this.state = 'closed'; return; }
    this.state = 'closing';
    try { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(END, { binary: true }); } catch (_) { /* ignore */ }
    setTimeout(() => this.terminate(), waitMs);
  }

  terminate() {
    if (this.ws) { try { this.ws.terminate(); } catch (_) { /* ignore */ } }
    if (!this.ws && this.state !== 'closed') { this.state = 'closed'; this.emit('closed', { code: 0, reason: 'terminated', expected: true }); }
  }
}

// ---------------- 对外的识别器 ----------------
class YoudaoRecognizer extends EventEmitter {
  /** o: { creds, pair, direction, channel, net } */
  constructor(o) {
    super();
    this.o = o;
    this.state = 'idle';
    this.rejected = new Set();
    const [a, b] = L.PAIRS[o.pair] || L.PAIRS['zh-ja'];
    const mk = (from, to, tag) => new YoudaoSession({ creds: o.creds, source: from, target: to, net: o.net, tag });
    let dir = o.direction && o.direction !== 'auto' ? o.direction : '';
    if (!dir && o.pair !== 'zh-en') {
      // 中日、中韩：服务端不返回语种，无法可靠地自动判断；按“我方说中文、对方说外语”固定方向
      dir = o.channel === 'peer' ? `${b}>${a}` : `${a}>${b}`;
      this.fixedNote = `有道不支持中日 / 中韩自动识别：${o.channel === 'peer' ? '对方' : '我方'}已固定为 ${dir}`;
    }
    if (dir) {
      const [src, tgt] = dir.split('>');
      this.mode = 'single'; this.src = src; this.tgt = tgt;
      this.sessions = [mk(CODE[src], CODE[tgt], 'S')];
    } else {
      // 中英自动：两个连接都用“中英混合”识别，Z 译成中文、E 译成英文；按原文判断语种后采用对应的译文
      this.mode = 'zhen';
      this.sessions = [mk('enzh', 'zh-CHS', 'Z'), mk('enzh', 'en-class', 'E')];
      this.cur = null; // Z 连接当前正在说的句子 { id, text }
      this.eDone = []; // E 连接已完成的句子 { id, startMs, endMs, tr }
      this.zWait = new Map(); // Z 已完成、等待配对的句子
    }
    this.sessions.forEach((s) => this.wire(s));
  }

  wire(s) {
    s.on('ready', () => { if (this.sessions.every((x) => x.state === 'ready') && this.state !== 'ready') { this.state = 'ready'; this.emit('ready', {}); } });
    s.on('error', (e) => this.emit('error', e));
    s.on('congested', (e) => this.emit('congested', e));
    s.on('closed', (e) => {
      if (!e.expected) for (const x of this.sessions) if (x !== s) x.terminate();
      if (this.sessions.every((x) => x.state === 'closed') && this.state !== 'closed') {
        const expected = this.state === 'closing'; this.state = 'closed';
        this.emit('closed', { code: e.code, reason: e.reason, expected });
      }
    });
    if (this.mode === 'single') {
      s.on('speech', (e) => this.emit('speech', e));
      s.on('delta', (e) => this.emit('delta', e));
      s.on('tdelta', (e) => this.emit('tdelta', e));
      s.on('final', (e) => this.emit('final', { ...e, language: this.src, srcLang: this.src, tgtLang: this.tgt, awaitTranslation: true }));
      s.on('tfinal', (e) => this.emit('tfinal', e));
      return;
    }
    const lang = (t) => (L.decideLanguage(t, null, 'zh-en').src === 'en' ? 'en' : 'zh');
    if (s.o.tag === 'Z') {
      s.on('speech', (e) => this.emit('speech', e));
      s.on('delta', (e) => { this.cur = { id: e.itemId, text: e.text }; this.emit('delta', e); });
      // 说英文：显示 Z 的中文译文
      s.on('tdelta', (e) => { if (this.cur && this.cur.id === e.itemId && lang(this.cur.text) === 'en') this.emit('tdelta', e); });
      s.on('final', (e) => { this.zWait.set(e.itemId, { final: e }); });
      s.on('tfinal', (e) => { const w = this.zWait.get(e.itemId); if (w) { w.ztr = e.text; this.resolve(e.itemId); } });
    } else {
      // 说中文：E 的英文译文实时显示在 Z 当前句上
      s.on('tdelta', (e) => { if (this.cur && lang(this.cur.text) === 'zh') this.emit('tdelta', { itemId: this.cur.id, text: e.text }); });
      s.on('final', (e) => { this.eDone.push({ id: e.itemId, startMs: e.startMs, endMs: e.endMs, tr: '' }); if (this.eDone.length > 30) this.eDone.shift(); });
      s.on('tfinal', (e) => {
        const d = this.eDone.find((x) => x.id === e.itemId); if (d) d.tr = e.text;
        for (const id of this.zWait.keys()) this.resolve(id);
      });
    }
  }

  /** Z 的一句：英文原文直接用 Z 的中文译文；中文原文找时间重叠最多的 E 句（最多等 1.5 秒） */
  resolve(id) {
    const w = this.zWait.get(id);
    if (!w || w.done || w.ztr === undefined) return;
    const f = w.final;
    const src = L.decideLanguage(f.text, null, 'zh-en').src === 'en' ? 'en' : 'zh';
    let tr = '';
    if (src === 'en') tr = w.ztr;
    else {
      const ov = (x) => Math.min(x.endMs, f.endMs) - Math.max(x.startMs, f.startMs);
      const best = this.eDone.filter((x) => x.tr && !x.used && ov(x) > 0.3 * Math.max(1, f.endMs - f.startMs)).sort((x, y) => ov(y) - ov(x))[0];
      if (!best && !w.timer) { w.timer = setTimeout(() => { w.timeout = true; this.resolve(id); }, 1500); return; }
      if (!best && !w.timeout) return;
      if (best) { best.used = true; tr = best.tr; }
    }
    w.done = true; clearTimeout(w.timer);
    this.zWait.delete(id);
    const tgt = src === 'zh' ? 'en' : 'zh';
    this.emit('final', { itemId: id, text: f.text, language: src, srcLang: src, tgtLang: tgt, startMs: f.startMs, endMs: f.endMs, awaitTranslation: true });
    this.emit('tfinal', { itemId: id, text: tr });
  }

  async connect() { this.state = 'connecting'; await Promise.all(this.sessions.map((s) => s.connect())); }

  sendAudio(buf) { let ok = false; for (const s of this.sessions) ok = s.sendAudio(buf) || ok; return ok; }

  updateVocabulary() { /* 有道实时语音翻译不支持热词 */ }

  close(waitMs) { this.state = 'closing'; for (const s of this.sessions) s.close(waitMs); }

  terminate() { this.state = 'closing'; for (const s of this.sessions) s.terminate(); }
}

class YoudaoProvider {
  constructor({ getCreds, net, logger }) {
    this.id = 'youdao';
    this.name = '有道智云（实时语音翻译）';
    this.endToEnd = true; // 识别与翻译由同一服务返回
    this.maxSessionMs = 55 * 60 * 1000; // 单个连接最长 1 小时，提前换新连接
    this.getCreds = getCreds; this.net = net; this.logger = logger;
  }

  hasCredentials() { const c = this.getCreds(); return !!(c.enterprise || (c.appKey && c.appSecret)); }

  createRecognizer(opts) {
    const r = new YoudaoRecognizer({ creds: this.getCreds(), pair: opts.pair, direction: opts.direction, channel: opts.channel, net: this.net });
    if (r.fixedNote && this.logger) this.logger.info('youdao', r.fixedNote);
    return r;
  }

  async translate() { const e = new Error('有道实时语音翻译模式下译文由服务直接返回'); e.status = 400; throw e; }
}

module.exports = { YoudaoProvider, YoudaoRecognizer, YoudaoSession, classifyYoudao, signedUrl, CODE };
