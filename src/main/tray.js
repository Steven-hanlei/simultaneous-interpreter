'use strict';
/**
 * 托盘图标（Windows 右下角 / macOS 菜单栏）：
 *  - 单击（Windows）打开翻译面板；右键显示菜单
 *  - 菜单：显示面板、开始/停止翻译、悬浮字幕、检查更新、开机自动启动、会议提醒、退出
 *  - 气泡/通知：会议提醒、更新提示、首次最小化到托盘的说明
 */
const { Tray, Menu, Notification, nativeImage } = require('electron');
const path = require('path');

class AppTray {
  constructor(o) {
    // o: { tr, getSettings, getRunState, actions: { show, start, stop, toggleFloat, checkUpdate, setAutoStart, setMeetingDetect, quit }, logger }
    this.o = o;
    this.tray = null;
    this.balloonAction = null;
  }

  create() {
    if (this.tray) return;
    const dir = path.join(__dirname, '..', '..', 'assets');
    let img;
    if (process.platform === 'darwin') {
      img = nativeImage.createFromPath(path.join(dir, 'trayTemplate.png'));
      img.setTemplateImage(true);
    } else {
      img = nativeImage.createFromPath(path.join(dir, process.platform === 'win32' ? 'tray.png' : 'tray@2x.png'));
      if (process.platform !== 'win32') img = img.resize({ width: 22, height: 22 });
    }
    try {
      this.tray = new Tray(img);
    } catch (e) {
      this.o.logger.warn('tray', '无法创建托盘图标', e.message);
      return;
    }
    this.tray.on('click', () => { if (process.platform === 'win32') this.o.actions.show(); });
    this.tray.on('double-click', () => this.o.actions.show());
    this.tray.on('balloon-click', () => { const a = this.balloonAction; this.balloonAction = null; if (a) a(); });
    this.refresh();
  }

  refresh() {
    if (!this.tray) return;
    const t = this.o.tr; const s = this.o.getSettings(); const rs = this.o.getRunState();
    this.tray.setToolTip(`${t('会议同传')}${rs === 'running' ? ` · ${t('翻译中')}` : ''}`);
    const menu = Menu.buildFromTemplate([
      { label: t('打开翻译面板'), click: () => this.o.actions.show() },
      { type: 'separator' },
      rs === 'running'
        ? { label: t('停止翻译'), click: () => this.o.actions.stop() }
        : { label: rs === 'paused' ? t('继续翻译') : t('开始翻译'), click: () => this.o.actions.start() },
      { label: t('悬浮字幕'), type: 'checkbox', checked: !!this.o.isFloatOpen(), click: () => this.o.actions.toggleFloat() },
      { type: 'separator' },
      { label: t('开机自动启动'), type: 'checkbox', checked: !!s.autoStart, click: (mi) => this.o.actions.setAutoStart(mi.checked) },
      { label: t('检测到会议时提醒'), type: 'checkbox', checked: s.meetingDetect !== false, click: (mi) => this.o.actions.setMeetingDetect(mi.checked) },
      { label: t('检查更新'), click: () => this.o.actions.checkUpdate() },
      { type: 'separator' },
      { label: t('退出'), click: () => this.o.actions.quit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  /** 通知：Windows 用托盘气泡（单文件版没有开始菜单快捷方式，系统通知可能不显示）；macOS 用系统通知 */
  notify(title, body, onClick) {
    try {
      if (process.platform === 'win32' && this.tray) {
        this.balloonAction = onClick || null;
        this.tray.displayBalloon({ title, content: body, iconType: 'info', respectQuietTime: false });
        return;
      }
      if (Notification.isSupported()) {
        const n = new Notification({ title, body, silent: false });
        if (onClick) n.on('click', onClick);
        n.show();
        return;
      }
    } catch (e) {
      this.o.logger.warn('tray', '通知显示失败', e.message);
    }
  }

  destroy() { if (this.tray) { this.tray.destroy(); this.tray = null; } }
}

module.exports = { AppTray };
