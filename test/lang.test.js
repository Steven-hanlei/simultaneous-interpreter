'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../src/shared/lang');

test('中日模式：日语、中文、带品牌型号的中文', () => {
  assert.deepStrictEqual(L.decideLanguage('今日はよろしくお願いします。', 'ja', 'zh-ja'), { src: 'ja', tgt: 'zh', ambiguous: false });
  assert.deepStrictEqual(L.decideLanguage('这款产品的价格是多少？', 'zh', 'zh-ja'), { src: 'zh', tgt: 'ja', ambiguous: false });
  // 识别服务误判为英语，也不能产生中英字幕
  const r = L.decideLanguage('我们的 iPhone 15 Pro 和 SKU-2025A 都有货', 'en', 'zh-ja');
  assert.strictEqual(r.src, 'zh'); assert.strictEqual(r.tgt, 'ja');
  // 只有英文缩写
  const r2 = L.decideLanguage('OK', 'en', 'zh-ja');
  assert.ok(['zh', 'ja'].includes(r2.src) && ['zh', 'ja'].includes(r2.tgt));
});

test('中英模式：品牌不导致误判', () => {
  assert.strictEqual(L.decideLanguage('这个 iPhone 的 SKU 是 A2025', null, 'zh-en').src, 'zh');
  assert.strictEqual(L.decideLanguage('Could you send me the quotation by Friday?', 'en', 'zh-en').src, 'en');
  assert.strictEqual(L.decideLanguage('What is the MOQ for SKU 8821?', null, 'zh-en').tgt, 'zh');
});

test('中韩模式', () => {
  assert.strictEqual(L.decideLanguage('안녕하세요, 반갑습니다.', 'ko', 'zh-ko').src, 'ko');
  assert.strictEqual(L.decideLanguage('请问交货期是多久？', 'ja', 'zh-ko').src, 'zh');
  assert.strictEqual(L.decideLanguage('请问交货期是多久？', 'ja', 'zh-ko').tgt, 'ko');
});

test('显示规则：中日混合无法区分时中文大字', () => {
  assert.strictEqual(L.primarySide({ srcLang: 'zh', tgtLang: 'ja', ambiguous: false }), 'tgt');
  assert.strictEqual(L.primarySide({ srcLang: 'zh', tgtLang: 'ja', ambiguous: true }), 'src');
  assert.strictEqual(L.primarySide({ srcLang: 'ja', tgtLang: 'zh', ambiguous: true }), 'tgt');
});

test('清理与空白判断', () => {
  assert.strictEqual(L.cleanText('  [laughter] ，，好的。。。。'), '好的…');
  assert.strictEqual(L.hasWords(' 。， '), false);
  assert.strictEqual(L.hasWords('嗯'), true);
});

test('术语：纠错、保护与还原', () => {
  const g = L.parseGlossary('雪花秀 | 雪花袖,血花秀 | 雪花秀\n# 注释\n网关||ゲートウェイ');
  assert.strictEqual(g.length, 2);
  assert.strictEqual(L.applyCorrections('这次的雪花袖套装', g).text, '这次的雪花秀套装');
  const p = L.protectTerms('网关需要升级', g);
  assert.strictEqual(p.text, '⟦2⟧需要升级'.replace('2', String(p.slots[0].id)));
  assert.strictEqual(L.restoreTerms('⟦1⟧のアップグレードが必要です', p.slots), 'ゲートウェイのアップグレードが必要です');
  assert.deepStrictEqual(L.hotwordPhrases(['Apollo'], g), ['Apollo', '雪花秀', '网关']);
});

test('数字核对', () => {
  assert.deepStrictEqual(L.missingNumbers('单价 12.5 美元，订 3000 件，货号 A8821', 'Unit price $12.5, 3,000 pcs, item A8821'), []);
  assert.deepStrictEqual(L.missingNumbers('货号 8821', 'item 8812'), ['8821']);
});

test('相似与回声判定', () => {
  assert.ok(L.similarText('我们下周一发货。', '我们下周一发货'));
  assert.ok(!L.similarText('好的', '好吧'));
  const peer = [{ text: '今日は新商品の価格についてご説明します', start: 1000, end: 4000 }];
  assert.ok(L.isEcho({ text: '新商品の価格についてご説明します', start: 1500, end: 4200 }, peer));
  assert.ok(!L.isEcho({ text: '新商品の価格についてご説明します', start: 20000, end: 23000 }, peer));
  assert.ok(!L.isEcho({ text: '我觉得价格可以再谈一下', start: 1500, end: 4200 }, peer));
});

test('流式分句：只取已说完的部分', () => {
  assert.strictEqual(L.endedUpTo('我们这次带来了三款新品，第一款是'), '我们这次带来了三款新品，'.length);
  assert.strictEqual(L.endedUpTo('好的，'), 0);
  assert.strictEqual(L.endedUpTo('还在说'), 0);
});
