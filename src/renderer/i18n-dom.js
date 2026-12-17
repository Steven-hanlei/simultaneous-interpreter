'use strict';
/* 界面自动翻译：监听 DOM 变化，把界面文字（含后台传来的状态、错误、自检结果）翻译成当前语言。
 * 字幕内容与会议纪要正文属于会议内容，不翻译（.big / .small / #minDoc / [data-noi18n]）。 */
(function () {
  const I = window.I18N;
  const ATTRS = ['title', 'placeholder', 'aria-label'];
  const SKIP = '.entry .big, .entry .small, #minDoc, [data-noi18n], script, style, textarea';
  const textRec = new WeakMap(); // 文本节点 → { orig, out }
  const attrRec = new WeakMap(); // 元素 → { [attr]: { orig, out } }

  function skipped(node) {
    const el = node.nodeType === 1 ? node : node.parentElement;
    return !el || !!el.closest(SKIP);
  }

  function doText(node) {
    if (skipped(node)) return;
    const rec = textRec.get(node);
    const orig = rec && node.data === rec.out ? rec.orig : node.data;
    const out = I.tr(orig);
    textRec.set(node, { orig, out });
    if (node.data !== out) node.data = out;
  }

  function doAttrs(el) {
    if (skipped(el)) return;
    let recs = attrRec.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const cur = el.getAttribute(a);
      if (!recs) { recs = {}; attrRec.set(el, recs); }
      const r = recs[a];
      const orig = r && cur === r.out ? r.orig : cur;
      const out = I.tr(orig);
      recs[a] = { orig, out };
      if (cur !== out) el.setAttribute(a, out);
    }
  }

  function walk(root) {
    if (root.nodeType === 3) { doText(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) { if (root.closest && root.closest(SKIP)) return; doAttrs(root); }
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n;
    while ((n = tw.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
  }

  let titleRec = null;
  function doTitle() {
    const cur = document.title;
    const orig = titleRec && cur === titleRec.out ? titleRec.orig : cur;
    const out = I.tr(orig);
    titleRec = { orig, out };
    if (cur !== out) document.title = out;
  }

  let busy = false;
  const mo = new MutationObserver((list) => {
    if (busy) return;
    busy = true;
    try {
      for (const m of list) {
        if (m.type === 'characterData') doText(m.target);
        else if (m.type === 'attributes') doAttrs(m.target);
        else for (const n of m.addedNodes) walk(n);
      }
      doTitle();
    } finally { busy = false; }
  });

  function apply(lang) {
    I.setLang(lang);
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
    document.body.classList.toggle('lang-en', lang === 'en');
    busy = true;
    try { walk(document.body); doTitle(); } finally { busy = false; }
  }

  function start(lang) {
    apply(lang);
    mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  // 原生弹窗（confirm / alert）也翻译
  const nativeConfirm = window.confirm.bind(window);
  window.confirm = (msg) => nativeConfirm(I.tr(msg));

  window.I18nDom = { start, apply };
})();
