'use strict';
/* 悬浮字幕 / 投屏窗口 */
(function () {
  const mode = new URLSearchParams(location.search).get('mode') || 'float';
  document.body.className = mode;
  const api = window.api;
  const entries = new Map(); let order = [];
  let settings = null;
  const list = document.getElementById('list');

  function cfg() { return mode === 'float' ? settings.float : settings.projector; }
  function maxLines() { return mode === 'float' ? 2 : Math.max(1, settings.projector.lines || 4); }
  function applyFont() {
    document.documentElement.style.setProperty('--fs', `${cfg().fontSize}px`);
    if (mode === 'float') document.documentElement.style.setProperty('--op', settings.float.opacity ?? 0.85);
  }
  let raf = false;
  function render() {
    if (raf) return; raf = true;
    requestAnimationFrame(() => {
      raf = false;
      const show = order.slice(-maxLines());
      const keep = new Set(show);
      for (const el of [...list.querySelectorAll('.entry')]) if (!keep.has(el.dataset.id)) el.remove();
      for (const id of show) {
        const e = entries.get(id); if (!e) continue;
        let el = list.querySelector(`.entry[data-id="${id}"]`);
        const isNew = !el;
        el = window.Subs.renderEntry(e, el, { compact: true });
        if (isNew) list.appendChild(el);
      }
      // 保持顺序
      for (const id of show) { const el = list.querySelector(`.entry[data-id="${id}"]`); if (el) list.appendChild(el); }
      // 窗口放不下时去掉较早的字幕，保证最新一条完整显示
      let rows = [...list.querySelectorAll('.entry')];
      const top = list.getBoundingClientRect().top;
      while (rows.length > 1 && rows[0].getBoundingClientRect().top < top) { rows[0].remove(); rows = rows.slice(1); }
      document.getElementById('idle').hidden = show.length > 0;
    });
  }
  function upsert(e) { if (!entries.has(e.id)) order.push(e.id); entries.set(e.id, e); }
  function remove(id) { entries.delete(id); order = order.filter((x) => x !== id); }
  function trim() { if (order.length > 50) { for (const id of order.slice(0, order.length - 50)) entries.delete(id); order = order.slice(-50); } }

  // 窗口大小变化：按新尺寸重新排版，放不下时只保留最新一条
  new ResizeObserver(() => render()).observe(list);

  // 自定义缩放手柄：按住边缘拖动，由主进程跟随鼠标调整窗口
  for (const g of document.querySelectorAll('.grip')) {
    g.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      api.resizeStart(g.dataset.edge);
      const end = () => { api.resizeEnd(); g.removeEventListener('pointerup', end); g.removeEventListener('lostpointercapture', end); };
      g.addEventListener('pointerup', end);
      g.addEventListener('lostpointercapture', end);
    });
  }

  async function boot() {
    settings = (await api.getSettings()).settings;
    window.I18nDom.start(settings.uiLang || 'zh');
    applyFont();
    for (const e of await api.snapshot()) upsert(e);
    trim(); render();
    api.on.batch(({ upserts, removes }) => { for (const id of removes) remove(id); for (const e of upserts) upsert(e); trim(); render(); });
    api.on.reset(() => { entries.clear(); order = []; list.querySelectorAll('.entry').forEach((x) => x.remove()); render(); });
    api.on.settings((s) => {
      if (s.uiLang && s.uiLang !== settings.uiLang) window.I18nDom.apply(s.uiLang);
      settings = s; applyFont(); render();
    });
  }
  const step = (d) => {
    const lo = mode === 'float' ? 16 : 24; const hi = mode === 'float' ? 64 : 96;
    const v = Math.max(lo, Math.min(hi, cfg().fontSize + d));
    api.updateSettings(mode === 'float' ? { float: { fontSize: v } } : { projector: { fontSize: v } });
  };
  document.getElementById('up').onclick = () => step(2);
  document.getElementById('down').onclick = () => step(-2);
  document.getElementById('close').onclick = () => api.closeSelf();
  if (mode === 'float') { const m = document.getElementById('main'); m.hidden = false; m.onclick = () => api.showMain(); }
  // Esc / Ctrl+W / ⌘W 关闭悬浮字幕；悬浮字幕里双击不做任何事（避免 macOS 把窗口放大铺满）
  if (mode === 'float') {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w')) { e.preventDefault(); api.closeSelf(); }
    });
    document.addEventListener('dblclick', (e) => e.preventDefault());
  }
  if (mode === 'projector') {
    document.getElementById('fs').hidden = false;
    document.getElementById('fs').onclick = () => api.fullscreenSelf();
    document.addEventListener('dblclick', () => api.fullscreenSelf());
    document.addEventListener('keydown', (e) => { if (e.key === 'F11') api.fullscreenSelf(); else if (e.key === 'Escape') api.fullscreenSelf(false); });
  }
  boot().catch((e) => { document.getElementById('idle').textContent = '字幕窗口初始化失败：' + e.message; });
})();
