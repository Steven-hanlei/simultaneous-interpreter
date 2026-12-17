'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Channel } = require('../src/main/channel');

const logger = { info() {}, warn() {}, error() {}, content() {} };

function fakeProvider(behavior = {}) {
  const sessions = [];
  return {
    sessions,
    createRecognizer(opts) {
      const s = new EventEmitter();
      s.opts = opts; s.state = 'idle'; s.sent = 0; s.closed = false;
      s.connect = async () => {
        s.state = 'connecting';
        setImmediate(() => {
          if (behavior.fail) {
            s.emit('error', behavior.fail);
            s.state = 'closed';
            s.emit('closed', { code: 1006, expected: false });
          } else { s.state = 'ready'; s.emit('ready', {}); }
        });
      };
      s.sendAudio = () => { if (s.state !== 'ready') return false; s.sent++; return true; };
      s.updateVocabulary = () => {};
      s.close = () => { if (s.closed) return; s.closed = true; s.state = 'closed'; setImmediate(() => s.emit('closed', { code: 1000, expected: true })); };
      sessions.push(s);
      return s;
    },
  };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = (amp = 0) => { const b = Buffer.alloc(3200); for (let i = 0; i < 1600; i++) b.writeInt16LE(Math.round(amp * Math.sin(i / 5)), i * 2); return b; };

function mk(provider, cfg = {}) {
  const settings = { saveMode: false, channels: { peer: { enabled: true, pair: 'zh-ja', direction: 'auto', ...cfg } } };
  const ch = new Channel('peer', { provider, logger, getSettings: () => settings });
  return { ch, settings };
}

test('切换语言模式立即重建会话并使用新语言', async () => {
  const p = fakeProvider();
  const { ch, settings } = mk(p);
  ch.start();
  await wait(10);
  assert.deepStrictEqual(p.sessions[0].opts.candidates, ['zh-CN', 'ja-JP']);
  const prev = { ...settings.channels.peer };
  settings.channels.peer.pair = 'zh-ko';
  ch.applyConfig(prev);
  await wait(10);
  assert.strictEqual(p.sessions.length, 2);
  assert.ok(p.sessions[0].closed, '旧会话已关闭');
  assert.deepStrictEqual(p.sessions[1].opts.candidates, ['zh-CN', 'ko-KR']);
  assert.strictEqual(ch.status.asr, 'ready');
  ch.pushAudio(frame(8000));
  assert.strictEqual(p.sessions[1].sent, 1, '音频发往新会话');
  ch.dispose();
});

test('连接期间缓存音频，就绪后补发', async () => {
  const p = fakeProvider();
  const { ch } = mk(p);
  ch.setDevice('open');
  ch.start();
  ch.pushAudio(frame(8000)); ch.pushAudio(frame(8000));
  await wait(10);
  assert.strictEqual(p.sessions[0].sent, 2);
  ch.dispose();
});

test('鉴权失败不重连，直接提示', async () => {
  const p = fakeProvider({ fail: { kind: 'auth', retry: false, text: '鉴权失败：API Key 无效' } });
  const { ch } = mk(p);
  ch.start();
  await wait(30);
  assert.strictEqual(ch.status.asr, 'error');
  assert.match(ch.status.asrMsg, /鉴权失败/);
  await wait(1200);
  assert.strictEqual(p.sessions.length, 1, '没有反复重连');
  ch.dispose();
});

test('网络错误按间隔重连并显示原因，可停止', async () => {
  const p = fakeProvider({ fail: { kind: 'network', retry: true, text: '网络连接失败' } });
  const { ch } = mk(p);
  ch.start();
  await wait(30);
  assert.strictEqual(ch.status.asr, 'reconnecting');
  assert.match(ch.status.asrMsg, /网络连接失败.*1 秒后第 1 次重连/);
  await wait(1100);
  assert.strictEqual(p.sessions.length, 2);
  ch.stop();
  assert.strictEqual(ch.status.asr, 'off');
  await wait(2200);
  assert.strictEqual(p.sessions.length, 2, '停止后不再重连');
  ch.dispose();
});

test('关闭通道后不发送音频', async () => {
  const p = fakeProvider();
  const { ch, settings } = mk(p);
  ch.start();
  await wait(10);
  const prev = { ...settings.channels.peer };
  settings.channels.peer.enabled = false;
  ch.applyConfig(prev);
  ch.pushAudio(frame(8000));
  assert.strictEqual(p.sessions[0].sent, 0);
  assert.strictEqual(ch.status.asr, 'off');
  ch.dispose();
});
