'use strict';
// 本地模拟火山同传 2.0（AST v2），用于端到端联调
const http = require('http');
const { WebSocketServer } = require('ws');
const v = require('../../src/main/providers/volc');
const { fStr, fInt, fMsg } = v._pb;
const PORT = +process.env.PORT || 8098;
const LINES = [['ja', '本日はよろしくお願いします。', '今天请多关照。'], ['zh', '欢迎参加订货会，今天介绍三款新品。', '受注会へようこそ。本日は新商品を3つご紹介します。']];
const stats = { sessions: 0, frames: 0, starts: [] };
const LINES2 = [
  ['zh', '我们这次带来三款新品，批发价每件一百二十八元。', '今回は新商品を3点お持ちしました。卸価格は1点128元です。'],
  ['zh', '起订量五百件，四月十五日前下单可以打九五折。', '最小発注数は500点で、4月15日までのご注文は5%割引です。'],
  ['ja', '型番SKU-2025Aの納期はどのくらいですか？', '型号 SKU-2025A 的交货期大概多久？'],
  ['ja', '初回は千点発注したいと考えています。', '首批我们想订一千件。'],
];
function fields(buf) { const out = []; let p = 0; const rv = () => { let r = 0n, s = 0n, b; do { b = buf[p++]; r |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return r; }; while (p < buf.length) { const k = rv(); const f = Number(k >> 3n), w = Number(k & 7n); if (w === 0) out.push([f, Number(rv())]); else { const n = Number(rv()); out.push([f, buf.subarray(p, p + n)]); p += n; } } return out; }
const resp = (o) => Buffer.concat([o.status ? fMsg(1, Buffer.concat([fStr(1, 's'), fInt(3, o.status), fStr(4, o.msg || '')])) : Buffer.alloc(0), fInt(2, o.event), fStr(4, o.text), fInt(5, o.start), fInt(6, o.end), fStr(9, o.lang)]);
const server = http.createServer((req, res) => res.end(JSON.stringify(stats)));
const wss = new WebSocketServer({ server, verifyClient: (info, cb) => (info.req.headers['x-api-key'] === 'volc-test' && info.req.headers['x-api-resource-id'] === 'volc.service_type.10053' ? cb(true) : cb(false, 401, 'Unauthorized')) });
wss.on('connection', (ws) => {
  stats.sessions++;
  let src = '', tgt = '', n = 0, item = 0;
  ws.on('message', (data) => {
    const top = fields(data);
    const ev = (top.find(([f]) => f === 2) || [])[1];
    if (ev === 100) {
      const req = fields(top.find(([f]) => f === 6)[1]);
      src = Buffer.from(req.find(([f]) => f === 2)[1]).toString(); tgt = Buffer.from(req.find(([f]) => f === 3)[1]).toString();
      stats.starts.push(`${src}>${tgt}`);
      ws.send(resp({ event: 150, status: 20000000, msg: 'OK' }));
    } else if (ev === 200) {
      n++; stats.frames++;
      // 双通道排查：按会话的源语言给出对应语言的句子（我方中文、对方日语），句子内容各不相同
      const pool = process.env.MOCK_BY_SOURCE ? LINES2.filter((l) => l[0] === src) : LINES;
      const [lang, text, tr] = pool[item % pool.length];
      const t0 = (n - 1) * 100;
      if (n % 20 === 3) { ws.send(resp({ event: 650, start: t0 })); ws.send(resp({ event: 651, text: text.slice(0, 4) })); }
      if (n % 20 === 8) ws.send(resp({ event: 651, text: text.slice(0, 9) }));
      if (n % 20 === 12) {
        const st = (n - 9) * 100;
        // 源语言与本会话相符时给出正常识别；否则给出“错误方向”的识别（检测语种仍为真实语种）
        ws.send(resp({ event: 652, text, start: st, end: n * 100, lang }));
        ws.send(resp({ event: 653, start: st }));
        ws.send(resp({ event: 654, text: (lang === src ? tr : '错误方向').slice(0, 3) }));
      }
      if (n % 20 === 14) { ws.send(resp({ event: 655, text: lang === src ? tr : '错误方向译文' })); item++; }
    } else if (ev === 102) {
      ws.send(resp({ event: 152 })); ws.close();
    }
  });
});
server.listen(PORT, () => console.log('mock volc on', PORT));
