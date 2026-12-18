'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const WebSocket = require('ws');
const { createServer } = require('../src/server');

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const get = async (url, opts = {}) => { const r = await fetch(url, { redirect: 'manual', ...opts }); return r; };

async function setup() {
  // ---- 模拟企业微信 ----
  const wecom = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const j = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (u.pathname === '/cgi-bin/gettoken') return j(u.searchParams.get('corpsecret') === 'sec' ? { errcode: 0, access_token: 'AT', expires_in: 7200 } : { errcode: 40001, errmsg: 'invalid secret' });
    if (u.pathname === '/cgi-bin/auth/getuserinfo') {
      const code = u.searchParams.get('code');
      if (code === 'code-zhang') return j({ errcode: 0, userid: 'zhangsan' });
      if (code === 'code-outsider') return j({ errcode: 0, openid: 'oXXX' });
      return j({ errcode: 40029, errmsg: 'invalid code' });
    }
    if (u.pathname === '/cgi-bin/user/get') return j(u.searchParams.get('userid') === 'zhangsan' ? { errcode: 0, name: '张三', department: [2, 5] } : { errcode: 60011, errmsg: 'no privilege' });
    if (u.pathname === '/cgi-bin/department/list') return j({ errcode: 0, department: [{ id: 1, name: '星链科技' }, { id: 2, name: '销售部' }, { id: 5, name: '日本事业部' }] });
    // 模拟“扫码确认”：直接带 code 跳回 redirect_uri
    if (u.pathname === '/wwlogin/sso/login') {
      const ru = new URL(u.searchParams.get('redirect_uri'));
      ru.searchParams.set('code', u.searchParams.get('test_code') || 'code-zhang'); ru.searchParams.set('state', u.searchParams.get('state'));
      res.writeHead(302, { Location: ru.toString() }); return res.end();
    }
    res.statusCode = 404; res.end();
  });
  // ---- 模拟火山同传：校验服务器加上的凭证，回声 ----
  const volc = http.createServer();
  const vwss = new WebSocket.Server({ noServer: true });
  const seen = [];
  volc.on('upgrade', (req, socket, head) => {
    seen.push({ key: req.headers['x-api-key'], res: req.headers['x-api-resource-id'], auth: req.headers.authorization });
    if (req.headers['x-api-key'] !== 'VOLC-KEY') { const b = '{"error":"invalid X-Api-Key","code":45000001}'; socket.write(`HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${b.length}\r\n\r\n${b}`); return socket.destroy(); }
    vwss.handleUpgrade(req, socket, head, (ws) => { ws.on('message', (d, bin) => ws.send(d, { binary: bin })); });
  });
  // ---- 模拟方舟 ----
  const arkSeen = [];
  const ark = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
      arkSeen.push({ auth: req.headers.authorization, body: b ? JSON.parse(b) : null, url: req.url });
      if (req.url.endsWith('/models')) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'glm-5-4-261123' }] })); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"纪要"}}]}\n\n');
      res.write('data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":300,"total_tokens":1500}}\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  const [pw, pv, pa] = [await listen(wecom), await listen(volc), await listen(ark)];
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-srv-'));
  const cfg = {
    port: 0, publicUrl: '', dataDir, tokenDays: 30,
    wecom: { corpId: 'ww1', agentId: '1000002', secret: 'sec', apiBase: `http://127.0.0.1:${pw}`, loginUrl: `http://127.0.0.1:${pw}/wwlogin/sso/login` },
    volc: { apiKey: 'VOLC-KEY', appId: '', accessToken: '', astUrl: `ws://127.0.0.1:${pv}/`, resourceId: 'volc.service_type.10053' },
    ark: { apiKey: 'ARK-KEY', baseUrl: `http://127.0.0.1:${pa}/api/v3` },
    youdao: { appKey: 'yd-key', appSecret: 'yd-secret', url: '' },
    admin: { user: 'admin', password: 'pw-123' }, allowUsers: [],
  };
  const app = createServer(cfg);
  app.log = () => {};
  const port = await listen(app.server);
  cfg.publicUrl = `http://127.0.0.1:${port}`;
  const close = () => { for (const s of [wecom, volc, ark, app.server]) { s.closeAllConnections && s.closeAllConnections(); s.close(); } };
  return { base: cfg.publicUrl, cfg, app, seen, arkSeen, close };
}

