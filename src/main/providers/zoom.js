'use strict';
/**
 * Zoom AI Services 接入：
 *  - 实时识别：Scribe Live（WebSocket wss://api.zoom.us/v2/aiservices/scribe/live，子协议 live-asr）
 *    模型 zoom-scribe-multilingual，支持 zh-CN / ja-JP / ko-KR / en-US 并可连续检测语种（language_detection.mode = continuous）。
 *    音频：PCM16 小端、16 kHz、单声道，约 100 ms 一帧，二进制帧发送。单次会话最长 120 分钟，30 秒无音频会被关闭。
 *  - 文本翻译：Translator Fast mode（POST https://api.zoom.us/v2/aiservices/translator/translate）
 * 鉴权：在 zoom.ai 控制台创建 API Key，以 Authorization: Bearer <key> 发送。
 */
const { EventEmitter } = require('events');
const WebSocket = require('ws');
const tls = require('tls');
const { classify } = require('../errors');

// MI_SCRIBE_URL / MI_TRANSLATE_URL 仅用于本地联调测试
const SCRIBE_URL = process.env.MI_SCRIBE_URL || 'wss://api.zoom.us/v2/aiservices/scribe/live';
const TRANSLATE_URL = process.env.MI_TRANSLATE_URL || 'https://api.zoom.us/v2/aiservices/translator/translate';

let cachedCA = null;
/** Node 内置 CA + 操作系统证书库（兼容公司网络自签代理证书） */
function systemCA() {
  if (cachedCA !== null) return cachedCA;
  try {
    if (typeof tls.getCACertificates === 'function') {
      const set = new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);
      cachedCA = [...set];
    } else cachedCA = undefined;
  } catch (_) { cachedCA = undefined; }
  return cachedCA;
}

class ScribeSession extends EventEmitter {
  /**
   * @param {object} o
   * @param {() => string} o.getKey
   * @param {string} o.language  初始/固定语言，如 zh-CN
   * @param {string[]|null} o.candidates  连续语种检测的候选语言；null 表示固定语言
   * @param {string[]} o.vocabulary 热词（≤100）
   * @param {object} o.net { agentFor(url):Promise<Agent|undefined> }
   */
  constructor(o) {
    super();
    this.o = o;
    this.ws = null;
    this.state = 'idle'; // idle | connecting | ready | closing | closed
    this.sessionId = null;
    this.sentBytes = 0;
    this.closeTimer = null;
  }

