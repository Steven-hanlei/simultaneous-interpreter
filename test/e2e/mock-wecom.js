'use strict';
/** 模拟企业微信：网页扫码页（2 秒后自动“扫码确认”）+ gettoken / getuserinfo / user/get / department/list */
const http = require('http');
const PORT = Number(process.env.MOCK_WECOM_PORT || 8099);
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const j = (o) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  if (u.pathname === '/cgi-bin/gettoken') return j({ errcode: 0, access_token: 'AT', expires_in: 7200 });
  if (u.pathname === '/cgi-bin/auth/getuserinfo') return j(u.searchParams.get('code') === 'c1' ? { errcode: 0, userid: 'hanlei' } : { errcode: 40029, errmsg: 'invalid code' });
  if (u.pathname === '/cgi-bin/user/get') return j({ errcode: 0, name: '韩磊', department: [3] });
  if (u.pathname === '/cgi-bin/department/list') return j({ errcode: 0, department: [{ id: 1, name: '星链' }, { id: 3, name: '海外业务部' }] });
  if (u.pathname === '/wwlogin/sso/login') {
    const ru = new URL(u.searchParams.get('redirect_uri')); ru.searchParams.set('code', 'c1'); ru.searchParams.set('state', u.searchParams.get('state'));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(`<!doctype html><meta charset="utf-8"><title>企业微信登录</title><body style="font-family:sans-serif;text-align:center;padding-top:60px">
      <div style="width:200px;height:200px;margin:auto;background:repeating-linear-gradient(45deg,#222 0 8px,#fff 8px 16px)"></div>
      <p>请使用企业微信扫描二维码登录<br><small>模拟：2 秒后自动确认</small></p>
      <script>setTimeout(()=>{location.href=${JSON.stringify(ru.toString())}},2000)</script></body>`);
  }
  res.statusCode = 404; res.end();
}).listen(PORT, '127.0.0.1', () => console.log('mock wecom on', PORT));
