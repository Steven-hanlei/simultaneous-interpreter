'use strict';
const test = require('node:test');
const assert = require('node:assert');
const MD = require('../src/shared/md');
const M = require('../src/main/minutes');

const SAMPLE = `## 会议概要
双方讨论了春季新品的**批发价**与交期。

## 主要议题与讨论
### 议题一：价格
- 我方：批发价每件 128 元
  - 起订量 500 件
- 对方：希望再降价

## 待办事项
| 事项 | 负责方 | 截止时间 |
|---|---|---|
| 发送报价单 | 我方 | 4 月 15 日 |

## 未决问题与后续跟进
1. 交期待确认
2. 包装方式`;

test('Markdown 解析：标题、列表层级、表格、加粗', () => {
  const b = MD.parse(SAMPLE);
  assert.deepStrictEqual(b.map((x) => x.type), ['h', 'p', 'h', 'h', 'ul', 'h', 'table', 'h', 'ol']);
  assert.deepStrictEqual(b[1].runs.filter((r) => r.bold).map((r) => r.text), ['批发价']);
  assert.deepStrictEqual(b[4].items.map((i) => i.level), [0, 1, 0]);
  assert.strictEqual(MD.plain(b[6].rows[0][2]), '4 月 15 日');
});

test('TXT 导出：可读的纯文本', () => {
  const t = MD.toText(SAMPLE);
  assert.match(t, /【会议概要】/);
  assert.match(t, /・我方：批发价每件 128 元/);
  assert.match(t, /1\. 事项：发送报价单；负责方：我方；截止时间：4 月 15 日/);
  assert.doesNotMatch(t, /\*\*|\|---/);
});

function entries(n, start = Date.now() - n * 10000) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const self = i % 2 === 0;
    out.push({ id: `e${i}`, channel: self ? 'self' : 'peer', ts: start + i * 10000, endAt: start + i * 10000 + 3000, status: 'final',
      src: self ? `我方第${i}句，单价 128 元，货号 SKU-2025A。` : `相手の${i}番目の発言です。`, srcLang: self ? 'zh' : 'ja', tgtLang: self ? 'ja' : 'zh', tgt: self ? `第${i}句の訳` : `对方第${i}句的中文译文` });
  }
  return out;
}

test('发给模型的记录：中文为主，外语附原文', () => {
  const l = M.transcriptLines(entries(2));
  assert.match(l[0], /我方：我方第0句，单价 128 元，货号 SKU-2025A。$/);
  assert.match(l[1], /对方：对方第1句的中文译文（原文日语：相手の1番目の発言です。）$/);
});

test('Word 导出生成有效的 docx', async () => {
  const es = entries(4);
  const r = { markdown: SAMPLE, info: M.meetingInfo(es), model: 'test-model', createdAt: Date.now(), final: true };
  const buf = await M.toDocx(r, es, true);
  assert.strictEqual(buf.slice(0, 2).toString(), 'PK'); // zip
  const txt = M.toTxt(r, es, true);
  assert.match(txt, /附录：双语记录/);
  assert.match(txt, /会议时间：/);
});

function fakeLlm() {
  const calls = [];
  return {
    calls,
    async chat(messages) {
      calls.push(messages);
      const sys = messages[0].content;
      if (sys.startsWith('你是会议记录员')) return `- 要点${calls.length}`;
      return `## 会议概要\n第${calls.length}次纪要`;
    },
  };
}

function manager(store, opts = {}) {
  const llm = fakeLlm();
  // 这些用例测试“会议中定时更新”（live）；默认行为另有用例
  const settings = { minutes: { auto: true, live: true, intervalSec: 45, lang: 'zh', model: 'm', ...opts } };
  const updates = [];
  const m = new M.MinutesManager({ store, llm, getSettings: () => settings, hasKey: () => true, logger: { info() {}, warn() {} }, onUpdate: (s) => updates.push(s) });
  clearInterval(m.timer); // 测试中手动驱动
  return { m, llm, updates, settings };
}

function fakeStore(list) {
  return { meetingStart: 1, list: () => list };
}

test('会议中按间隔更新；没有新发言不重复请求；停止后生成最终版', async () => {
  const list = entries(3);
  const { m, llm } = manager(fakeStore(list));
  m.setRunState('running');
  m.tick();
  assert.strictEqual(llm.calls.length, 0, '未到 45 秒不更新');
  m.nextAt = 0; m.tick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(llm.calls.length, 1);
  assert.strictEqual(m.result.final, false);
  assert.match(llm.calls[0][1].content, /会议仍在进行中/);
  m.nextAt = 0; m.tick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(llm.calls.length, 1, '没有新发言时不重复请求');
  list.push(...entries(1, Date.now()).map((e) => ({ ...e, id: 'new1' })));
  m.setRunState('stopped');
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(llm.calls.length, 2);
  assert.strictEqual(m.result.final, true);
  assert.match(llm.calls[1][1].content, /会议已结束/);
  m.dispose();
});

