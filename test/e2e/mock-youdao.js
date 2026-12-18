'use strict';
/**
 * 模拟有道实时语音翻译：按文档校验签名 sha256(appKey+salt+curtime+secret)，
 * 收到音频后按 from 语言给出句子（先 partial，再 final）；enzh 时中英句子交替。
 */
const http = require('http');
const crypto = require('crypto');
const WebSocket = require('ws');

const SENT = {
  'zh-CHS': [['我们这次带来三款新品。', { ja: '今回は新商品を3点お持ちしました。', ko: '이번에 신제품 세 가지를 가져왔습니다.', 'en-class': 'We brought three new products this time.' }], ['起订量是五百件。', { ja: '最小発注数は500点です。', ko: '최소 주문 수량은 500개입니다.', 'en-class': 'The minimum order is 500 pieces.' }]],
  ja: [['納期はどのくらいですか？', { 'zh-CHS': '交货期大概多久？' }], ['初回は千点発注したいです。', { 'zh-CHS': '首批我们想订一千件。' }]],
  ko: [['납기는 얼마나 걸립니까?', { 'zh-CHS': '交货期需要多久？' }]],
  'en-class': [['What is the lead time?', { 'zh-CHS': '交货期是多久？' }]],
  enzh: [['我们这次带来三款新品。', { 'zh-CHS': '我们这次带来三款新品。', 'en-class': 'We brought three new products this time.' }], ['What is the lead time?', { 'zh-CHS': '交货期是多久？', 'en-class': 'What is the lead time?' }]],
};

function start(port = Number(process.env.MOCK_YOUDAO_PORT || 8100), { key = 'yd-key', secret = 'yd-secret' } = {}) {
  const server = http.createServer();
  const wss = new WebSocket.Server({ noServer: true });
  const stats = { conns: [], audioBytes: 0 };
  server.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url, 'http://x');
    const q = Object.fromEntries(u.searchParams);
    wss.handleUpgrade(req, socket, head, (ws) => {
      stats.conns.push(q);
      const send = (o) => ws.send(JSON.stringify(o));
      const ok = q.appKey === key && q.sign === crypto.createHash('sha256').update(q.appKey + q.salt + q.curtime + secret).digest('hex') && q.signType === 'v4';
      if (!ok) { send({ result: '{}', action: 'error', errorCode: '202' }); return setTimeout(() => ws.close(), 50); }
      if (!SENT[q.from] || q.rate !== '16000' || q.channel !== '1' || q.format !== 'wav') { send({ result: '{}', action: 'error', errorCode: '102' }); return setTimeout(() => ws.close(), 50); }
      send({ result: {}, action: 'started', errorCode: '0' });
      let bytes = 0; let seg = 0; let next = 32000 * 1.5; let ended = false;
      const withTime = q.from === 'zh-CHS' || q.from === 'enzh' || q.from === 'en-class';
      ws.on('message', (d, bin) => {
        if (String(d) === '{"end": "true"}') { ended = true; setTimeout(() => ws.close(1000), 100); return; }
        if (!bin || ended) return;
        bytes += d.length; stats.audioBytes += d.length;
        if (bytes >= next) {
          const list = SENT[q.from]; const [src, tr] = list[seg % list.length];
          const t = tr[q.to] || `[${q.to}] ${src}`;
          const bg = Math.round((next - 32000 * 1.2) / 32); const ed = Math.round(next / 32);
          const r = (partial, ctx, tc) => ({ result: { transPattern: 'stream', segId: seg, partial, context: ctx, tranContent: tc, ...(withTime ? { bg, ed } : {}) }, errorCode: '0', action: 'recognition' });
          send(r(true, src.slice(0, Math.ceil(src.length / 2)), t.slice(0, Math.ceil(t.length / 2))));
          send(r(false, src, t));
          seg++; next += 32000 * 1.5;
        }
      });
    });
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r({ server, stats, port: server.address().port })));
}

if (require.main === module) start().then(({ port }) => console.log('mock youdao on', port));
module.exports = { start };
