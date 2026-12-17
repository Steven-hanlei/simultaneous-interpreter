'use strict';
/**
 * 自动更新：从 GitHub Releases 检查新版本，下载后替换并重启。
 *  - Windows 单文件版：新 exe 下载到原 exe 所在文件夹，启动新版本后退出；旧 exe 在新版本下次启动时清理
 *  - Windows 安装版：下载安装程序并运行
 *  - macOS：下载对应芯片的 zip，解压后替换“会议同传.app”并重新打开（应用不在可写位置时，下载到“下载”文件夹并打开 Finder）
 * 仓库需为公开仓库（无需令牌即可读取 Release）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

/** 版本比较：a > b 返回 1，相等 0，小于 -1 */
function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** 从 Release 的附件中挑选当前平台的安装包。文件名可能被 GitHub 改写，只依赖版本号与平台关键字 */
function pickAsset(assets, { platform, arch, portable, version }) {
  const list = (assets || []).filter((a) => a && a.name && a.browser_download_url);
  const v = String(version).replace(/^v/i, '');
  const hasV = (a) => a.name.includes(v);
  if (platform === 'win32') {
    const exes = list.filter((a) => /\.exe$/i.test(a.name) && hasV(a));
    // 旧版发布时 GitHub 删掉了中文：“同声传译-1.3.0-安装版.exe” 变成 “-1.3.0-.exe”
    const isInst = (a) => /安装|setup|installer/i.test(a.name) || /安装|setup|installer/i.test(a.label || '') || /-\.exe$/i.test(a.name);
    const installer = exes.find(isInst);
    const single = exes.find((a) => !isInst(a) && !/blockmap/i.test(a.name));
    return portable ? (single || installer || null) : (installer || single || null);
  }
  if (platform === 'darwin') {
    const want = arch === 'arm64' ? /mac[-_.]?arm64/i : /mac[-_.]?(x64|intel)/i;
    return list.find((a) => want.test(a.name) && /\.zip$/i.test(a.name) && hasV(a))
      || list.find((a) => want.test(a.name) && /\.dmg$/i.test(a.name) && hasV(a)) || null;
  }
  return null;
}

class Updater {
  /**
   * @param {object} o { getRepo, currentVersion, net, logger, onState, getSettings, updateSettings, quit }
   */
  constructor(o) {
    this.o = o;
    this.state = { status: 'idle', current: o.currentVersion };
    this.release = null;
  }

  set(patch) { this.state = { ...this.state, ...patch }; this.o.onState({ ...this.state }); }

  apiUrl() {
    const repo = String(this.o.getRepo() || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/, '').replace(/\/+$/, '');
    if (process.env.MI_UPDATE_API) return { repo: repo || 'test/test', url: process.env.MI_UPDATE_API }; // 本地联调
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
    return { repo, url: process.env.MI_UPDATE_API || `https://api.github.com/repos/${repo}/releases/latest` };
  }

