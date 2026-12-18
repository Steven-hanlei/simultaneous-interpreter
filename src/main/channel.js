'use strict';
/**
 * 一路音频通道（我方 / 对方）：管理识别会话的生命周期。
 *  - 开始、停止、切换语言模式（立即重建会话，旧会话优雅关闭并交付剩余结果）
 *  - 断线重连：间隔递增，最多 8 次；鉴权/额度等不可恢复错误不重连，直接提示
 *  - 会话接近 120 分钟上限时自动轮换
 *  - 省流模式：持续静音 20 秒后暂停上传，检测到讲话自动恢复（保留 1 秒预录音频，不丢句首）
 *  - 区分状态：设备已打开 / 收到音频 / 检测到讲话 / 正在识别
 */
const { EventEmitter } = require('events');
const { PAIRS, LOCALES } = require('../shared/lang');

const FRAME_MS = 100;
const SPEECH_RMS = 0.012; // 约 -38 dBFS
const BACKOFF = [1, 2, 4, 8, 15, 30, 30, 30];
const ROTATE_MS = 110 * 60 * 1000;
const DORMANT_AFTER_MS = 20000;
const QUEUE_MAX = 50; // 连接期间最多缓存 5 秒音频

let sessionSeq = 0;

class Channel extends EventEmitter {
  constructor(id, { provider, getProvider, logger, getSettings }) {
    super();
    this.id = id;
    this.label = id === 'self' ? '我方' : '对方';
    this.getProvider = getProvider || (() => provider);
    this.logger = logger;
    this.getSettings = getSettings;
    this.running = false;
    this.session = null;
    this.queue = [];
    this.preroll = [];
    this.attempts = 0;
    this.blocked = false;
    this.reconnectTimer = null;
    this.rotateTimer = null;
    this.lastFrameAt = 0;
    this.lastVoiceAt = 0;
    this.lastNonZeroAt = 0;
    this.firstFrameAt = 0;
    this.lastSentAt = 0;
    this.status = {
      channel: id,
      device: 'off', deviceMsg: '',
      audio: false, level: 0, speaking: false,
      asr: 'off', asrMsg: '',
      warn: '',
    };
    this.tick = setInterval(() => this.onTick(), 1000);
  }

  cfg() { return this.getSettings().channels[this.id]; }

  setStatus(patch) {
    let changed = false;
    for (const k of Object.keys(patch)) if (this.status[k] !== patch[k]) { this.status[k] = patch[k]; changed = true; }
    if (changed) this.emit('status', { ...this.status });
  }

  // ---------- 控制 ----------
  start() {
    this.running = true;
    this.blocked = false;
    this.attempts = 0;
    if (this.cfg().enabled) this.openSession('start');
    else this.setStatus({ asr: 'off', asrMsg: '已关闭' });
  }