test('长会议增量：较早的记录压缩成要点，只压缩一次', async () => {
  const list = entries(800); // 远超单段长度
  const { m, llm } = manager(fakeStore(list));
  m.setRunState('running');
  m.nextAt = 0; m.tick();
  await new Promise((r) => setTimeout(r, 20));
  const notesCalls = llm.calls.filter((c) => c[0].content.startsWith('你是会议记录员')).length;
  assert.ok(notesCalls >= 1);
  const covered = m.covered;
  const final1 = llm.calls[llm.calls.length - 1][1].content;
  assert.match(final1, /会议前段要点/);
  assert.ok(final1.length < 30000, '单次请求长度受控');
  // 再来几句：不会把已压缩的部分再压缩一次
  list.push(...entries(3, Date.now()).map((e, i) => ({ ...e, id: `n${i}` })));
  const before = llm.calls.length;
  m.nextAt = 0; m.tick();
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(llm.calls.length, before + 1);
  assert.strictEqual(m.covered, covered);
  m.dispose();
});

test('鉴权错误后暂停自动更新，修改设置后恢复', async () => {
  const list = entries(3);
  const { m, llm } = manager(fakeStore(list));
  llm.chat = async () => { const e = new Error('Unauthorized'); e.status = 401; throw e; };
  m.setRunState('running');
  m.nextAt = 0; m.tick();
  await new Promise((r) => setImmediate(r));
  assert.ok(m.blocked);
  assert.match(m.error, /鉴权失败/);
  m.settingsChanged();
  assert.ok(!m.blocked);
  m.dispose();
});

test('清空纪要：丢弃当前纪要，之后只总结清空之后的发言，翻译记录不受影响', async () => {
  const list = entries(3, Date.now() - 60000);
  const { m, llm } = manager(fakeStore(list));
  m.setRunState('running');
  m.nextAt = 0; m.tick();
  await new Promise((r) => setImmediate(r));
  assert.ok(m.result);
  const st = m.clear();
  assert.strictEqual(st.result, null);
  assert.strictEqual(st.sentences, 0);
  assert.strictEqual(st.running, true, '清空后会议继续');
  assert.strictEqual(list.length, 3, '翻译记录不受影响');
  m.nextAt = 0; m.tick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(llm.calls.length, 1, '清空后没有新发言时不生成');
  await new Promise((r) => setTimeout(r, 5));
  list.push(...entries(2, Date.now()).map((e, i) => ({ ...e, id: 'after' + i, src: '清空后的新发言' + i })));
  m.nextAt = 0; m.tick();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(llm.calls.length, 2);
  const sent = llm.calls[1][1].content;
  assert.strictEqual(m.status().sentences, 2, '只包含清空之后的 2 句');
  assert.ok(!sent.includes(list[0].src), '不再包含清空之前的发言');
  assert.ok(sent.includes('清空后的新发言0'), '包含清空之后的发言');
  m.dispose();
});

// ---------- 多个纪要模型：额度用完自动换下一个 ----------
function fakeNet(behavior) {
  const calls = [];
  const mkRes = (status, obj) => ({
    ok: status < 300, status, statusText: String(status),
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(obj), json: async () => obj,
    clone() { return this; },
  });
  return {
    calls,
    fetch: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      calls.push(body ? body.model : url);
      const r = behavior(body ? body.model : null, url, body);
      return mkRes(r.status, r.body);
    },
  };
}
const okBody = (t) => ({ choices: [{ message: { content: t } }] });
const errBody = (code, message) => ({ error: { code, message } });

test('纪要模型：第一个额度用完（QuotaExceeded）自动换下一个，并记住跳过', async () => {
  const { LlmClient } = require('../src/main/minutes');
  const net = fakeNet((m) => (m === 'doubao-a' ? { status: 429, body: errBody('QuotaExceeded', 'Your account has exhausted its free trial quota for the [doubao-a] model.') } : { status: 200, body: okBody('来自 ' + m) }));
  const switches = [];
  const c = new LlmClient({ getConfig: () => ({ model: 'doubao-a\nglm-b\nkimi-c', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }), getKey: () => 'k', net, onSwitch: (a, b) => switches.push([a, b]) });
  c.lastModel = 'doubao-a';
  assert.strictEqual(await c.chat([{ role: 'user', content: 'hi' }]), '来自 glm-b');
  assert.deepStrictEqual(net.calls, ['doubao-a', 'glm-b']);
  assert.deepStrictEqual(switches, [['doubao-a', 'glm-b']]);
  assert.strictEqual(c.lastModel, 'glm-b');
  net.calls.length = 0;
  await c.chat([{ role: 'user', content: 'hi' }]);
  assert.deepStrictEqual(net.calls, ['glm-b'], '额度用完的模型暂时跳过，不再反复请求');
});