async function scanLogin(base, code) {
  const st = await (await fetch(`${base}/auth/start`, { method: 'POST', body: JSON.stringify({ device: 'MacBook' }) })).json();
  assert.ok(st.loginId && st.loginUrl.startsWith(base));
  assert.deepStrictEqual(await (await fetch(`${base}/auth/poll?id=${st.loginId}`)).json(), { status: 'pending' });
  // 打开登录页 → 企业微信扫码页 → 回调（模拟扫码）
  const r1 = await get(st.loginUrl);
  assert.strictEqual(r1.status, 302);
  const wx = new URL(r1.headers.get('location'));
  assert.strictEqual(wx.searchParams.get('appid'), 'ww1');
  assert.strictEqual(wx.searchParams.get('agentid'), '1000002');
  assert.strictEqual(wx.searchParams.get('login_type'), 'CorpApp');
  if (code) wx.searchParams.set('test_code', code);
  const r2 = await get(wx.toString());
  const cb = await get(r2.headers.get('location'));
  const html = await cb.text();
  return { poll: await (await fetch(`${base}/auth/poll?id=${st.loginId}`)).json(), html, status: cb.status };
}

test('扫码登录 → 同传代理 → 纪要代理 → 用量统计 → 导出 Excel → 停用', async () => {
  const s = await setup();
  try {
    // 1. 扫码登录，取到姓名和部门名称
    const { poll, html } = await scanLogin(s.base);
    assert.match(html, /登录成功/);
    assert.strictEqual(poll.status, 'done');
    assert.deepStrictEqual(poll.user, { userId: 'zhangsan', name: '张三', department: '销售部、日本事业部' });
    const token = poll.token;
    assert.match(token, /^tsk_/);
    const me = await (await fetch(`${s.base}/api/me`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.strictEqual(me.user.name, '张三'); assert.deepStrictEqual(me.services, { ast: true, youdao: true, llm: true });
    // 凭证在服务器上只存哈希
    assert.ok(!fs.readFileSync(path.join(s.cfg.dataDir, 'sessions.json'), 'utf8').includes(token));

    // 2. 同传代理：服务器加上真实密钥；客户端发 64000 字节音频（约 2 秒）
    const ws = new WebSocket(`${s.base.replace('http', 'ws')}/proxy/ast`, { headers: { Authorization: `Bearer ${token}`, 'X-Api-Connect-Id': 'cid-1' } });
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    const echo = new Promise((r) => ws.on('message', (d) => r(d.length)));
    ws.send(Buffer.alloc(64000));
    assert.strictEqual(await echo, 64000);
    ws.close(); await new Promise((r) => ws.on('close', r)); await new Promise((r) => setTimeout(r, 100));
    assert.deepStrictEqual(s.seen[0], { key: 'VOLC-KEY', res: 'volc.service_type.10053', auth: undefined });

    // 没登录 / 凭证错误：401
    const bad = new WebSocket(`${s.base.replace('http', 'ws')}/proxy/ast`, { headers: { Authorization: 'Bearer nope' } });
    const st401 = await new Promise((r) => { bad.on('unexpected-response', (_q, res) => r(res.statusCode)); bad.on('error', () => {}); });
    assert.strictEqual(st401, 401);

    // 3. 纪要代理：服务器换成方舟密钥，并要求返回用量
    const r = await fetch(`${s.base}/proxy/llm/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'glm-5-4-261123', stream: true, messages: [{ role: 'user', content: 'hi' }] }) });
    const text = await r.text();
    assert.match(text, /纪要/);
    assert.strictEqual(s.arkSeen[0].auth, 'Bearer ARK-KEY');
    assert.deepStrictEqual(s.arkSeen[0].body.stream_options, { include_usage: true });
    const models = await (await fetch(`${s.base}/proxy/llm/models`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.strictEqual(models.data[0].id, 'glm-5-4-261123');

    // 企业微信可信域名校验文件
    fs.writeFileSync(path.join(s.cfg.dataDir, 'WW_verify_abc123.txt'), 'abc123');
    assert.strictEqual(await (await fetch(`${s.base}/WW_verify_abc123.txt`)).text(), 'abc123');
    assert.strictEqual((await fetch(`${s.base}/WW_verify_..%2Fusers.txt`)).status, 404);
    // 4. 管理页面：需要密码；汇总按人
    assert.strictEqual((await fetch(`${s.base}/admin/api/summary`)).status, 401);
    const A = { Authorization: 'Basic ' + Buffer.from('admin:pw-123').toString('base64') };
    const sum = await (await fetch(`${s.base}/admin/api/summary`, { headers: A })).json();
    const z = sum.users.find((u) => u.userId === 'zhangsan');
    assert.strictEqual(z.name, '张三'); assert.strictEqual(z.department, '销售部、日本事业部');
    assert.strictEqual(z.astSessions, 1); assert.strictEqual(z.audioSec, 2);
    assert.strictEqual(z.llmCalls, 1); assert.strictEqual(z.inTokens, 1200); assert.strictEqual(z.outTokens, 300);
    assert.strictEqual(sum.daily.length, 1);
    assert.match(await (await fetch(`${s.base}/admin`, { headers: A })).text(), /用量管理/);

    // 5. 导出 Excel：是有效的 xlsx（zip），包含姓名和部门
    const x = await fetch(`${s.base}/admin/usage.xlsx`, { headers: A });
    assert.match(x.headers.get('content-type'), /spreadsheetml/);
    const buf = Buffer.from(await x.arrayBuffer());
    assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
    const sheet = unzipEntry(buf, 'xl/worksheets/sheet1.xml');
    assert.match(sheet, /张三/); assert.match(sheet, /销售部、日本事业部/); assert.match(sheet, /<v>1200<\/v>/);

    // 6. 管理员改部门名，下次登录不会被覆盖
    await fetch(`${s.base}/admin/api/users/zhangsan`, { method: 'POST', headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ department: '东京分公司' }) });
    const again = await scanLogin(s.base);
    assert.strictEqual(again.poll.user.department, '东京分公司');

    // 7. 停用：所有登录立即失效，也不能再扫码登录
    await fetch(`${s.base}/admin/api/users/zhangsan`, { method: 'POST', headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ disabled: true }) });
    assert.strictEqual((await fetch(`${s.base}/api/me`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
    const blocked = await scanLogin(s.base);
    assert.strictEqual(blocked.poll.status, 'error'); assert.match(blocked.poll.message, /停用/);
  } finally { s.close(); }
});

test('非本企业成员扫码、密钥错误时给出清楚的提示', async () => {
  const s = await setup();
  try {
    const out = await scanLogin(s.base, 'code-outsider');
    assert.strictEqual(out.poll.status, 'error'); assert.match(out.poll.message, /本企业成员/);
    // 服务器上的火山密钥错误：401 和原始错误内容原样交给客户端
    const ok = await scanLogin(s.base);
    s.cfg.volc.apiKey = 'WRONG';
    const ws = new WebSocket(`${s.base.replace('http', 'ws')}/proxy/ast`, { headers: { Authorization: `Bearer ${ok.poll.token}` } });
    const resp = await new Promise((r) => { ws.on('unexpected-response', (_q, res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => r({ code: res.statusCode, b })); }); ws.on('error', () => {}); });
    assert.strictEqual(resp.code, 401); assert.match(resp.b, /45000001/);
    // 退出登录
    await fetch(`${s.base}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${ok.poll.token}` } });
    assert.strictEqual((await fetch(`${s.base}/api/me`, { headers: { Authorization: `Bearer ${ok.poll.token}` } })).status, 401);
  } finally { s.close(); }
});

function unzipEntry(buf, name) {
  let o = 0;
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const comp = buf.readUInt32LE(o + 18); const nl = buf.readUInt16LE(o + 26); const el = buf.readUInt16LE(o + 28);
    const n = buf.slice(o + 30, o + 30 + nl).toString(); const start = o + 30 + nl + el;
    if (n === name) return zlib.inflateRawSync(buf.slice(start, start + comp)).toString();
    o = start + comp;
  }
  return '';
}

test('有道代理：服务器加上签名，只放行语言等参数，按人记录用量；未配置时 503', async () => {
  const { start } = require('../../test/e2e/mock-youdao');
  const yd = await start(0);
  const s = await setup();
  try {
    s.cfg.youdao.url = `ws://127.0.0.1:${yd.port}/stream_speech_trans`;
    const { poll } = await scanLogin(s.base);
    const url = `${s.base.replace('http', 'ws')}/proxy/youdao?from=zh-CHS&to=ja&format=wav&channel=1&rate=16000&version=v1&appKey=hacker&sign=x`;
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${poll.token}` } });
    const msgs = [];
    ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    for (let i = 0; i < 12; i++) ws.send(Buffer.alloc(6400));
    await new Promise((r) => setTimeout(r, 300));
    ws.send(Buffer.from('{"end": "true"}'));
    await new Promise((r) => ws.on('close', r));
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(msgs[0].action, 'started', '签名由服务器生成并通过校验');
    assert.ok(msgs.some((m) => m.action === 'recognition' && m.result.partial === false && m.result.tranContent === '今回は新商品を3点お持ちしました。'));
    assert.strictEqual(yd.stats.conns[0].appKey, 'yd-key', '客户端传来的 appKey 被忽略');
    const A = { Authorization: 'Basic ' + Buffer.from('admin:pw-123').toString('base64') };
    const sum = await (await fetch(`${s.base}/admin/api/summary`, { headers: A })).json();
    assert.strictEqual(sum.users.find((u) => u.userId === 'zhangsan').audioSec, 2);
    // 未配置有道
    s.cfg.youdao.appKey = '';
    const bad = new WebSocket(url, { headers: { Authorization: `Bearer ${poll.token}` } });
    const code = await new Promise((r) => { bad.on('unexpected-response', (_q, res) => r(res.statusCode)); bad.on('error', () => {}); });
    assert.strictEqual(code, 503);
  } finally { s.close(); yd.server.closeAllConnections && yd.server.closeAllConnections(); yd.server.close(); }
});
