'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { TranscriptStore } = require('../src/main/store');
const { Pipeline } = require('../src/main/pipeline');
const { extractTranslation } = require('../src/main/providers/zoom');
const { classify } = require('../src/main/errors');

const logger = { info() {}, warn() {}, error() {}, content() {}, write() {} };

function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-'));
  const settings = { archive: true, saveMode: !!opts.saveMode, glossary: '', hotwords: [] };
  const store = new TranscriptStore({ recordsDir: dir, logger, getSettings: () => settings });
  store.newMeeting();
  const calls = [];
  const provider = {
    async translate(text, s, t) {
      calls.push({ text, s, t });
      if (opts.fail) { const e = new Error('Unauthorized'); e.status = 401; throw e; }
      return `[${t}]${text}`;
    },
  };
  const pipeline = new Pipeline({ store, provider, logger, getSettings: () => settings });
  return { store, pipeline, calls, dir };
}
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('中间结果与最终结果更新同一条记录，不重复', async () => {
  const { store, pipeline } = setup();
  const base = { pair: 'zh-ja', direction: 'auto', at: Date.now() };
  pipeline.onDelta('peer', { ...base, key: 's1:i1', text: '今日は' });
  pipeline.onDelta('peer', { ...base, key: 's1:i1', text: '今日はよろしく' });
  pipeline.onFinal('peer', { ...base, key: 's1:i1', text: '今日はよろしくお願いします。', language: 'ja', startAt: 1000, endAt: 3000 });
  await tick();
  const list = store.list();
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].srcLang, 'ja');
  assert.strictEqual(list[0].tgtLang, 'zh');
  assert.strictEqual(list[0].tgt, '[zh-CN]今日はよろしくお願いします。');
  assert.strictEqual(list[0].status, 'final');
});

test('空白结果不产生记录，已有中间记录被删除', async () => {
  const { store, pipeline } = setup();
  const base = { pair: 'zh-ja', direction: 'auto', at: Date.now() };
  pipeline.onDelta('self', { ...base, key: 'a:1', text: '。' });
  assert.strictEqual(store.list().length, 0);
  pipeline.onDelta('self', { ...base, key: 'a:2', text: '嗯' });
  pipeline.onFinal('self', { ...base, key: 'a:2', text: ' ', startAt: 0, endAt: 1 });
  assert.strictEqual(store.list().length, 0);
});

test('扬声器回声：我方麦克风收到对方声音不重复显示', async () => {
  const { store, pipeline } = setup();
  const base = { pair: 'zh-ja', direction: 'auto', at: Date.now() };
  pipeline.onFinal('peer', { ...base, key: 'p:1', text: '新商品の価格についてご説明します', language: 'ja', startAt: 10000, endAt: 13000 });
  pipeline.onFinal('self', { ...base, key: 'm:1', text: '新商品の価格についてご説明します。', language: 'ja', startAt: 10300, endAt: 13300 });
  await tick();
  assert.strictEqual(store.list().length, 1);
  assert.strictEqual(store.list()[0].channel, 'peer');
});

test('真实重复的句子保留；会话轮换重叠去重', async () => {
  const { store, pipeline } = setup();
  const now = Date.now();
  const base = { pair: 'zh-ja', direction: 'auto' };
  pipeline.onFinal('self', { ...base, at: now, key: 'sA:1', text: '好的，没问题。', startAt: now - 2000, endAt: now });
  pipeline.onFinal('self', { ...base, at: now, key: 'sB:1', text: '好的，没问题。', startAt: now - 1900, endAt: now }); // 轮换重叠
  assert.strictEqual(store.list().length, 1);
  pipeline.onFinal('self', { ...base, at: now, key: 'sA:2', text: '好的，没问题。', startAt: now + 1000, endAt: now + 2000 }); // 同一会话再次说
  assert.strictEqual(store.list().length, 2);
});

test('中英模式只产生中英字幕；手动方向固定', async () => {
  const { store, pipeline, calls } = setup();
  const base = { at: Date.now(), startAt: 0, endAt: 1 };
  pipeline.onFinal('peer', { ...base, pair: 'zh-en', direction: 'auto', key: 'x:1', text: '今日はありがとう', language: 'ja' });
  pipeline.onFinal('peer', { ...base, pair: 'zh-ko', direction: 'ja>zh', key: 'x:2', text: '안녕하세요', language: 'ko' });
  await tick();
  const [a, b] = store.list();
  assert.ok(['zh', 'en'].includes(a.srcLang) && ['zh', 'en'].includes(a.tgtLang));
  assert.strictEqual(b.srcLang, 'ja');
  assert.ok(calls.every((c) => c.s !== c.t));
});