test('纪要模型：安心体验模式（SetLimitExceeded）、未开通（404）都会换；限流（RequestBurstTooFast）不换', async () => {
  const { LlmClient, modelUnavailable } = require('../src/main/minutes');
  assert.strictEqual(modelUnavailable(429, 'SetLimitExceeded', 'reached the set inference limit'), 'quota');
  assert.strictEqual(modelUnavailable(429, 'AccountQuotaExceeded', 'You have exceeded the weekly usage quota.'), 'quota');
  assert.strictEqual(modelUnavailable(404, 'InvalidEndpointOrModel.NotFound', 'The model or endpoint does not exist'), 'notOpen');
  assert.strictEqual(modelUnavailable(403, 'AccountOverdueError', 'overdue'), 'balance');
  assert.strictEqual(modelUnavailable(429, 'RequestBurstTooFast', 'too fast'), '');
  assert.strictEqual(modelUnavailable(429, 'ServerOverloaded', 'overload'), '');
  const net = fakeNet((m) => (m === 'a' ? { status: 429, body: errBody('RequestBurstTooFast', 'too fast') } : { status: 200, body: okBody('b') }));
  const c = new LlmClient({ getConfig: () => ({ model: 'a\nb' }), getKey: () => 'k', net });
  await assert.rejects(() => c.chat([{ role: 'user', content: 'hi' }]), (e) => e.status === 429 && !e.allUnavailable);
  assert.deepStrictEqual(net.calls, ['a'], '临时限流不换模型，交给原有的重试');
});

test('纪要模型：全部不可用时给出清楚的提示；逐个测试；读取模型列表', async () => {
  const { LlmClient, parseModels } = require('../src/main/minutes');
  assert.deepStrictEqual(parseModels(' a ，b\n\nc;a '), ['a', 'b', 'c']);
  const net = fakeNet((m, url) => {
    if (/\/models$/.test(url)) return { status: 200, body: { data: [{ id: 'doubao-seed-2-1-lite-260915' }, { id: 'glm-x' }] } };
    if (m === 'a') return { status: 429, body: errBody('SetLimitExceeded', 'reached the set inference limit') };
    if (m === 'b') return { status: 404, body: errBody('InvalidEndpointOrModel.NotFound', 'does not exist') };
    return { status: 200, body: okBody('连接正常') };
  });
  const c = new LlmClient({ getConfig: () => ({ model: 'a,b' }), getKey: () => 'k', net });
  await assert.rejects(() => c.chat([{ role: 'user', content: 'hi' }]), (e) => e.allUnavailable && /a 额度已用完；b 不存在或未开通/.test(e.message));
  const c2 = new LlmClient({ getConfig: () => ({ model: 'a\nc' }), getKey: () => 'k', net });
  const r = await c2.testAll();
  assert.deepStrictEqual(r.map((x) => [x.model, x.ok]), [['a', false], ['c', true]]);
  assert.deepStrictEqual(await c2.listModels(), ['doubao-seed-2-1-lite-260915', 'glm-x']);
});

test('纪要模型：不接受“关闭深度思考”参数的模型，去掉该参数自动重发', async () => {
  const { LlmClient } = require('../src/main/minutes');
  const net = fakeNet((m, url, body) => (body.thinking ? { status: 400, body: errBody('InvalidParameter', 'The parameter thinking.type specified in the request is not valid for model kimi') } : { status: 200, body: okBody('ok ' + m) }));
  const c = new LlmClient({ getConfig: () => ({ model: 'kimi-k3-1-pro-261024', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }), getKey: () => 'k', net });
  assert.strictEqual(await c.chat([{ role: 'user', content: 'hi' }]), 'ok kimi-k3-1-pro-261024');
  assert.strictEqual(net.calls.length, 2);
});

test('设置：旧版的单个默认纪要模型自动换成多模型列表，自己填的不动', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const { SettingsStore, ARK_MODELS } = require('../src/main/settings');
  const mk = (model) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-set-')); fs.writeFileSync(path.join(d, 'settings.json'), JSON.stringify({ minutes: { model } })); return new SettingsStore(d, null, null).get().minutes.model; };
  assert.strictEqual(mk('doubao-seed-2-1-lite-260915'), ARK_MODELS.join('\n'));
  assert.strictEqual(mk('my-own-model'), 'my-own-model');
  assert.ok(ARK_MODELS.includes('glm-5-4-261123') && ARK_MODELS.includes('kimi-k3-1-pro-261024') && ARK_MODELS.length === 10);
});

test('默认：会议中不定时更新（节省额度），点击停止后只生成一次纪要；立即更新仍可用', async () => {
  const list = entries(6, Date.now() - 60000);
  const { m, llm } = manager(fakeStore(list), { live: undefined });
  m.setRunState('running');
  assert.strictEqual(m.status().live, false);
  for (let i = 0; i < 5; i++) { m.nextAt = 0; m.tick(); }
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(llm.calls.length, 0, '会议进行中不调用大模型');
  assert.strictEqual(m.status().nextAt, 0);
  m.updateNow();
  await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(llm.calls.length, 1, '手动“立即更新”仍然可用');
  list.push(...entries(2, Date.now()).map((e, i) => ({ ...e, id: 'n' + i, src: '新发言' + i })));
  m.setRunState('stopped');
  await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(llm.calls.length, 2, '停止后生成一次最终版');
  assert.ok(m.result.final);
  m.dispose();
});
