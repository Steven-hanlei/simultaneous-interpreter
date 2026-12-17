'use strict';
// 本地模拟 Zoom Scribe Live + Translator，用于端到端联调
const http = require('http');
const { WebSocketServer } = require('ws');
const PORT = +process.env.PORT || 8099;
const LINES = [['ja', '本日はよろしくお願いします。'], ['zh', '欢迎参加订货会，今天介绍三款新品。'], ['en', 'iPhone'], ['ja', '型番 SKU-2025A の価格は？']];
const stats = { sessions: 0, frames: 0, translations: 0, auth: [] };
const server = http.createServer((req, res) => {
  if (req.url === '/stats') { res.end(JSON.stringify(stats)); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    stats.auth.push(req.headers.authorization ? 'bearer' : 'none');
    const j = JSON.parse(body || '{}');
    const tgt = j.config.target_languages[0];
    stats.translations++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ request_id: 'r', result: { translations: { [tgt]: `〔${tgt}〕${j.text}` } } }));
  });
});
const wss = new WebSocketServer({ server, verifyClient: (info, cb) => (/^Bearer test-key/.test(info.req.headers.authorization || '') ? cb(true) : cb(false, 401, 'Unauthorized')), handleProtocols: (p) => (p.has('live-asr') ? 'live-asr' : false) });
wss.on('connection', (ws, req) => {
  stats.sessions++;
  if (!/^Bearer test-key/.test(req.headers.authorization || '')) { ws.close(4001, 'unauthorized'); return; }
  let n = 0; let item = 0; let config = null;
  ws.on('message', (data, isBinary) => {
    if (!isBinary) {
      const m = JSON.parse(data.toString());
      if (m.type === 'session.update') { config = m.config; ws.send(JSON.stringify({ type: 'session.created', session_id: 'S' + stats.sessions })); ws.send(JSON.stringify({ type: 'session.updated', model: config.model, language: config.language })); }
      if (m.type === 'session.close') { ws.send(JSON.stringify({ type: 'session.closed', reason: 'client' })); ws.close(); }
      return;
    }
    n++; stats.frames++;
    if (n % 15 === 5) { const [l, t] = LINES[item % LINES.length]; ws.send(JSON.stringify({ type: 'transcription.delta', item_id: 'i' + item, delta: t.slice(0, Math.ceil(t.length / 2)) })); }
    if (n % 15 === 0) {
      const [l, t] = LINES[item % LINES.length];
      ws.send(JSON.stringify({ type: 'transcription.completed', item_id: 'i' + item, transcript: t, language: l, audio_start_ms: (n - 15) * 100, audio_end_ms: n * 100 }));
      item++;
    }
  });
});
server.listen(PORT, () => console.log('mock on', PORT));