test('翻译失败：记录保留原文并显示原因，不是空白', async () => {
  const { store, pipeline } = setup({ fail: true });
  let svc = null;
  pipeline.on('service', (s) => { svc = s; });
  pipeline.onFinal('peer', { pair: 'zh-ja', direction: 'auto', at: Date.now(), key: 'f:1', text: '价格是多少', startAt: 0, endAt: 1 });
  await tick();
  const e = store.list()[0];
  assert.strictEqual(e.status, 'error');
  assert.strictEqual(e.src, '价格是多少');
  assert.match(e.error, /鉴权失败/);
  assert.strictEqual(svc.translate, 'error');
});

test('导出格式', async () => {
  const { store, pipeline } = setup();
  pipeline.onFinal('self', { pair: 'zh-ja', direction: 'auto', at: Date.now(), key: 'e:1', text: '交货期是30天', startAt: Date.now(), endAt: Date.now() + 2000 });
  await tick();
  for (const f of ['txt', 'md', 'csv', 'json', 'srt', 'vtt']) {
    const out = store.exportAs(f);
    assert.ok(out.includes('交货期是30天'), f);
  }
  assert.ok(store.exportAs('srt').includes('-->'));
});

test('翻译结果解析兼容多种形态', () => {
  assert.strictEqual(extractTranslation({ result: { translations: { 'ja-JP': 'こんにちは' } } }, 'ja-JP'), 'こんにちは');
  assert.strictEqual(extractTranslation({ result: { translations: { 'ja-jp': { text: 'はい' } } } }, 'ja-JP'), 'はい');
  assert.strictEqual(extractTranslation({ result: { translations: [{ language: 'ko-KR', text: '네' }] } }, 'ko-KR'), '네');
});

test('错误分类', () => {
  assert.strictEqual(classify({ status: 401 }).kind, 'auth');
  assert.strictEqual(classify({ status: 402 }).kind, 'quota');
  assert.strictEqual(classify({ code: 'SELF_SIGNED_CERT_IN_CHAIN', message: 'self signed certificate in certificate chain' }).kind, 'cert');
  assert.strictEqual(classify({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND api.zoom.us' }).kind, 'network');
  assert.strictEqual(classify({ status: 503 }).retry, true);
});

test('端到端同传：译文由服务返回，不调用翻译接口；统计延迟', async () => {
  const { store, pipeline, calls } = setup();
  pipeline.getProvider = () => ({ id: 'volc', endToEnd: true, translate: () => { throw new Error('不应调用'); } });
  let metrics = null; pipeline.on('metrics', (m) => { metrics = m; });
  const now = Date.now();
  const base = { pair: 'zh-ja', direction: 'auto' };
  pipeline.onDelta('peer', { ...base, key: 'v:A1', text: '本日は', at: now - 1500 });
  pipeline.onTranslationDelta('peer', { key: 'v:A1', text: '今天' });
  pipeline.onFinal('peer', { ...base, key: 'v:A1', text: '本日はよろしくお願いします。', srcLang: 'ja', tgtLang: 'zh', awaitTranslation: true, at: now - 300, startAt: now - 2000, endAt: now - 500 });
  assert.strictEqual(store.list()[0].status, 'translating');
  assert.strictEqual(store.list()[0].tgt, '今天');
  pipeline.onTranslationFinal('peer', { key: 'v:A1', text: '今天请多关照。' });
  const e = store.list()[0];
  assert.deepStrictEqual([e.status, e.tgt, e.srcLang, e.tgtLang], ['final', '今天请多关照。', 'ja', 'zh']);
  assert.strictEqual(calls.length, 0);
  await new Promise((r) => setTimeout(r, 250));
  assert.ok(metrics.translation.n === 1 && metrics.translation.p50 >= 450);
  assert.ok(metrics.firstText.p50 >= 450 && metrics.firstText.p50 <= 600);
});

test('端到端同传：被丢弃的方向删除记录；服务给出的语言不在语言对内时按规则判定', () => {
  const { store, pipeline } = setup();
  pipeline.getProvider = () => ({ id: 'volc', endToEnd: true });
  pipeline.onDelta('self', { pair: 'zh-ja', direction: 'auto', key: 'v:B1', text: '我们', at: Date.now() });
  pipeline.onDiscard('self', { key: 'v:B1' });
  assert.strictEqual(store.list().length, 0);
  pipeline.onFinal('self', { pair: 'zh-ja', direction: 'auto', key: 'v:C1', text: '我们下周发货', srcLang: 'en', tgtLang: 'zh', awaitTranslation: true, at: Date.now(), startAt: 0, endAt: 1 });
  const e = store.list()[0];
  assert.deepStrictEqual([e.srcLang, e.tgtLang], ['zh', 'ja']);
});