  stop(reason = 'stop') {
    this.running = false;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.rotateTimer);
    this.queue = [];
    if (this.session) { this.session.close(2500); this.session = null; }
    this.setStatus({ asr: reason === 'pause' ? 'paused' : 'off', asrMsg: reason === 'pause' ? '已暂停' : '' });
  }

  retry() {
    this.blocked = false;
    this.attempts = 0;
    if (this.running && this.cfg().enabled) this.openSession('retry');
  }

  /** 设置变化：语言模式变化立即重建会话；开关变化立即生效 */
  applyConfig(prev) {
    const c = this.cfg();
    if (!this.running) return;
    if (!c.enabled) {
      clearTimeout(this.reconnectTimer);
      if (this.session) { this.session.close(2500); this.session = null; }
      this.setStatus({ asr: 'off', asrMsg: '已关闭' });
      return;
    }
    const modeChanged = !prev || prev.pair !== c.pair || prev.direction !== c.direction || !prev.enabled;
    if (modeChanged || !this.session) {
      this.logger.info(this.id, `语言模式切换：${c.pair} / ${c.direction}`);
      this.blocked = false;
      this.attempts = 0;
      this.openSession('config');
    }
  }

  updateVocabulary(phrases, glossary) {
    if (this.session) this.session.updateVocabulary(phrases, glossary);
  }

  // ---------- 会话 ----------
  langSpec() {
    const c = this.cfg();
    const pair = PAIRS[c.pair] ? c.pair : 'zh-ja';
    if (c.direction && c.direction !== 'auto') {
      const [src] = c.direction.split('>');
      return { pair, direction: c.direction, language: LOCALES[src], candidates: null };
    }
    const [a, b] = PAIRS[pair];
    return { pair, direction: 'auto', language: LOCALES[a], candidates: [LOCALES[a], LOCALES[b]] };
  }

  openSession(why) {
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.rotateTimer);
    const old = this.session;
    if (old) old.close(3000); // 旧会话继续交付已说完的句子
    const spec = this.langSpec();
    const uid = `${this.id}-${Date.now().toString(36)}-${++sessionSeq}`;
    const s = this.getProvider().createRecognizer({
      language: spec.language,
      candidates: spec.candidates,
      pair: spec.pair,
      direction: spec.direction,
      channel: this.id,
      vocabulary: this.vocabulary || [],
      glossary: this.glossary || [],
    });
    s.uid = uid;
    s.spec = spec;
    s.audioStartWall = 0;
    s.lastError = null;
    this.session = s;
    this.setStatus({ asr: this.attempts > 0 ? 'reconnecting' : 'connecting', asrMsg: this.attempts > 0 ? `正在第 ${this.attempts} 次重新连接…` : '正在连接识别服务…' });
    this.logger.info(this.id, `打开识别会话 ${uid}（${why}）`, { pair: spec.pair, direction: spec.direction });

    const current = () => this.session === s;
    s.on('ready', () => {
      if (!current()) return;
      this.attempts = 0;
      s.readyAt = Date.now();
      this.setStatus({ asr: 'ready', asrMsg: '正在识别', warn: '' });
      this.emit('service', { asr: 'ok' });
      const q = this.queue; this.queue = [];
      for (const f of q) this.sendFrame(s, f);
      // 定期换新连接；服务对单个连接时长有限制时（如有道 1 小时）提前换
      const rot = Math.min(ROTATE_MS, this.getProvider().maxSessionMs || Infinity);
      this.rotateTimer = setTimeout(() => { if (current() && this.running) this.openSession('rotate'); }, rot);
    });
    s.on('speech', (e) => { if (current() && e.started) this.lastVoiceAt = Date.now(); });
    s.on('delta', (e) => {
      if (!e.text) return;
      this.emit('delta', { key: `${uid}:${e.itemId}`, text: e.text, pair: spec.pair, direction: spec.direction, at: Date.now() });
    });
    s.on('tdelta', (e) => { if (e.text) this.emit('tdelta', { key: `${uid}:${e.itemId}`, text: e.text, at: Date.now() }); });
    s.on('tfinal', (e) => this.emit('tfinal', { key: `${uid}:${e.itemId}`, text: e.text, at: Date.now() }));
    s.on('discard', (e) => this.emit('discard', { key: `${uid}:${e.itemId}` }));
    s.on('final', (e) => {
      const base = s.audioStartWall || Date.now();
      this.emit('final', {
        key: `${uid}:${e.itemId}`,
        text: e.text,
        language: e.language,
        srcLang: e.srcLang,
        tgtLang: e.tgtLang,
        awaitTranslation: !!e.awaitTranslation,
        pair: spec.pair,
        direction: spec.direction,
        at: Date.now(),
        startAt: typeof e.startMs === 'number' ? base + e.startMs : Date.now() - 2000,
        endAt: typeof e.endMs === 'number' ? base + e.endMs : Date.now(),
      });
    });
    s.on('congested', () => {
      if (current()) this.setStatus({ warn: '网络较慢，部分音频未能及时发送，字幕可能延迟或缺字' });
    });
    s.on('error', (info) => {
      s.lastError = info;
      this.logger.warn(this.id, `识别会话错误：${info.kind}`, info.text);
      if (!current()) return;
      if (info.retry === false) {
        this.blocked = true;
        this.setStatus({ asr: 'error', asrMsg: info.text });
        this.emit('service', { asr: 'error', kind: info.kind, text: info.text });
      } else {
        this.setStatus({ warn: info.text });
      }
    });
    s.on('closed', (e) => {
      this.logger.info(this.id, `识别会话关闭 ${uid}`, { code: e.code, expected: e.expected });
      this.emit('sessionEnded', { uid });
      if (!current()) return;
      this.session = null;
      if (!this.running || !this.cfg().enabled) return;
      if (e.expected && this.status.asr === 'dormant') return;
      this.scheduleReconnect(s.lastError);
    });
    s.connect().catch((err) => {
      this.logger.error(this.id, '连接异常', err && err.message);
      if (current()) { this.session = null; this.scheduleReconnect({ text: String(err && err.message), retry: true }); }
    });
  }

  scheduleReconnect(lastError) {
    clearTimeout(this.reconnectTimer);
    if (this.blocked) return; // 不可恢复错误：等待用户处理
    if (this.attempts >= BACKOFF.length) {
      const msg = `连续重连 ${BACKOFF.length} 次仍失败，已停止重试。${lastError && lastError.text ? '原因：' + lastError.text : ''} 请检查网络后点击“重试”。`;
      this.setStatus({ asr: 'error', asrMsg: msg });
      this.emit('service', { asr: 'error', kind: lastError ? lastError.kind : 'network', text: msg });
      return;
    }
    const delay = BACKOFF[this.attempts];
    this.attempts++;
    const reason = lastError && lastError.text ? lastError.text : '连接已断开';
    this.setStatus({ asr: 'reconnecting', asrMsg: `${reason}（${delay} 秒后第 ${this.attempts} 次重连，可点击“停止”）` });
    this.reconnectTimer = setTimeout(() => {
      if (this.running && this.cfg().enabled) this.openSession('reconnect');
    }, delay * 1000);
  }

  // ---------- 音频 ----------
  /** @param {Buffer} buf Int16 PCM 16k mono */
  pushAudio(buf) {
    const now = Date.now();
    if (!this.firstFrameAt) this.firstFrameAt = now;
    this.lastFrameAt = now;
    const n = buf.length >> 1;
    let sum = 0; let peak = 0;
    for (let i = 0; i < n; i++) {
      const v = buf.readInt16LE(i * 2);
      sum += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    const rms = n ? Math.sqrt(sum / n) / 32768 : 0;
    if (peak > 0) this.lastNonZeroAt = now;
    const speaking = rms >= SPEECH_RMS;
    if (speaking) this.lastVoiceAt = now;
    this.level = rms;
    if (!this.status.audio) this.setStatus({ audio: true });

    if (!this.running || !this.cfg().enabled) return;
    const s = this.session;
    if (this.status.asr === 'dormant') {
      this.preroll.push(buf);
      if (this.preroll.length > 10) this.preroll.shift();
      if (speaking) {
        this.queue = this.preroll; this.preroll = [];
        this.openSession('wake');
      }
      return;
    }
    if (s && s.state === 'ready') this.sendFrame(s, buf);
    else if (this.status.asr !== 'error' && this.status.asr !== 'off') {
      this.queue.push(buf);
      if (this.queue.length > QUEUE_MAX) this.queue.shift();
    }
  }

  sendFrame(s, buf) {
    if (!s.audioStartWall) s.audioStartWall = Date.now();
    if (s.sendAudio(buf)) this.lastSentAt = Date.now();
  }

  setDevice(state, msg) {
    this.setStatus({ device: state, deviceMsg: msg || '' });
    if (state === 'open') { this.deviceOpenedAt = Date.now(); this.firstFrameAt = 0; this.lastNonZeroAt = 0; }
    if (state !== 'open') { this.firstFrameAt = 0; this.setStatus({ audio: false, level: 0, speaking: false }); }
  }

  onTick() {
    const now = Date.now();
    const st = {};
    const receiving = this.status.device === 'open' && now - this.lastFrameAt < 2500;
    st.audio = receiving;
    st.level = receiving ? Math.min(1, (this.level || 0) * 6) : 0;
    st.speaking = receiving && now - this.lastVoiceAt < 1200;
    let warn = this.status.warn;
    if (this.status.device === 'open' && this.firstFrameAt && !receiving) {
      warn = '设备已打开，但未收到音频数据。请检查设备是否被拔出或被其他程序独占，可点击“刷新设备”。';
    } else if (this.status.device === 'open' && !this.firstFrameAt && this.deviceOpenedAt && now - this.deviceOpenedAt > 3000) {
      warn = '设备已打开，但一直没有音频数据输入。';
    } else if (receiving && this.lastNonZeroAt && now - this.lastNonZeroAt > 10000) {
      warn = '收到的音频全部是静音（数值为 0）：设备可能被静音，或会议软件未把声音送到该设备。';
    } else if (receiving && !this.lastNonZeroAt && now - this.firstFrameAt > 10000) {
      warn = '收到的音频全部是静音（数值为 0）：设备可能被静音，或会议软件未把声音送到该设备。';
    } else if (warn && /音频|静音/.test(warn) && receiving) {
      warn = '';
    }
    st.warn = warn;
    this.setStatus(st);

    const s = this.session;
    if (!this.running || !s || s.state !== 'ready') return;
    // 省流：持续静音后暂停上传
    if (this.getSettings().saveMode && now - this.lastVoiceAt > DORMANT_AFTER_MS && now - (s.readyAt || 0) > 5000) {
      this.logger.info(this.id, '静音超过 20 秒，暂停上传（省流）');
      this.setStatus({ asr: 'dormant', asrMsg: '静音中，暂停上传以节省流量；检测到讲话会自动恢复' });
      this.session = null;
      s.close(3000);
      return;
    }
    // 设备没有数据时发送静音帧保活，避免服务端 30 秒空闲断开
    if (now - this.lastSentAt > 4000) {
      this.sendFrame(s, Buffer.alloc(3200));
    }
  }

  dispose() {
    clearInterval(this.tick);
    this.stop();
  }
}

module.exports = { Channel, FRAME_MS };
