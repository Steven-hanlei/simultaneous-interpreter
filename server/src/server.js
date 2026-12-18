'use strict';
/**
 * 同声传译企业服务
 *   员工：企业微信扫码登录 → 程序自动使用公司的火山引擎同传与方舟纪要，本机不保存任何密钥
 *   管理员：/admin 查看每个人的姓名、部门、用量，导出 Excel，停用成员
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { load, problems } = require('./config');
const { Store } = require('./store');
const { WeCom } = require('./wecom');
const { astUpgrade, llmProxy, readBody, json, bearer } = require('./proxy');
const { buildXlsx } = require('./xlsx');

function createServer(cfg = load()) {
  const log = (...a) => console.log(new Date().toISOString(), ...a);
  const store = new Store(cfg.dataDir);
  const wecom = new WeCom(cfg.wecom, log);
  const wss = new WebSocket.Server({ noServer: true, perMessageDeflate: false });
  const logins = new Map(); // loginId → { status, exp, device, token, user, expiresAt, message }
  const LOGIN_TTL = 5 * 60e3;
  const prune = () => { for (const [k, v] of logins) if (v.exp < Date.now()) logins.delete(k); };
  const adminHtml = fs.readFileSync(path.join(__dirname, 'admin.html'), 'utf8');
  const fails = new Map(); // 管理员密码错误次数（按 IP）

  const page = (res, status, title, msg, ok) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font-family:system-ui,-apple-system,'Microsoft YaHei',sans-serif;display:grid;place-items:center;height:90vh;margin:0;background:#f6f7f9;color:#1f2329">
<div style="text-align:center;max-width:420px;padding:24px"><div style="font-size:44px">${ok ? '✅' : '⚠️'}</div><h2 style="margin:12px 0">${title}</h2><p style="color:#646a73;line-height:1.6">${msg}</p></div></body>`);
  };

  function adminAuth(req, res) {
    const ip = req.socket.remoteAddress;
    const f = fails.get(ip) || { n: 0, until: 0 };
    if (f.until > Date.now()) { json(res, 429, { error: '尝试次数过多，请稍后再试' }); return false; }
    const m = String(req.headers.authorization || '').match(/^Basic\s+(.+)$/i);
    if (m && cfg.admin.password) {
      const [u, ...p] = Buffer.from(m[1], 'base64').toString('utf8').split(':');
      const eq = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
      if (eq(u, cfg.admin.user) && eq(p.join(':'), cfg.admin.password)) { fails.delete(ip); return true; }
      f.n++; if (f.n >= 10) { f.until = Date.now() + 10 * 60e3; f.n = 0; } fails.set(ip, f);
    }
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="tongsheng-admin", charset="UTF-8"', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(cfg.admin.password ? '需要管理员账号' : '服务器未设置 ADMIN_PASSWORD，管理页面不可用');
    return false;
  }

  const monthStart = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 8) + '01';
  const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

  function summary(from, to) {
    const rows = store.usage(from, to);
    const per = new Map();
    for (const u of Object.values(store.users)) per.set(u.userId, { userId: u.userId, name: u.name || u.userId, department: u.department || '', disabled: !!u.disabled, lastLoginAt: u.lastLoginAt || 0, astSessions: 0, audioSec: 0, connSec: 0, llmCalls: 0, inTokens: 0, outTokens: 0 });
    for (const r of rows) {
      const p = per.get(r.userId) || { userId: r.userId, name: r.name, department: r.department, disabled: false, lastLoginAt: 0, astSessions: 0, audioSec: 0, connSec: 0, llmCalls: 0, inTokens: 0, outTokens: 0 };
      for (const k of ['astSessions', 'audioSec', 'connSec', 'llmCalls', 'inTokens', 'outTokens']) p[k] += r[k];
      per.set(r.userId, p);
    }
    const active = store.activeSessions();
    return { from, to, users: [...per.values()].map((p) => ({ ...p, devices: active[p.userId] || 0 })).sort((a, b) => b.audioSec - a.audioSec || b.inTokens + b.outTokens - a.inTokens - a.outTokens), daily: rows };
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    try {
      if (p === '/healthz') return json(res, 200, { ok: true, problems: problems(cfg) });
      // 企业微信“可信域名”校验文件：把下载的 WW_verify_xxx.txt 放进数据目录即可
      const vf = p.match(/^\/(WW_verify_[A-Za-z0-9]+\.txt)$/);
      if (vf) {
        const f = path.join(cfg.dataDir, vf[1]);
        if (!fs.existsSync(f)) return json(res, 404, { error: 'not found' });
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(fs.readFileSync(f));
      }

      // ---------- 扫码登录 ----------
      if (p === '/auth/start' && req.method === 'POST') {
        prune();
        if (logins.size > 2000) return json(res, 429, { error: { message: '登录请求过多，请稍后再试' } });
        let device = '';
        try { device = JSON.parse((await readBody(req, 4096)) || '{}').device || ''; } catch (_) { /* ignore */ }
        const id = crypto.randomBytes(18).toString('base64url');
        logins.set(id, { status: 'pending', exp: Date.now() + LOGIN_TTL, device });
        return json(res, 200, { loginId: id, loginUrl: `${cfg.publicUrl}/auth/login?id=${id}`, expiresIn: LOGIN_TTL / 1000 });
      }
      if (p === '/auth/login') {
        const id = u.searchParams.get('id') || '';
        const l = logins.get(id);
        if (!l || l.exp < Date.now()) return page(res, 400, '二维码已过期', '请回到同声传译，重新点击“企业微信扫码登录”。');
        res.writeHead(302, { Location: wecom.loginUrl(`${cfg.publicUrl}/auth/callback`, id) });
        return res.end();
      }
      if (p === '/auth/callback') {
        const id = u.searchParams.get('state') || ''; const code = u.searchParams.get('code') || '';
        const l = logins.get(id);
        if (!l || l.exp < Date.now()) return page(res, 400, '登录已过期', '请回到同声传译，重新扫码登录。');
        if (!code) { l.status = 'error'; l.message = '已取消登录'; return page(res, 400, '已取消登录', '可以关闭此页面。'); }
        try {
          const info = await wecom.userFromCode(code);
          if (cfg.allowUsers.length && !cfg.allowUsers.includes(info.userId)) throw Object.assign(new Error('不在允许名单'), { userMsg: '你的账号还没有开通同声传译，请联系管理员。' });
          const old = store.getUser(info.userId);
          if (old && old.disabled) throw Object.assign(new Error('已停用'), { userMsg: '你的账号已被管理员停用，请联系管理员。' });
          // 管理员手动改过的姓名、部门不被覆盖；取不到时沿用原值
          const patch = {};
          if (!(old && old.manualName) && info.name) patch.name = info.name;
          if (!(old && old.manualDept) && info.department) patch.department = info.department;
          if (!old && !patch.name) patch.name = info.userId;
          const user = store.upsertUser(info.userId, patch);
          const s = store.createSession(user.userId, cfg.tokenDays, l.device);
          Object.assign(l, { status: 'done', token: s.token, expiresAt: s.expiresAt, user: { userId: user.userId, name: user.name, department: user.department || '' } });
          log(`登录：${user.name}（${user.userId}）${l.device ? ' · ' + l.device : ''}`);
          return page(res, 200, '登录成功', `${user.name}，你好！可以关闭此页面，回到同声传译继续使用。`, true);
        } catch (e) {
          log(`登录失败：${e.message}`);
          l.status = 'error'; l.message = e.userMsg || '登录失败，请重试。';
          return page(res, 403, '登录失败', l.message);
        }
      }
      if (p === '/auth/poll') {
        const id = u.searchParams.get('id') || '';
        const l = logins.get(id);
        if (!l || l.exp < Date.now()) return json(res, 200, { status: 'expired' });
        if (l.status === 'done') { logins.delete(id); return json(res, 200, { status: 'done', token: l.token, expiresAt: l.expiresAt, user: l.user }); }
        if (l.status === 'error') { logins.delete(id); return json(res, 200, { status: 'error', message: l.message }); }
        return json(res, 200, { status: 'pending' });
      }
      if (p === '/api/me') {
        const a = store.checkToken(bearer(req));
        if (!a) return json(res, 401, { error: { code: 'Unauthorized', message: '企业登录已过期或已被停用，请重新扫码登录' } });
        return json(res, 200, { user: { userId: a.user.userId, name: a.user.name, department: a.user.department || '' }, expiresAt: a.session.expiresAt,
          services: { ast: !!(cfg.volc.apiKey || (cfg.volc.appId && cfg.volc.accessToken)), youdao: !!(cfg.youdao.appKey && cfg.youdao.appSecret), llm: !!cfg.ark.apiKey } });
      }
      if (p === '/auth/logout' && req.method === 'POST') { const t = bearer(req); if (t) store.revokeToken(t); return json(res, 200, { ok: true }); }

      // ---------- 会议纪要代理 ----------
      const lm = p.match(/^\/proxy\/llm\/(.+)$/);
      if (lm) return llmProxy({ req, res, cfg, store, log, sub: lm[1] });

      // ---------- 管理页面 ----------
      if (p === '/admin' || p.startsWith('/admin/')) {
        if (!adminAuth(req, res)) return;
        if (p === '/admin' || p === '/admin/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(adminHtml); }
        const from = dateOk(u.searchParams.get('from')) ? u.searchParams.get('from') : monthStart();
        const to = dateOk(u.searchParams.get('to')) ? u.searchParams.get('to') : today();
        if (p === '/admin/api/summary') return json(res, 200, summary(from, to));
        const um = p.match(/^\/admin\/api\/users\/(.+)$/);
        if (um && req.method === 'POST') {
          const id = decodeURIComponent(um[1]); const user = store.getUser(id);
          if (!user) return json(res, 404, { error: '没有这个成员' });
          const b = JSON.parse((await readBody(req, 8192)) || '{}');
          if (typeof b.name === 'string') { user.name = b.name.trim() || id; user.manualName = true; }
          if (typeof b.department === 'string') { user.department = b.department.trim(); user.manualDept = true; }
          if (typeof b.disabled === 'boolean') store.setDisabled(id, b.disabled);
          store.write(store.usersFile, store.users);
          log(`管理员修改成员 ${id}：${JSON.stringify(b)}`);
          return json(res, 200, { ok: true, user: store.getUser(id) });
        }
        if (p === '/admin/usage.xlsx') {
          const s = summary(from, to);
          const min = (sec) => Math.round(sec / 6) / 10;
          const buf = buildXlsx([
            { name: '按成员汇总', widths: [12, 18, 18, 10, 14, 14, 10, 14, 14, 8, 18],
              rows: [['姓名', '部门', '账号', '同传次数', '音频时长(分钟)', '连接时长(分钟)', '纪要次数', '纪要输入tokens', '纪要输出tokens', '状态', '最近登录'],
                ...s.users.map((x) => [x.name, x.department, x.userId, x.astSessions, min(x.audioSec), min(x.connSec), x.llmCalls, x.inTokens, x.outTokens, x.disabled ? '已停用' : '正常', x.lastLoginAt ? new Date(x.lastLoginAt + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : ''])] },
            { name: '按天明细', widths: [12, 12, 18, 18, 10, 14, 14, 10, 14, 14],
              rows: [['日期', '姓名', '部门', '账号', '同传次数', '音频时长(分钟)', '连接时长(分钟)', '纪要次数', '纪要输入tokens', '纪要输出tokens'],
                ...s.daily.map((x) => [x.date, x.name, x.department, x.userId, x.astSessions, min(x.audioSec), min(x.connSec), x.llmCalls, x.inTokens, x.outTokens])] },
          ]);
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`同声传译用量-${from}至${to}.xlsx`)}` });
          return res.end(buf);
        }
        return json(res, 404, { error: 'not found' });
      }
      if (p === '/') { res.writeHead(302, { Location: '/admin' }); return res.end(); }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      log('请求出错：', e.stack || e.message);
      if (!res.headersSent) json(res, 500, { error: { message: '服务器内部错误' } }); else res.end();
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/proxy/ast') return astUpgrade({ req, socket, head, cfg, store, log, wss });
    if (p === '/proxy/youdao') return astUpgrade({ req, socket, head, cfg, store, log, wss, service: 'youdao' });
    socket.destroy();
  });

  setInterval(() => { prune(); store.pruneSessions(); }, 10 * 60e3).unref();
  return { server, store, cfg, log };
}

if (require.main === module) {
  const { server, cfg, log } = createServer();
  const pr = problems(cfg);
  if (pr.length) log('配置提醒：\n  - ' + pr.join('\n  - '));
  server.listen(cfg.port, () => log(`同声传译企业服务已启动：端口 ${cfg.port}，对外地址 ${cfg.publicUrl || '(未设置 PUBLIC_URL)'}，管理页面 ${cfg.publicUrl}/admin`));
}

module.exports = { createServer };
