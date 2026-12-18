'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start } = require('./e2e/mock-youdao');

async function withMock(fn) {
  const m = await start(0);
  process.env.MI_YOUDAO_URL_TEST = `ws://127.0.0.1:${m.port}/`;
  try { await fn(m); } finally { m.server.closeAllConnections && m.server.closeAllConnections(); m.server.close(); }
}
const load = () => { delete require.cache[require.resolve('../src/main/providers/youdao')]; process.env.MI_YOUDAO_URL = process.env.MI_YOUDAO_URL_TEST; return require('../src/main/providers/youdao'); };
const creds = { appKey: 'yd-key', appSecret: 'yd-secret' };

function run(rec, ms) {
  const out = { finals: [], tfinals: {}, deltas: 0, errors: [] };
  rec.on('final', (e) => out.finals.push(e));
  rec.on('tfinal', (e) => { out.tfinals[e.itemId] = e.text; });
  rec.on('delta', () => out.deltas++);
  rec.on('error', (e) => out.errors.push(e));
  return new Promise((resolve) => {
    rec.on('ready', () => {
      let n = 0;
      const t = setInterval(() => { rec.sendAudio(Buffer.alloc(6400)); if (++n * 200 >= ms) { clearInterval(t); setTimeout(() => { rec.close(300); setTimeout(() => resolve(out), 400); }, 300); } }, 5);
    });
    rec.on('closed', () => setTimeout(() => resolve(out), 50));
    rec.connect();
  });
}

test('有道：签名正确，指定方向（中→日）逐句返回原文和译文', () => withMock(async (m) => {
  const { YoudaoProvider } = load();
  const p = new YoudaoProvider({ getCreds: () => creds });
  const out = await run(p.createRecognizer({ pair: 'zh-ja', direction: 'zh>ja', channel: 'self' }), 3600);
  assert.deepStrictEqual(out.errors, []);
  assert.strictEqual(m.stats.conns[0].from, 'zh-CHS'); assert.strictEqual(m.stats.conns[0].to, 'ja');
  assert.ok(out.finals.length >= 2);
  assert.strictEqual(out.finals[0].text, '我们这次带来三款新品。');
  assert.strictEqual(out.finals[0].srcLang, 'zh'); assert.strictEqual(out.finals[0].tgtLang, 'ja');
  assert.strictEqual(out.tfinals[out.finals[0].itemId], '今回は新商品を3点お持ちしました。');
  assert.ok(out.deltas >= 2, '有中间结果');
  assert.ok(typeof out.finals[0].startMs === 'number' && out.finals[0].endMs > out.finals[0].startMs);
}));

test('有道：中日自动 → 按通道固定方向（我方 中→日，对方 日→中）', () => withMock(async (m) => {
  const { YoudaoProvider } = load();
  const p = new YoudaoProvider({ getCreds: () => creds });
  const peer = p.createRecognizer({ pair: 'zh-ja', direction: 'auto', channel: 'peer' });
  assert.match(peer.fixedNote, /对方已固定为 ja>zh/);
  const out = await run(peer, 2000);
  assert.strictEqual(m.stats.conns[0].from, 'ja'); assert.strictEqual(m.stats.conns[0].to, 'zh-CHS');
  assert.strictEqual(out.finals[0].text, '納期はどのくらいですか？');
  assert.strictEqual(out.tfinals[out.finals[0].itemId], '交货期大概多久？');
  const self = p.createRecognizer({ pair: 'zh-ko', direction: 'auto', channel: 'self' });
  assert.match(self.fixedNote, /我方已固定为 zh>ko/);
}));

test('有道：中英自动 → 两个连接（中英混合识别），中文句用英文译文，英文句用中文译文', () => withMock(async (m) => {
  const { YoudaoProvider } = load();
  const p = new YoudaoProvider({ getCreds: () => creds });
  const out = await run(p.createRecognizer({ pair: 'zh-en', direction: 'auto', channel: 'self' }), 3600);
  assert.deepStrictEqual(m.stats.conns.map((c) => `${c.from}>${c.to}`).sort(), ['enzh>en-class', 'enzh>zh-CHS']);
  assert.strictEqual(out.finals.length, 2, '每句只输出一次');
  const [a, b] = out.finals;
  assert.deepStrictEqual([a.text, a.srcLang, a.tgtLang, out.tfinals[a.itemId]], ['我们这次带来三款新品。', 'zh', 'en', 'We brought three new products this time.']);
  assert.deepStrictEqual([b.text, b.srcLang, b.tgtLang, out.tfinals[b.itemId]], ['What is the lead time?', 'en', 'zh', '交货期是多久？']);
}));

test('有道：密钥错误 → 不重试的鉴权错误；没有凭证时给出提示', () => withMock(async () => {
  const { YoudaoProvider, classifyYoudao } = load();
  const p = new YoudaoProvider({ getCreds: () => ({ appKey: 'yd-key', appSecret: 'wrong' }) });
  const out = await run(p.createRecognizer({ pair: 'zh-ja', direction: 'zh>ja' }), 400);
  assert.strictEqual(out.errors[0].kind, 'auth'); assert.strictEqual(out.errors[0].retry, false);
  assert.match(out.errors[0].text, /签名校验失败/);
  assert.strictEqual(classifyYoudao('411').retry, true);
  assert.strictEqual(classifyYoudao('4412').retry, true);
  assert.strictEqual(classifyYoudao('110').retry, false);
  const empty = new YoudaoProvider({ getCreds: () => ({}) });
  assert.strictEqual(empty.hasCredentials(), false);
  assert.strictEqual(empty.maxSessionMs, 55 * 60 * 1000);
}));
