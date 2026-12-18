'use strict';
/**
 * 企业账号（企业微信扫码登录）
 *   登录：向公司服务器申请登录 → 打开扫码窗口（服务器跳转到企业微信扫码页）→ 轮询结果 → 保存登录凭证（加密）
 *   登录后：同传连 {服务器}/proxy/ast，纪要连 {服务器}/proxy/llm，火山引擎和方舟的密钥只在服务器上
 */
const os = require('os');

class Enterprise {
  /**
   * @param {object} o { settings, net, logger, BrowserWindow, defaultUrl, onChange }
   */
  constructor(o) {
    this.o = o;
    this.loginWin = null;
    this.polling = null;
    this.status = 'idle'; // idle | waiting | error
    this.message = '';
  }

  S() { return this.o.settings.get(); }
  url() { return String(this.S().enterprise.url || this.o.defaultUrl || '').trim().replace(/\/+$/, ''); }
  token() { return this.o.settings.getSecret('entToken'); }
  active() { return !!(this.url() && this.token()); }
  wsUrl() { return this.url().replace(/^http/i, 'ws') + '/proxy/ast'; }
  llmBase() { return this.url() + '/proxy/llm'; }

  state() {
    const e = this.S().enterprise;
    return { url: this.url(), configured: !!this.url(), loggedIn: this.active(), user: this.active() ? e.user : null, expiresAt: this.active() ? e.expiresAt : 0, status: this.status, message: this.message };
  }
  changed() { if (this.o.onChange) this.o.onChange(this.state()); }

  async request(pathname, opts = {}) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), opts.timeout || 12000);
    try {
      const res = await this.o.net.fetch(this.url() + pathname, { ...opts, signal: ac.signal });
      const j = await res.json().catch(() => ({}));
      return { status: res.status, ok: res.ok, j };
    } finally { clearTimeout(t); }
  }

  setUrl(url) {
    const v = String(url || '').trim().replace(/\/+$/, '');
    if (v && !/^https?:\/\/[^\s/]+/i.test(v)) return { ok: false, text: '服务器地址格式不对，应类似 https://fy.example.com' };
    if (v !== this.url() && this.token()) this.clear('服务器地址已更改，请重新登录');
    this.o.settings.update({ enterprise: { url: v } });
    this.changed();
    return { ok: true };
  }

  /** 开始扫码登录；返回时登录窗口已打开，结果通过 onChange 通知 */
  async login(parent) {
    if (!this.url()) return { ok: false, text: '请先填写公司服务器地址' };
    this.cancel();
    let r;
    try { r = await this.request('/auth/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: `${os.hostname()}（${process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows' : process.platform}）` }) }); } catch (e) {
      return this.fail(`连不上公司服务器：${e.name === 'AbortError' ? '连接超时' : e.message}。请检查服务器地址和网络。`);
    }
    if (!r.ok || !r.j.loginId) return this.fail(`公司服务器返回错误（HTTP ${r.status}）`);
    const { loginId, loginUrl } = r.j;
    const { BrowserWindow } = this.o;
    const win = new BrowserWindow({
      width: 520, height: 640, parent: parent || undefined, modal: false, show: false, title: '企业微信扫码登录', autoHideMenuBar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.loginWin = win;
    win.once('ready-to-show', () => win.show());
    win.on('closed', () => {
      if (this.loginWin === win) this.loginWin = null;
      // 用户关掉窗口：停止等待（已登录成功的不受影响）
      setTimeout(() => { if (this.status === 'waiting' && !this.loginWin) { this.stopPolling(); this.status = 'idle'; this.message = ''; this.changed(); } }, 2500);
    });
    win.loadURL(loginUrl).catch((e) => this.o.logger.warn('enterprise', `打开扫码页失败：${e.message}`));
    this.status = 'waiting'; this.message = '请用手机企业微信扫码'; this.changed();
    const deadline = Date.now() + 5 * 60e3;
    const tick = async () => {
      if (this.status !== 'waiting') return;
      if (Date.now() > deadline) { this.fail('二维码已过期，请重新登录'); this.closeWin(); return; }
      let p;
      try { p = await this.request(`/auth/poll?id=${encodeURIComponent(loginId)}`, { timeout: 8000 }); } catch (_) { p = null; }
      if (this.status !== 'waiting') return;
      const j = p && p.j;
      if (j && j.status === 'done') {
        this.o.settings.setSecrets({ entToken: j.token });
        this.o.settings.update({ enterprise: { user: j.user, expiresAt: j.expiresAt }, provider: this.S().provider === 'zoom' ? 'volc' : this.S().provider });
        this.status = 'idle'; this.message = '';
        this.o.logger.info('enterprise', `企业账号已登录：${j.user.name}（${j.user.userId}）`);
        this.changed();
        setTimeout(() => this.closeWin(), 1500); // 让用户看到“登录成功”
        return;
      }
      if (j && (j.status === 'error' || j.status === 'expired')) { this.fail(j.message || '二维码已过期，请重新登录'); setTimeout(() => this.closeWin(), 2500); return; }
      this.polling = setTimeout(tick, 1500);
    };
    this.polling = setTimeout(tick, 1500);
    return { ok: true };
  }

  fail(text) { this.stopPolling(); this.status = 'error'; this.message = text; this.o.logger.warn('enterprise', text); this.changed(); return { ok: false, text }; }
  stopPolling() { if (this.polling) clearTimeout(this.polling); this.polling = null; }
  closeWin() { if (this.loginWin && !this.loginWin.isDestroyed()) this.loginWin.close(); this.loginWin = null; }
  cancel() { this.stopPolling(); this.closeWin(); this.status = 'idle'; this.message = ''; }

  clear(message) {
    this.o.settings.setSecrets({ entToken: '' });
    this.o.settings.update({ enterprise: { user: null, expiresAt: 0 } });
    this.status = message ? 'error' : 'idle'; this.message = message || '';
    this.changed();
  }

  async logout() {
    const t = this.token();
    if (t && this.url()) { try { await this.request('/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${t}` }, timeout: 5000 }); } catch (_) { /* 离线也能退出 */ } }
    this.cancel();
    this.clear('');
    this.o.logger.info('enterprise', '已退出企业账号');
    return { ok: true };
  }

  /** 启动时和定期校验：登录是否仍有效，同步姓名、部门 */
  async refresh() {
    if (!this.active()) return this.state();
    try {
      const r = await this.request('/api/me', { headers: { Authorization: `Bearer ${this.token()}` } });
      if (r.status === 401) { this.onUnauthorized(); return this.state(); }
      if (r.ok && r.j.user) { this.o.settings.update({ enterprise: { user: r.j.user, expiresAt: r.j.expiresAt } }); this.changed(); }
    } catch (_) { /* 网络问题：保留登录状态，稍后再试 */ }
    return this.state();
  }

  onUnauthorized() {
    if (!this.token()) return;
    this.o.logger.warn('enterprise', '企业登录已过期或已被停用');
    this.clear('登录已过期或已被管理员停用，请重新扫码登录');
  }
}

module.exports = { Enterprise };