  async connect() {
    const key = this.o.getKey();
    if (!key) {
      this.state = 'closed';
      this.emit('error', { kind: 'auth', retry: false, fatal: true, text: '尚未配置 API Key：请在“设置”中填写 Zoom AI Services 的 API Key。' });
      this.emit('closed', { code: 0, reason: 'no-key' });
      return;
    }
    this.state = 'connecting';
    let agent;
    try { agent = this.o.net && (await this.o.net.agentFor(SCRIBE_URL)); } catch (_) { agent = undefined; }
    if (this.state !== 'connecting') return; // 已被关闭
    const ws = new WebSocket(SCRIBE_URL, ['live-asr'], {
      headers: { Authorization: `Bearer ${key}` },
      handshakeTimeout: 12000,
      agent,
      ca: agent ? undefined : systemCA(),
      perMessageDeflate: false,
    });
    this.ws = ws;
    const readyTimer = setTimeout(() => {
      if (this.state === 'connecting') {
        this.emit('error', { ...classify({ code: 'ETIMEDOUT', message: 'session.update 无响应' }), fatal: true });
        this.terminate();
      }
    }, 15000);

    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c) => { if (body.length < 2000) body += c; });
      res.on('end', () => {
        const info = classify({ status: res.statusCode, message: body || res.statusMessage });
        this.emit('error', { ...info, fatal: true, status: res.statusCode });
        this.terminate();
      });
    });
    ws.on('open', () => {
      const config = {
        model: 'zoom-scribe-multilingual',
        language: this.o.language,
        interim_results: true,
        diarization: false,
        profanity_filter: false,
      };
      if (this.o.candidates && this.o.candidates.length > 1) {
        config.language_detection = { mode: 'continuous', candidate_languages: this.o.candidates };
      }
      if (this.o.vocabulary && this.o.vocabulary.length) config.vocabulary = { phrases: this.o.vocabulary.slice(0, 100) };
      this.config = config;
      this.send({ type: 'session.update', config, audio: { format: 'pcm16' } });
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let ev;
      try { ev = JSON.parse(data.toString()); } catch (_) { return; }
      this.onEvent(ev, readyTimer);
    });
    ws.on('error', (err) => {
      if (this.state === 'closing' || this.state === 'closed') return; // 主动关闭引起的错误不提示
      const info = classify(err);
      this.emit('error', { ...info, fatal: true });
    });
    ws.on('close', (code, reason) => {
      clearTimeout(readyTimer);
      clearTimeout(this.closeTimer);
      const wasState = this.state;
      this.state = 'closed';
      this.emit('closed', { code, reason: String(reason || ''), expected: wasState === 'closing' });
    });
  }

  onEvent(ev, readyTimer) {
    switch (ev.type) {
      case 'session.created':
        this.sessionId = ev.session_id || (ev.session && ev.session.id) || this.sessionId;
        break;
      case 'session.updated':
        clearTimeout(readyTimer);
        if (this.state === 'connecting') {
          this.state = 'ready';
          this.emit('ready', { sessionId: this.sessionId, settings: ev });
        }
        break;
      case 'input_audio_buffer.speech_started':
        this.emit('speech', { itemId: ev.item_id, started: true });
        break;
      case 'input_audio_buffer.speech_stopped':
        this.emit('speech', { itemId: ev.item_id, started: false });
        break;
      case 'transcription.delta':
        this.emit('delta', { itemId: ev.item_id, text: ev.delta || '' });
        break;
      case 'transcription.completed': {
        const polished = ev.outputs && ev.outputs.text_polishing && ev.outputs.text_polishing.text;
        this.emit('final', {
          itemId: ev.item_id,
          text: polished || ev.transcript || '',
          language: ev.language || null,
          startMs: ev.audio_start_ms,
          endMs: ev.audio_end_ms,
          latencyMs: ev.transcription_latency_ms,
        });
        break;
      }
      case 'error': {
        const er = ev.error || ev;
        const info = classify({ message: er.message || er.code, code: er.code, status: er.status });
        this.emit('error', { ...info, fatal: !!er.fatal, serverCode: er.code });
        if (er.fatal) this.terminate();
        break;
      }
      case 'session.closed':
        this.emit('serverClosed', { reason: ev.reason });
        break;
      default:
        break;
    }
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  /** @returns {boolean} 是否已发送 */
  sendAudio(buf) {
    if (this.state !== 'ready' || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    // 网络阻塞时丢弃积压，避免内存无限增长和延迟越来越大
    if (this.ws.bufferedAmount > 512 * 1024) {
      this.emit('congested', { buffered: this.ws.bufferedAmount });
      return false;
    }
    this.ws.send(buf, { binary: true });
    this.sentBytes += buf.byteLength;
    return true;
  }

  /** 更新热词（不中断会话） */
  updateVocabulary(phrases) {
    if (this.state !== 'ready' || !this.config) return;
    // 重新发送完整配置，避免只发热词时其他设置（如语种检测）被重置
    const config = { ...this.config };
    if (phrases && phrases.length) config.vocabulary = { phrases: phrases.slice(0, 100) };
    else delete config.vocabulary;
    this.config = config;
    this.send({ type: 'session.update', config, audio: { format: 'pcm16' } });
  }

  /** 优雅关闭：发送 session.close，继续接收剩余的最终结果，最多等待 waitMs */
  close(waitMs = 3000) {
    if (!this.ws || this.state === 'closed' || this.state === 'closing') return;
    if (this.state === 'connecting') { this.terminate(); return; }
    this.state = 'closing';
    this.send({ type: 'session.close' });
    this.closeTimer = setTimeout(() => this.terminate(), waitMs);
  }

  terminate() {
    clearTimeout(this.closeTimer);
    if (this.state !== 'closing') this.state = 'closing';
    try { if (this.ws) this.ws.terminate(); } catch (_) { /* ignore */ }
    if (!this.ws) { this.state = 'closed'; this.emit('closed', { code: 0, reason: 'terminated', expected: true }); }
  }
}

class ZoomProvider {
  constructor({ getKey, net, logger }) {
    this.id = 'zoom';
    this.name = 'Zoom AI Services（Scribe 实时识别 + Translator 翻译）';
    this.endToEnd = false;
    this.getKey = getKey;
    this.net = net;
    this.logger = logger;
  }

  hasCredentials() { return !!this.getKey(); }

  createRecognizer(opts) {
    return new ScribeSession({ ...opts, getKey: this.getKey, net: this.net });
  }

  /**
   * 文本翻译。text ≤ 4000 字符。
   * @returns {Promise<string>}
   */
  async translate(text, srcLocale, tgtLocale, { timeoutMs = 8000, signal } = {}) {
    const key = this.getKey();
    if (!key) {
      const e = new Error('尚未配置 API Key'); e.status = 401; throw e;
    }
    const body = {
      text: String(text).slice(0, 4000),
      config: { source_language: srcLocale, target_languages: [tgtLocale] },
    };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    if (signal) signal.addEventListener('abort', () => ac.abort(), { once: true });
    let res;
    try {
      res = await this.net.fetch(TRANSLATE_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
    } catch (e) {
      if (ac.signal.aborted) { const t = new Error('翻译请求超时'); t.code = 'ETIMEDOUT'; throw t; }
      throw e;
    } finally {
      clearTimeout(timer);
    }
    const raw = await res.text();
    if (!res.ok) {
      const e = new Error(raw.slice(0, 300) || res.statusText); e.status = res.status; throw e;
    }
    let json;
    try { json = JSON.parse(raw); } catch (_) { const e = new Error('翻译服务返回了无法解析的结果'); e.status = 502; throw e; }
    const out = extractTranslation(json, tgtLocale);
    if (out == null) { const e = new Error('翻译结果为空'); e.status = 502; throw e; }
    return out;
  }
}

/** 兼容 result.translations 的几种可能形态：{ "ja-JP": "…" } / { "ja-JP": { text } } / [{ language, text }] */
function extractTranslation(json, tgt) {
  const r = (json && (json.result || json)) || {};
  const t = r.translations || r.translation || r.output;
  const pick = (v) => {
    if (v == null) return null;
    if (typeof v === 'string') return v;
    if (Array.isArray(v)) return pick(v[0]);
    if (typeof v === 'object') return v.text || v.translation || v.translated_text || null;
    return null;
  };
  if (!t) return pick(r.text);
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) {
    const m = t.find((x) => x && String(x.language || x.target_language || '').toLowerCase() === tgt.toLowerCase());
    return pick(m || t[0]);
  }
  const keyMatch = Object.keys(t).find((k) => k.toLowerCase() === tgt.toLowerCase())
    || Object.keys(t).find((k) => k.toLowerCase().slice(0, 2) === tgt.toLowerCase().slice(0, 2))
    || Object.keys(t)[0];
  return keyMatch ? pick(t[keyMatch]) : null;
}

module.exports = { ZoomProvider, ScribeSession, extractTranslation, SCRIBE_URL, TRANSLATE_URL, systemCA };
