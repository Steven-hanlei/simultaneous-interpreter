'use strict';
/**
 * 企业微信网页扫码登录（企业自建应用）
 *   1. 浏览器打开 login.work.weixin.qq.com/wwlogin/sso/login?login_type=CorpApp&appid=企业ID&agentid=应用ID&redirect_uri=…&state=…
 *   2. 用手机企业微信扫码确认后，跳回 redirect_uri?code=…&state=…
 *   3. 服务器用 code 换成员账号（auth/getuserinfo），再取姓名、部门（user/get，取不到时用账号代替）
 */
class WeCom {
  constructor(cfg, log) {
    this.cfg = cfg; this.log = log || (() => {});
    this.token = null; this.tokenExp = 0;
  }

  loginUrl(redirectUri, state) {
    const u = new URL(this.cfg.loginUrl);
    u.searchParams.set('login_type', 'CorpApp');
    u.searchParams.set('appid', this.cfg.corpId);
    u.searchParams.set('agentid', String(this.cfg.agentId));
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('state', state);
    u.searchParams.set('lang', 'zh');
    return u.toString();
  }

  async api(pathname, params) {
    const u = new URL(this.cfg.apiBase + pathname);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const res = await fetch(u, { signal: AbortSignal.timeout(10000) });
    const j = await res.json().catch(() => ({}));
    return j;
  }

  async accessToken(force) {
    if (!force && this.token && Date.now() < this.tokenExp) return this.token;
    const j = await this.api('/cgi-bin/gettoken', { corpid: this.cfg.corpId, corpsecret: this.cfg.secret });
    if (j.errcode) throw new Error(`企业微信 gettoken 失败：${j.errcode} ${j.errmsg || ''}`);
    this.token = j.access_token; this.tokenExp = Date.now() + Math.max(60, (j.expires_in || 7200) - 300) * 1000;
    return this.token;
  }

  /** code → { userId, name, department }；不是本企业成员时抛错 */
  async userFromCode(code) {
    let tok = await this.accessToken();
    let j = await this.api('/cgi-bin/auth/getuserinfo', { access_token: tok, code });
    if (j.errcode === 40014 || j.errcode === 42001) { tok = await this.accessToken(true); j = await this.api('/cgi-bin/auth/getuserinfo', { access_token: tok, code }); }
    if (j.errcode) throw Object.assign(new Error(`企业微信登录校验失败：${j.errcode} ${j.errmsg || ''}`), { userMsg: '登录校验失败，请重新扫码。' });
    const userId = j.userid || j.UserId;
    if (!userId) throw Object.assign(new Error('非本企业成员扫码'), { userMsg: '只有本企业成员可以登录。' });
    let name = ''; let department = ''; let deptIds = [];
    try {
      const u = await this.api('/cgi-bin/user/get', { access_token: tok, userid: userId });
      if (!u.errcode) { name = u.name && u.name !== userId ? u.name : ''; deptIds = Array.isArray(u.department) ? u.department : []; }
      else this.log(`取成员信息失败（${u.errcode} ${u.errmsg || ''}）：请确认该成员在应用的“可见范围”内；可在管理页面手动填写姓名和部门`);
    } catch (_) { /* 只是姓名部门，取不到不影响登录 */ }
    if (deptIds.length) {
      const names = await this.departmentNames().catch(() => ({}));
      department = deptIds.map((id) => names[id] || `部门${id}`).join('、');
    }
    return { userId, name, department, deptIds };
  }

  /** 部门 id → 名称（缓存 1 小时）；应用可见范围内的部门才能取到 */
  async departmentNames() {
    if (this.depts && Date.now() - this.deptsAt < 3600e3) return this.depts;
    const j = await this.api('/cgi-bin/department/list', { access_token: await this.accessToken() });
    if (j.errcode) { this.log(`取部门列表失败（${j.errcode} ${j.errmsg || ''}）`); return this.depts || {}; }
    const map = {};
    for (const d of j.department || []) if (d.name) map[d.id] = d.name;
    this.depts = map; this.deptsAt = Date.now();
    return map;
  }
}

module.exports = { WeCom };
