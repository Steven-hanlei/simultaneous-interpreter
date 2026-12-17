'use strict';
const test = require('node:test');
const assert = require('node:assert');
const v = require('../src/main/providers/volc');
const L = require('../src/shared/lang');

// 通用 protobuf 解码，用于核对字段编号（对照官方/参考 SDK 的字段定义）
function fields(buf) {
  const out = []; let p = 0;
  const rv = () => { let r = 0n; let s = 0n; let b; do { b = buf[p++]; r |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return r; };
  while (p < buf.length) {
    const k = rv(); const f = Number(k >> 3n); const w = Number(k & 7n);
    if (w === 0) out.push([f, Number(rv())]);
    else if (w === 2) { const n = Number(rv()); out.push([f, buf.subarray(p, p + n)]); p += n; }
    else throw new Error('wire ' + w);
  }
  return out;
}
const get = (fs, n) => fs.filter(([f]) => f === n).map(([, x]) => x);
const str = (b) => Buffer.from(b).toString('utf8');

test('StartSession 字段编号与取值', () => {
  const buf = v.encRequest({
    event: 100, sessionId: 'sess-1', user: { uid: 'u1', platform: 'linux', appVersion: '1.0.0' },
    sourceAudio: { format: 'wav', codec: 'raw', rate: 16000, bits: 16, channel: 1 },
    request: { mode: 's2t', sourceLanguage: 'zh', targetLanguage: 'ja', enableSourceLanguageDetect: true,
      corpus: { hotWords: ['雪花秀'], glossary: { 网关: 'ゲートウェイ' }, correctWords: { 雪花袖: '雪花秀' } } },
    denoise: false,
  });
  const top = fields(buf);
  assert.strictEqual(str(get(fields(get(top, 1)[0]), 6)[0]), 'sess-1'); // request_meta.session_id = 6
  assert.strictEqual(get(top, 2)[0], 100); // event = 2
  const user = fields(get(top, 3)[0]);
  assert.strictEqual(str(get(user, 1)[0]), 'u1');
  const audio = fields(get(top, 4)[0]); // source_audio = 4
  assert.strictEqual(str(get(audio, 4)[0]), 'wav');
  assert.strictEqual(str(get(audio, 5)[0]), 'raw');
  assert.strictEqual(get(audio, 7)[0], 16000);
  assert.strictEqual(get(audio, 8)[0], 16);
  assert.strictEqual(get(audio, 9)[0], 1);
  const req = fields(get(top, 6)[0]); // request = 6
  assert.strictEqual(str(get(req, 1)[0]), 's2t');
  assert.strictEqual(str(get(req, 2)[0]), 'zh');
  assert.strictEqual(str(get(req, 3)[0]), 'ja');
  assert.strictEqual(get(req, 8)[0], 1); // enable_source_language_detect = 8
  const corpus = fields(get(req, 100)[0]); // corpus = 100
  assert.strictEqual(str(get(corpus, 9)[0]), '雪花秀'); // hot_words_list = 9
  const gl = fields(get(corpus, 10)[0]); // glossary_list map entry = 10
  assert.strictEqual(str(get(gl, 1)[0]), '网关');
  assert.strictEqual(str(get(gl, 2)[0]), 'ゲートウェイ');
  assert.deepStrictEqual(JSON.parse(str(get(corpus, 11)[0])), { 雪花袖: '雪花秀' }); // correct_words = 11
  assert.strictEqual(get(top, 7)[0], 0); // denoise = 7
});

test('TaskRequest 音频放在 source_audio.binary_data(14)', () => {
  const buf = v.encRequest({ event: 200, sessionId: 's', sourceAudio: { binaryData: Buffer.from([1, 2, 3, 250]) } });
  const top = fields(buf);
  assert.strictEqual(get(top, 2)[0], 200);
  const audio = fields(get(top, 4)[0]);
  assert.deepStrictEqual([...get(audio, 14)[0]], [1, 2, 3, 250]);
});

function encResp({ event, text, start, end, lang, status, message }) {
  const { fStr, fInt, fMsg } = v._pb;
  const meta = status ? fMsg(1, Buffer.concat([fStr(1, 'sess'), fInt(3, status), fStr(4, message || '')])) : Buffer.alloc(0);
  return Buffer.concat([meta, fInt(2, event), fStr(4, text), fInt(5, start), fInt(6, end), fStr(9, lang)]);
}

test('解析服务端返回', () => {
  const r = v.decodeResponse(encResp({ event: 652, text: '欢迎参加订货会。', start: 1200, end: 3400, lang: 'zh', status: 20000000 }));
  assert.deepStrictEqual([r.event, r.text, r.startTime, r.endTime, r.detectedLanguage, r.meta.statusCode], [652, '欢迎参加订货会。', 1200, 3400, 'zh', 20000000]);
});

test('流式片段合并兼容累计与增量', () => {
  assert.strictEqual(v.mergePartial('欢迎', '欢迎参加'), '欢迎参加');
  assert.strictEqual(v.mergePartial('欢迎参加', '订货会'), '欢迎参加订货会');
  assert.strictEqual(v.mergePartial('', 'hello'), 'hello');
});

test('术语表转换为同传 corpus', () => {
  const g = L.parseGlossary('雪花秀 | 雪花袖 | 雪花秀\n网关 | | ゲートウェイ');
  const c = v.buildCorpus(['Apollo'], g);
  assert.deepStrictEqual(c.hotWords, ['Apollo']);
  assert.deepStrictEqual(c.glossary, { 雪花秀: '雪花秀', 网关: 'ゲートウェイ' });
  assert.deepStrictEqual(c.correctWords, { 雪花袖: '雪花秀' });
});

test('错误码分类', () => {
  assert.strictEqual(v.classifyVolc(45000001, 'bad').retry, false);
  assert.strictEqual(v.classifyVolc(55000031, 'busy').kind, 'rate');
  assert.strictEqual(v.classifyVolc(45000081, 'timeout').retry, true);
});

// ---- 识别器：单向 / 中英自动 / 双向并行的结果选择 ----
function fakeSession(rec, i) {
  const s = rec.sessions[i];
  return (ev) => s.onResponse(Object.assign({ meta: null, text: '', startTime: 0, endTime: 0, detectedLanguage: '' }, ev));
}
function collect(rec) {
  const out = [];
  for (const n of ['delta', 'final', 'tdelta', 'tfinal', 'discard']) rec.on(n, (e) => out.push([n, e]));
  return out;
}

test('双向并行（中日自动）：每句只采用语种相符的方向', () => {
  const rec = new v.VolcRecognizer({ creds: { apiKey: 'k' }, pair: 'zh-ja', direction: 'auto', corpus: {} });
  assert.strictEqual(rec.mode, 'dual');
  assert.deepStrictEqual(rec.sessions.map((s) => [s.o.source, s.o.target]), [['zh', 'ja'], ['ja', 'zh']]);
  const out = collect(rec);
  const A = fakeSession(rec, 0); const B = fakeSession(rec, 1);
  // 一句日语：两个会话都会识别，A（zh→ja）检测到 ja → 丢弃；B 采用
  A({ event: 650, startTime: 1000 }); B({ event: 650, startTime: 1000 });
  A({ event: 652, text: '本日はよろしく', startTime: 1000, endTime: 2500, detectedLanguage: 'ja' });
  B({ event: 652, text: '本日はよろしくお願いします。', startTime: 1000, endTime: 2500, detectedLanguage: 'ja' });
  A({ event: 653, startTime: 1000 }); A({ event: 655, text: '错误方向的译文' });
  B({ event: 653, startTime: 1000 }); B({ event: 655, text: '今天请多关照。' });
  const finals = out.filter(([n]) => n === 'final').map(([, e]) => e);
  assert.strictEqual(finals.length, 1);
  assert.deepStrictEqual([finals[0].srcLang, finals[0].tgtLang], ['ja', 'zh']);
  const tf = out.filter(([n]) => n === 'tfinal').map(([, e]) => e.text);
  assert.deepStrictEqual(tf, ['今天请多关照。']);
  assert.ok(out.some(([n]) => n === 'discard'));
});

test('双向并行：没有语种检测时用文字特征判断；重叠片段只保留一个', () => {
  const rec = new v.VolcRecognizer({ creds: { apiKey: 'k' }, pair: 'zh-ja', direction: 'auto', corpus: {} });
  const out = collect(rec);
  const A = fakeSession(rec, 0); const B = fakeSession(rec, 1);
  A({ event: 652, text: '我们下周发货。', startTime: 0, endTime: 2000 });
  B({ event: 652, text: '我们下周发货。', startTime: 0, endTime: 2000 }); // 文字特征为中文 → B(ja→zh) 丢弃
  const finals = out.filter(([n]) => n === 'final').map(([, e]) => e);
  assert.strictEqual(finals.length, 1);
  assert.strictEqual(finals[0].srcLang, 'zh');
});

test('中英自动使用 zhen 单会话；手动方向单会话', () => {
  const a = new v.VolcRecognizer({ creds: { apiKey: 'k' }, pair: 'zh-en', direction: 'auto', corpus: {} });
  assert.strictEqual(a.mode, 'zhen');
  assert.deepStrictEqual([a.sessions[0].o.source, a.sessions[0].o.target], ['zhen', 'zhen']);
  const out = collect(a);
  fakeSession(a, 0)({ event: 652, text: 'What is the MOQ?', startTime: 0, endTime: 1000, detectedLanguage: 'en' });
  assert.deepStrictEqual([out[0][1].srcLang, out[0][1].tgtLang], ['en', 'zh']);
  const b = new v.VolcRecognizer({ creds: { apiKey: 'k' }, pair: 'zh-ko', direction: 'ko>zh', corpus: {} });
  assert.strictEqual(b.mode, 'single');
  assert.deepStrictEqual([b.sessions[0].o.source, b.sessions[0].o.target], ['ko', 'zh']);
});
