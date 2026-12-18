'use strict';
/**
 * 两个代理：
 *  - /proxy/ast：同声传译 WebSocket，原样双向转发到火山引擎，服务器加上真实凭证；按连接记录音频时长
 *  - /proxy/llm/*：方舟 OpenAI 兼容接口（会议纪要），流式原样转发；记录 tokens 用量
 */
const crypto = require('crypto');
const WebSocket = require('ws');

const bearer = (req) => { const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i); return m ? m[1] : ''; };

function rawHttp(socket, status, body, extra = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const head = [`HTTP/1.1 ${status} ${({ 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 429: 'Too Many Requests', 502: 'Bad Gateway' })[status] || 'Error'}`,
    'Content-Type: application/json; charset=utf-8', `Content-Length: ${Buffer.byteLength(text)}`, 'Connection: close',
    ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`)];
  try { socket.write(head.join('\r\n') + '\r\n\r\n' + text); } catch (_) { /* ignore */ }
  socket.destroy();
}

/** 有道实时语音翻译：只放行这些参数，签名由服务器加上 */
const YD_PARAMS = ['from', 'to', 'format', 'channel', 'rate', 'version', 'transPattern', 'streamEpType', 'noitn'];
function youdaoTarget(req, cfg) {
  const inQ = new URL(req.url, 'http://x').searchParams;
  const u = new URL(cfg.youdao.url);
  for (const k of YD_PARAMS) if (inQ.has(k)) u.searchParams.set(k, String(inQ.get(k)).slice(0, 40));
  const salt = crypto.randomUUID(); const curtime = String(Math.floor(Date.now() / 1000));
  u.searchParams.set('appKey', cfg.youdao.appKey); u.searchParams.set('salt', salt); u.searchParams.set('curtime', curtime); u.searchParams.set('signType', 'v4');
  u.searchParams.set('sign', crypto.createHash('sha256').update(cfg.youdao.appKey + salt + curtime + cfg.youdao.appSecret).digest('hex'));
  return { url: u.toString(), headers: {}, lang: `${inQ.get('from') || ''}>${inQ.get('to') || ''}` };
}

/** 同传 WebSocket 代理（在 http server 的 upgrade 事件里调用）；service：'volc' 或 'youdao' */
function astUpgrade({ req, socket, head, cfg, store, log, wss, service = 'volc' }) {
  const auth = store.checkToken(bearer(req));
  if (!auth) return rawHttp(socket, 401, { error: { code: 'Unauthorized', message: '企业登录已过期或已被停用，请重新扫码登录' } });
  const { user } = auth;
  let target;
  if (service === 'youdao') {
    if (!cfg.youdao.appKey || !cfg.youdao.appSecret) return rawHttp(socket, 503, { error: { code: 'NotConfigured', message: '企业服务器未配置有道实时语音翻译（YOUDAO_APP_KEY / YOUDAO_APP_SECRET）' } });
    target = youdaoTarget(req, cfg);
  } else {
    const h = {
      'X-Api-Resource-Id': cfg.volc.resourceId,
      'X-Api-Connect-Id': String(req.headers['x-api-connect-id'] || crypto.randomUUID()).slice(0, 64),
    };
    if (cfg.volc.apiKey) h['X-Api-Key'] = cfg.volc.apiKey;
    else { h['X-Api-App-Key'] = cfg.volc.appId; h['X-Api-Access-Key'] = cfg.volc.accessToken; }
    target = { url: cfg.volc.astUrl, headers: h };
  }

  const up = new WebSocket(target.url, { headers: target.headers, handshakeTimeout: 12000, perMessageDeflate: false });
  let done = false;
  socket.on('error', () => { if (!done) { done = true; up.terminate(); } });
  // 上游握手失败：把状态码和内容原样交给客户端，客户端按原来的规则提示（凭证无效、额度用完等）
  up.on('unexpected-response', (_rq, res) => {
    let body = '';
    res.on('data', (c) => { if (body.length < 4000) body += c; });
    let sent = false;
    const reply = () => { if (sent) return; sent = true; done = true; log(`同传上游拒绝 ${res.statusCode}（${user.userId}）：${body.slice(0, 200)}`); rawHttp(socket, res.statusCode || 502, body || { error: { message: '上游拒绝连接' } }); };
    res.on('end', reply); res.on('close', reply); res.on('error', reply);
  });
  up.on('error', (e) => { if (!done) { done = true; log(`同传上游连接失败：${e.message}`); rawHttp(socket, 502, { error: { code: 'UpstreamUnavailable', message: `企业服务器连接火山引擎失败：${e.message}` } }); } });
  up.on('open', () => {
    if (done) { up.terminate(); return; }
    done = true;
    wss.handleUpgrade(req, socket, head, (client) => {
      const t0 = Date.now(); let bytes = 0; let closed = false;
      const finish = () => {
        if (closed) return; closed = true;
        const connSec = Math.round((Date.now() - t0) / 1000);
        const audioSec = Math.round(bytes / 32000); // 16 kHz、16 bit 单声道：每秒约 32000 字节
        store.addUsage({ kind: 'ast', userId: user.userId, connSec, audioSec, service });
      };
      client.on('message', (data, isBinary) => {
        if (isBinary) bytes += data.length;
        if (up.readyState === WebSocket.OPEN) up.send(data, { binary: isBinary });
      });
      up.on('message', (data, isBinary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary }); });
      const safeCode = (c) => (c >= 1000 && c <= 4999 && ![1004, 1005, 1006, 1015].includes(c) ? c : 1000);
      client.on('close', (code, reason) => { finish(); if (up.readyState <= WebSocket.OPEN) up.close(safeCode(code), reason); });
      up.on('close', (code, reason) => { finish(); if (client.readyState <= WebSocket.OPEN) client.close(safeCode(code), reason); });
      client.on('error', () => { finish(); up.terminate(); });
      up.on('error', () => { finish(); client.terminate(); });
    });
  });
}

/** 方舟（会议纪要）代理 */
async function llmProxy({ req, res, cfg, store, log, sub }) {
  const auth = store.checkToken(bearer(req));
  if (!auth) return json(res, 401, { error: { code: 'Unauthorized', message: '企业登录已过期或已被停用，请重新扫码登录' } });
  if (!cfg.ark.apiKey) return json(res, 503, { error: { code: 'NotConfigured', message: '企业服务器未配置火山方舟 ARK_API_KEY' } });
  if (!/^(chat\/completions|models)$/.test(sub)) return json(res, 404, { error: { message: 'not found' } });
  let body = null;
  if (req.method === 'POST') {
    const raw = await readBody(req, 4 * 1024 * 1024);
    try { body = JSON.parse(raw || '{}'); } catch (_) { return json(res, 400, { error: { message: '请求不是 JSON' } }); }
    if (body.stream) body.stream_options = { ...(body.stream_options || {}), include_usage: true };
  }
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  let up;
  try {
    up = await fetch(`${cfg.ark.baseUrl}/${sub}`, {
      method: req.method,
      headers: { Authorization: `Bearer ${cfg.ark.apiKey}`, 'Content-Type': 'application/json', Accept: req.headers.accept || '*/*' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
  } catch (e) {
    if (ac.signal.aborted) return;
    log(`方舟连接失败：${e.message}`);
    return json(res, 502, { error: { code: 'UpstreamUnavailable', message: `企业服务器连接火山方舟失败：${e.message}` } });
  }
  res.writeHead(up.status, { 'Content-Type': up.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-cache' });
  const model = body && body.model;
  let usage = null; let tail = ''; let whole = '';
  const isSse = /event-stream/.test(up.headers.get('content-type') || '');
  try {
    for await (const chunk of up.body) {
      res.write(chunk);
      const text = Buffer.from(chunk).toString('utf8');
      if (isSse) {
        tail += text;
        const lines = tail.split('\n'); tail = lines.pop();
        for (const l of lines) {
          if (!l.startsWith('data:') || !/"usage"/.test(l)) continue;
          try { const j = JSON.parse(l.slice(5)); if (j.usage) usage = j.usage; } catch (_) { /* ignore */ }
        }
      } else if (whole.length < 2e6) whole += text;
    }
  } catch (_) { /* 客户端取消 */ }
  res.end();
  if (!isSse && whole) { try { const j = JSON.parse(whole); if (j.usage) usage = j.usage; } catch (_) { /* ignore */ } }
  if (sub === 'chat/completions' && up.ok) {
    store.addUsage({ kind: 'llm', userId: auth.user.userId, model, inTokens: (usage && usage.prompt_tokens) || 0, outTokens: (usage && usage.completion_tokens) || 0 });
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}
function json(res, status, obj) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }

module.exports = { astUpgrade, llmProxy, readBody, json, bearer };
