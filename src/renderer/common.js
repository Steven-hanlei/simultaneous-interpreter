'use strict';
/* 主窗口、悬浮字幕、投屏共用的字幕渲染逻辑，保证三处显示规则一致 */
(function () {
  const LANG = { zh: '中', ja: '日', en: '英', ko: '韩' };
  const LANG_FULL = { zh: '中文', ja: '日语', en: '英语', ko: '韩语' };

  function primarySide(e) {
    if (e.ambiguous && (e.srcLang === 'zh' || e.tgtLang === 'zh')) return e.srcLang === 'zh' ? 'src' : 'tgt';
    return 'tgt';
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  function clock(t) { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }

  function langAttr(l) { return { zh: 'zh-CN', ja: 'ja', en: 'en', ko: 'ko' }[l] || ''; }

  /** 创建/更新一条字幕的 DOM；返回元素 */
  function renderEntry(e, el, opts = {}) {
    if (!el) {
      el = document.createElement('div');
      el.className = 'entry';
      el.innerHTML = '<div class="meta"><span class="who"></span><span class="time"></span><span class="dir"></span><span class="flag"></span></div><div class="big"></div><div class="small"></div><div class="note"></div>';
      el.dataset.id = e.id;
    }
    el.classList.toggle('ch-self', e.channel === 'self');
    el.classList.toggle('ch-peer', e.channel !== 'self');
    el.dataset.status = e.status;
    const q = (c) => el.querySelector(c);
    q('.who').textContent = e.channel === 'self' ? '我方' : '对方';
    q('.time').textContent = clock(e.ts);
    q('.dir').textContent = e.srcLang && e.tgtLang ? `${LANG[e.srcLang]}→${LANG[e.tgtLang]}` : '';
    q('.dir').title = e.srcLang && e.tgtLang ? `${LANG_FULL[e.srcLang]}发言，译为${LANG_FULL[e.tgtLang]}` : '';
    let flag = '';
    if (e.status === 'listening') flag = '识别中…';
    else if (e.status === 'translating') flag = '翻译中…';
    else if (e.status === 'error') flag = '翻译失败';
    q('.flag').textContent = flag;

    const side = primarySide(e);
    const big = q('.big'); const small = q('.small');
    const tgtText = e.tgt ? e.tgt + (e.tgtPartial ? ' …' : '') : '';
    let bigText; let smallText; let bigLang; let smallLang; let bigPending = false;
    if (side === 'tgt' && !tgtText && (e.status === 'error' || e.status === 'final')) {
      bigText = e.src; bigLang = e.srcLang; smallText = ''; smallLang = e.tgtLang;
    } else if (side === 'tgt') {
      bigText = tgtText || (opts.compact ? e.src : '…');
      bigPending = !tgtText;
      bigLang = tgtText ? e.tgtLang : e.srcLang;
      smallText = tgtText || !opts.compact ? e.src : '';
      smallLang = e.srcLang;
    } else {
      bigText = e.src; bigLang = e.srcLang;
      smallText = tgtText; smallLang = e.tgtLang;
    }
    if (big.textContent !== bigText) big.textContent = bigText;
    if (small.textContent !== smallText) small.textContent = smallText;
    big.lang = langAttr(bigLang); small.lang = langAttr(smallLang);
    big.classList.toggle('pending', bigPending);
    small.hidden = !smallText;
    const note = e.status === 'error' ? e.error : (e.error || e.warn || '');
    const n = q('.note');
    if (n.textContent !== note) n.textContent = note;
    n.hidden = !note || !!opts.compact;
    n.classList.toggle('err', e.status === 'error');
    return el;
  }

  window.Subs = { primarySide, renderEntry, clock, LANG, LANG_FULL };
})();