  /** 检查更新；manual=true 时“已是最新”也会提示 */
  async check(manual = false) {
    const api = this.apiUrl();
    if (!api) { this.set({ status: 'unconfigured', manual, error: '' }); return this.state; }
    if (this.state.status === 'downloading') return this.state;
    this.set({ status: 'checking', manual, error: '' });
    try {
      const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 15000);
      const res = await this.o.net.fetch(api.url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'meeting-interpreter-updater' }, signal: ac.signal });
      clearTimeout(timer);
      if (res.status === 404) throw Object.assign(new Error('更新仓库不存在、不是公开仓库，或还没有发布版本'), { friendly: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rel = await res.json();
      const latest = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
      if (!latest) throw new Error('Release 缺少版本号');
      const skipped = (this.o.getSettings().update || {}).skipVersion;
      const newer = cmpVersion(latest, this.o.currentVersion) > 0;
      const platform = process.env.MI_UPDATE_PLATFORM || process.platform; // MI_UPDATE_PLATFORM 仅用于本地联调
      const asset = newer ? pickAsset(rel.assets, { platform, arch: process.arch, portable: !!process.env.PORTABLE_EXECUTABLE_FILE || platform === 'win32', version: latest }) : null;
      this.release = rel; this.asset = asset;
      this.o.updateSettings({ update: { lastCheck: Date.now() } });
      if (!newer) { this.set({ status: 'latest', latest, manual }); return this.state; }
      if (!manual && skipped === latest) { this.set({ status: 'skipped', latest }); return this.state; }
      this.set({
        status: asset ? 'available' : 'available-no-asset', latest, manual,
        notes: String(rel.body || '').slice(0, 2000), url: rel.html_url, assetName: asset && asset.name, size: asset && asset.size,
      });
    } catch (e) {
      const msg = e.friendly ? e.message : `检查更新失败：${e.name === 'AbortError' ? '连接超时' : e.message}`;
      this.o.logger.warn('update', msg, e.message);
      this.set({ status: 'error', error: msg, manual });
    }
    return this.state;
  }

  skip() {
    if (this.state.latest) this.o.updateSettings({ update: { skipVersion: this.state.latest } });
    this.set({ status: 'skipped' });
  }

  async download() {
    const asset = this.asset;
    if (!asset) return;
    const latest = this.state.latest;
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
    let dir = os.tmpdir();
    if (process.platform === 'win32' && portableDir && writable(portableDir)) dir = portableDir;
    // 本地文件名优先使用发布时设置的中文显示名（如“同声传译-1.4.0.exe”）
    const label = String(asset.label || '');
    const safeLabel = /^[^\\/:*?"<>|]+\.(exe|zip|dmg)$/i.test(label) && label.includes(String(this.state.latest || '').replace(/^v/i, '')) ? label : '';
    const name = safeLabel || (process.platform === 'win32' && portableDir ? asset.name.replace(/^[^\d]*(?=\d)/, '同声传译-') : asset.name);
    const dest = path.join(dir, name);
    const tmp = `${dest}.download`;
    this.set({ status: 'downloading', progress: 0, error: '' });
    try {
      const res = await this.o.net.fetch(asset.browser_download_url, { headers: { 'User-Agent': 'meeting-interpreter-updater' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || asset.size || 0;
      const out = fs.createWriteStream(tmp);
      const reader = res.body.getReader();
      let got = 0; let lastEmit = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        if (total && Date.now() - lastEmit > 300) { lastEmit = Date.now(); this.set({ progress: Math.min(99, Math.round((got / total) * 100)) }); }
      }
      await new Promise((r, j) => out.end((err) => (err ? j(err) : r())));
      if (asset.size && got !== asset.size) throw new Error(`下载不完整（${got}/${asset.size} 字节）`);
      fs.renameSync(tmp, dest);
      this.o.logger.info('update', `已下载 v${latest}：${dest}`);
      this.set({ status: 'ready', progress: 100, file: dest });
      return this.apply(dest);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
      this.o.logger.warn('update', '下载更新失败', e.message);
      this.set({ status: 'error', error: `下载更新失败：${e.message}` });
    }
  }

  /** 安装：各平台分别处理 */
  apply(file) {
    if (process.env.MI_UPDATE_PLATFORM) { this.o.logger.info('update', `联调模式：已下载 ${path.basename(file)}，不安装`); return; }
    if (process.platform === 'win32') {
      if (process.env.PORTABLE_EXECUTABLE_FILE && !/安装|setup|installer/i.test(path.basename(file))) {
        this.o.updateSettings({ update: { cleanupFile: process.env.PORTABLE_EXECUTABLE_FILE } });
      }
      spawn(file, [], { detached: true, stdio: 'ignore', cwd: path.dirname(file) }).unref();
      this.set({ status: 'restarting' });
      setTimeout(() => this.o.quit(), 800);
      return;
    }
    if (process.platform === 'darwin') return this.applyMac(file);
  }

  applyMac(zip) {
    const appPath = path.resolve(path.dirname(process.execPath), '..', '..');
    const canReplace = /\.app$/.test(appPath) && !appPath.includes('/AppTranslocation/') && writable(path.dirname(appPath)) && /\.zip$/i.test(zip);
    if (!canReplace) return this.fallbackMac(zip, '当前位置无法自动替换');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-update-'));
    const r = spawnSync('/usr/bin/ditto', ['-x', '-k', zip, work]);
    const newApp = fs.readdirSync(work).map((n) => path.join(work, n)).find((p) => p.endsWith('.app'));
    if (r.status !== 0 || !newApp) return this.fallbackMac(zip, '解压失败');
    const script = path.join(work, 'update.sh');
    fs.writeFileSync(script, [
      '#!/bin/sh',
      `PID=${process.pid}`,
      `OLD=${shq(appPath)}`,
      `NEW=${shq(newApp)}`,
      'while kill -0 "$PID" 2>/dev/null; do sleep 0.3; done',
      'rm -rf "$OLD.old"',
      'mv "$OLD" "$OLD.old" && mv "$NEW" "$OLD" && rm -rf "$OLD.old" || { [ -d "$OLD.old" ] && [ ! -d "$OLD" ] && mv "$OLD.old" "$OLD"; }',
      'xattr -dr com.apple.quarantine "$OLD" 2>/dev/null',
      'open "$OLD"',
    ].join('\n'), { mode: 0o755 });
    spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref();
    this.set({ status: 'restarting' });
    setTimeout(() => this.o.quit(), 500);
  }

  fallbackMac(file, reason) {
    const { shell, app } = require('electron');
    const dest = path.join(app.getPath('downloads'), path.basename(file));
    try { if (dest !== file) fs.copyFileSync(file, dest); } catch (_) { /* ignore */ }
    shell.showItemInFolder(dest);
    this.set({ status: 'manual', file: dest, error: reason });
  }

  /** 新版本启动后清理旧的单文件 exe */
  cleanup() {
    const f = (this.o.getSettings().update || {}).cleanupFile;
    if (!f) return;
    if (f === process.env.PORTABLE_EXECUTABLE_FILE) return;
    try { if (fs.existsSync(f)) fs.unlinkSync(f); this.o.logger.info('update', `已删除旧版本：${path.basename(f)}`); this.o.updateSettings({ update: { cleanupFile: '' } }); } catch (e) {
      this.o.logger.warn('update', '旧版本暂时无法删除，下次再试', e.message);
    }
  }
}

function writable(dir) { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch (_) { return false; } }
function shq(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }

module.exports = { Updater, cmpVersion, pickAsset };
