'use strict';
/* 开发用：MI_DEMO=1 时注入示例字幕并截图（MI_SHOT=目录），用于检查界面。正常使用不会加载。 */
const fs = require('fs');
const path = require('path');

const SAMPLES = [
  ['peer', 'ja', 'zh', '本日はお時間をいただき、ありがとうございます。', '感谢您今天抽出时间。'],
  ['self', 'zh', 'ja', '欢迎各位参加我们的春季订货会，今天主要介绍三款新品。', '皆様、春の受注会へようこそ。本日は主に3つの新商品をご紹介します。'],
  ['peer', 'ja', 'zh', '型番 SKU-2025A の卸価格はいくらになりますか？', '型号 SKU-2025A 的批发价是多少？'],
  ['self', 'zh', 'ja', '批发价是每件 128 元，起订量 500 件，4 月 15 日前下单可以享受九五折。', '卸価格は1点128元、最小発注数は500点で、4月15日までのご注文は5%割引となります。'],
  ['peer', 'ja', 'zh', '分かりました。納期はどのくらいですか？', '明白了。交货期大概多久？'],
];

function run({ store, mainWin, toggleFloat, toggleProjector }) {
  store.newMeeting();
  const shotDir = process.env.MI_SHOT;
  mainWin.webContents.once('did-finish-load', async () => {
    const t0 = Date.now() - 60000;
    SAMPLES.forEach(([ch, s, t, src, tgt], i) => {
      store.upsert(`demo:${i}`, { channel: ch, ts: t0 + i * 9000, pair: 'zh-ja', src, finalText: src, srcLang: s, tgtLang: t, tgt, status: 'final' });
    });
    store.upsert('demo:x', { channel: 'peer', ts: Date.now(), pair: 'zh-ja', src: '通常は二週間ほどですが、', srcLang: 'ja', tgtLang: 'zh', tgt: '通常大约两周，', tgtPartial: true, status: 'listening' });
    store.upsert('demo:e', { channel: 'self', ts: Date.now(), pair: 'zh-ja', src: '我们可以优先安排生产。', finalText: '我们可以优先安排生产。', srcLang: 'zh', tgtLang: 'ja', tgt: '', status: 'error', error: '网络连接失败：请检查电脑是否联网，或是否能访问 api.zoom.us。' });
    if (!shotDir) return;
    fs.mkdirSync(shotDir, { recursive: true });
    await wait(1500);
    await shot(mainWin, path.join(shotDir, 'main.png'));
    toggleFloat(true);
    toggleProjector(true);
    await wait(2000);
    const { BrowserWindow } = require('electron');
    for (const w of BrowserWindow.getAllWindows()) {
      if (w === mainWin) continue;
      await shot(w, path.join(shotDir, `${w.webContents.getURL().includes('mode=float') ? 'float' : 'projector'}.png`));
    }
    mainWin.webContents.executeJavaScript("document.querySelector('#btnSettings').click()");
    await wait(800);
    await shot(mainWin, path.join(shotDir, 'settings.png'));
    mainWin.webContents.executeJavaScript("document.querySelector('#dlgSettings').close(); document.querySelector('#btnTheme').click()");
    await wait(800);
    await shot(mainWin, path.join(shotDir, 'light.png'));
    if (process.env.MI_QUIT) require('electron').app.quit();
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(w, file) {
  const img = await w.webContents.capturePage();
  fs.writeFileSync(file, img.toPNG());
}
module.exports = { run };

/* MI_E2E=1：自动点击“开始翻译”，运行一段时间后截图并输出记录 */
function e2e({ store, mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    await wait(1500);
    await mainWin.webContents.executeJavaScript("document.querySelector('.channel[data-ch=\"peer\"] .ch-enabled').click()");
    await wait(300);
    await mainWin.webContents.executeJavaScript("document.querySelector('#btnStart').click()");
    await wait(+process.env.MI_E2E_MS || 9000);
    // 查看历史：滚到顶部后，新字幕不应改变阅读位置；关闭后回到底部
    const hist = await mainWin.webContents.executeJavaScript(`(async () => {
      const box = document.querySelector('#subs');
      document.querySelector('#tgHistory').click();
      box.scrollTop = 0;
      const first = box.querySelector('.entry');
      if (!first) return { skipped: 'no entries' };
      const before = { top: box.scrollTop, y: first.getBoundingClientRect().top, n: box.querySelectorAll('.entry').length };
      await new Promise((r) => setTimeout(r, 3500));
      const after = { top: box.scrollTop, y: first.getBoundingClientRect().top, n: box.querySelectorAll('.entry').length };
      document.querySelector('#tgHistory').click();
      await new Promise((r) => setTimeout(r, 100));
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 2;
      return { before, after, atBottom };
    })()`);
    console.log('E2E_HISTORY ' + JSON.stringify(hist));
    // 运行中切换语言模式
    await mainWin.webContents.executeJavaScript("(() => { const s = document.querySelector('.channel[data-ch=\"self\"] .ch-mode'); s.value = 'zh-en|auto'; s.dispatchEvent(new Event('change')); })()");
    await wait(5000);
    const dir = process.env.MI_SHOT;
    if (dir) { fs.mkdirSync(dir, { recursive: true }); await shot(mainWin, path.join(dir, 'e2e.png')); }
    console.log('E2E_ENTRIES ' + JSON.stringify(store.list().map((e) => ({ ch: e.channel, s: e.srcLang, t: e.tgtLang, src: e.src, tgt: e.tgt, st: e.status }))));
    await mainWin.webContents.executeJavaScript("document.querySelector('#btnStop').click()");
    await wait(1500);
    require('electron').app.quit();
  });
}
module.exports.e2e = e2e;

/* MI_LAYOUT=1：在多种窗口尺寸下截图，并检查缩放时阅读位置是否保持 */
function layout({ store, mainWin, toggleFloat }) {
  store.newMeeting();
  mainWin.webContents.once('did-finish-load', async () => {
    const t0 = Date.now() - 600000;
    for (let k = 0; k < 4; k++) SAMPLES.forEach(([ch, s, t, src, tgt], i) => {
      store.upsert(`L:${k}:${i}`, { channel: ch, ts: t0 + (k * 5 + i) * 9000, pair: 'zh-ja', src, finalText: src, srcLang: s, tgtLang: t, tgt, status: 'final' });
    });
    const dir = process.env.MI_SHOT; fs.mkdirSync(dir, { recursive: true });
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    await wait(1200);
    for (const [w, h] of [[1440, 860], [1100, 760], [860, 700], [640, 600]]) {
      mainWin.setContentSize(w, h); await wait(600);
      await shot(mainWin, path.join(dir, `main-${w}.png`));
    }
    mainWin.setContentSize(1440, 860); await wait(500);
    await js("document.querySelector('#btnCollapse').click()"); await wait(500);
    await shot(mainWin, path.join(dir, 'main-collapsed.png'));
    // 查看历史 + 缩放：阅读的那条应该保持在原位置附近
    const r = await js(`(async () => {
      const w8 = (ms) => new Promise((r) => setTimeout(r, ms));
      document.querySelector('#tgHistory').click();
      const box = document.querySelector('#subs');
      const target = box.querySelectorAll('.entry')[6];
      box.scrollTop = target.offsetTop - 40; await w8(300);
      const before = target.getBoundingClientRect().top;
      return { before, id: target.dataset.id };
    })()`);
    mainWin.setContentSize(900, 700); await wait(700);
    const after = await js(`document.querySelector('.entry[data-id="${r.id}"]').getBoundingClientRect().top`);
    console.log('LAYOUT_HISTORY ' + JSON.stringify({ before: r.before, after }));
    await js("document.querySelector('#tgHistory').click()");
    mainWin.setContentSize(1100, 760); await wait(500);
    const bottom = await js("(() => { const b = document.querySelector('#subs'); return b.scrollHeight - b.scrollTop - b.clientHeight; })()");
    console.log('LAYOUT_FOLLOW ' + bottom);
    toggleFloat(true); await wait(1200);
    const { BrowserWindow } = require('electron');
    const fw = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('mode=float'));
    for (const [w, h] of [[1100, 170], [520, 130], [700, 320]]) {
      fw.setContentSize(w, h); await wait(600);
      await shot(fw, path.join(dir, `float-${w}x${h}.png`));
    }
    require('electron').app.quit();
  });
}
module.exports.layout = layout;

/* MI_MINUTES=1：开始翻译 → 等待自动更新纪要 → 切换选项卡截图 → 停止 → 最终版 → 导出 Word */
function minutesE2E({ store, mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    const dir = process.env.MI_SHOT; fs.mkdirSync(dir, { recursive: true });
    await wait(1500);
    await js("document.querySelector('.channel[data-ch=\"peer\"] .ch-enabled').click()");
    await wait(300);
    await js("document.querySelector('#btnStart').click()");
    await wait(9000);
    await js("document.querySelector('#tabMinutes').click()");
    await wait(600);
    await shot(mainWin, path.join(dir, 'minutes-live.png'));
    const subsCountWhileOnMinutes = await js("document.querySelectorAll('#subs .entry').length");
    await wait(4000);
    const subsCountLater = await js("document.querySelectorAll('#subs .entry').length");
    console.log('MIN_BG_TRANSLATING ' + JSON.stringify({ subsCountWhileOnMinutes, subsCountLater }));
    await js("document.querySelector('#tabSubs').click()");
    await wait(500);
    await shot(mainWin, path.join(dir, 'subs-tab.png'));
    await js("document.querySelector('#btnStop').click()");
    await wait(3000);
    await shot(mainWin, path.join(dir, 'minutes-final.png'));
    const st = await js('window.api.minutesStatus()');
    console.log('MIN_FINAL ' + JSON.stringify({ final: st.result && st.result.final, sentences: st.sentences, error: st.error }));
    const Minutes = require('./minutes');
    const entries = Minutes.meetingEntries(store);
    fs.writeFileSync(path.join(dir, 'minutes.docx'), await Minutes.toDocx(st.result, entries, true));
    fs.writeFileSync(path.join(dir, 'minutes.txt'), Minutes.toTxt(st.result, entries, true));
    require('electron').app.quit();
  });
}
module.exports.minutesE2E = minutesE2E;

/* MI_I18N=1：英文界面下逐个打开主要界面，列出仍然显示中文的文字，并截图 */
function i18nCheck({ store, mainWin, toggleFloat, toggleProjector }) {
  store.newMeeting();
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    const dir = process.env.MI_SHOT; fs.mkdirSync(dir, { recursive: true });
    const t0 = Date.now() - 60000;
    SAMPLES.forEach(([ch, s, t, src, tgt], i) => store.upsert(`I:${i}`, { channel: ch, ts: t0 + i * 9000, pair: 'zh-ja', src, finalText: src, srcLang: s, tgtLang: t, tgt, status: 'final', warn: i === 3 ? '请核对数字：128' : '' }));
    await wait(1500);
    const leftover = `(() => {
      const out = new Set();
      const skip = '.entry .big, .entry .small, #minDoc, [data-noi18n], script, style, textarea';
      const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let n; while ((n = tw.nextNode())) { const el = n.parentElement; if (!el || el.closest(skip)) continue; if (/[\\u4e00-\\u9fff]/.test(n.data)) out.add(n.data.trim()); }
      for (const el of document.querySelectorAll('[title],[placeholder]')) for (const a of ['title','placeholder']) { const v = el.getAttribute(a); if (v && /[\\u4e00-\\u9fff]/.test(v) && !el.closest(skip)) out.add('@' + a + ': ' + v); }
      return [...out];
    })()`;
    const all = new Set();
    const collect = async (label) => { for (const x of await js(leftover)) all.add(`[${label}] ${x}`); };
    await shot(mainWin, path.join(dir, 'en-main.png')); await collect('main');
    await js("document.querySelector('#btnSettings').click()"); await wait(700);
    await shot(mainWin, path.join(dir, 'en-settings.png')); await collect('settings');
    await js("document.querySelector('#dlgSettings').close(); document.querySelector('#btnCheck').click(); document.querySelector('#btnRunCheck').click()");
    await wait(14000);
    await shot(mainWin, path.join(dir, 'en-check.png')); await collect('selfcheck');
    await js("document.querySelector('#dlgCheck').close(); document.querySelector('#tabMinutes').click()"); await wait(500);
    await collect('minutes');
    mainWin.setContentSize(900, 700); await wait(600);
    await js("document.querySelector('#btnMore').click()"); await wait(400);
    await shot(mainWin, path.join(dir, 'en-more.png')); await collect('more');
    mainWin.setContentSize(1440, 860); await wait(400);
    toggleFloat(true); await wait(1500);
    const { BrowserWindow } = require('electron');
    const fw = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('mode=float'));
    await shot(fw, path.join(dir, 'en-float.png'));
    // 模拟 macOS 双击放大：应被拦回原来的大小
    const before = fw.getBounds();
    fw.setBounds({ x: 0, y: 0, width: 1800, height: 1100 }); await wait(400);
    const after = fw.getBounds();
    console.log('FLOAT_GUARD ' + JSON.stringify({ before, after }));
    // 按 Esc 关闭
    fw.webContents.focus(); fw.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); await wait(600);
    console.log('FLOAT_ESC_CLOSED ' + fw.isDestroyed());
    console.log('I18N_LEFTOVER ' + JSON.stringify([...all]));
    const back = await js(`(async () => {
      const sel = document.querySelector('#uiLang'); sel.value = 'zh'; sel.dispatchEvent(new Event('change'));
      await new Promise((r) => setTimeout(r, 600));
      const q = (s) => (document.querySelector(s) || {}).textContent;
      return { start: q('#btnStart'), check: q('#btnCheck'), tab: q('#tabSubs'), who: q('.entry .who'), chip: q('.channel .c-device'), title: document.title, startTitle: document.querySelector('#btnStart').title };
    })()`);
    console.log('I18N_BACK ' + JSON.stringify(back));
    require('electron').app.quit();
  });
}
module.exports.i18nCheck = i18nCheck;

/* MI_TRAY=1：顶栏各宽度截图、托盘、关闭到托盘、更新提示、设置页截图 */
function trayCheck({ store, mainWin }) {
  store.newMeeting();
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    const dir = process.env.MI_SHOT; fs.mkdirSync(dir, { recursive: true });
    await wait(4500); // 等待自动检查更新
    const lang = process.env.MI_LANG || 'zh';
    for (const w of [1500, 1200, 900, 640]) {
      mainWin.setContentSize(w, 700); await wait(500);
      const img = await mainWin.webContents.capturePage({ x: 0, y: 0, width: w, height: 120 });
      fs.writeFileSync(path.join(dir, `bar-${lang}-${w}.png`), img.toPNG());
    }
    mainWin.setContentSize(1440, 860); await wait(400);
    const upd = await js("({ shown: !document.querySelector('#updateBar').hidden, text: document.querySelector('#updateText').textContent })");
    console.log('TRAY_UPDATE ' + JSON.stringify(upd));
    await shot(mainWin, path.join(dir, `update-${lang}.png`));
    await js("document.querySelector('#btnSettings').click()"); await wait(700);
    await shot(mainWin, path.join(dir, `settings-${lang}.png`));
    await js("document.querySelector('#dlgSettings').close()");
    // 下载更新（Linux 上只测试下载与校验，不替换）
    await js("document.querySelector('#btnUpdateNow').click()"); await wait(2500);
    const after = await js("window.api.updateState()");
    console.log('TRAY_DOWNLOAD ' + JSON.stringify({ status: after.status, progress: after.progress, file: after.file }));
    // 关闭窗口 → 最小化到托盘
    mainWin.close(); await wait(600);
    console.log('TRAY_CLOSE ' + JSON.stringify({ destroyed: mainWin.isDestroyed(), visible: !mainWin.isDestroyed() && mainWin.isVisible() }));
    require('electron').app.quit();
  });
}
module.exports.trayCheck = trayCheck;

/* MI_DUAL=1：我方 + 对方同时开启，检查两路识别、去重与纪要 */
function dualCheck({ store, mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    await wait(1500);
    await js("document.querySelector('#btnStart').click()");
    await wait(+process.env.MI_E2E_MS || 16000);
    await js("document.querySelector('#btnStop').click()");
    await wait(4000);
    const list = store.list().map((e) => ({ ch: e.channel, s: e.srcLang, t: e.tgtLang, st: e.status, src: e.src }));
    console.log('DUAL_ENTRIES ' + JSON.stringify(list));
    const ms = await js('window.api.minutesStatus()');
    console.log('DUAL_MINUTES ' + JSON.stringify({ final: ms.result && ms.result.final, count: ms.info && ms.info.count, error: ms.error }));
    require('electron').app.quit();
  });
}
module.exports.dualCheck = dualCheck;

/* MI_CLEARMIN=1：会议纪要选项卡的“清空纪要”按钮 */
function clearMinCheck({ mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    const shot = async (n) => { const img = await mainWin.webContents.capturePage(); require('fs').writeFileSync(require('path').join(process.env.MI_SHOT || '/tmp', n), img.toPNG()); };
    await wait(1500);
    const visSubs = await js("!document.querySelector('#btnClearMin').hidden");
    await js("document.querySelector('#btnStart').click()");
    await wait(14000);
    await js("document.querySelector('#tabMinutes').click()");
    await wait(800);
    const before = await js("({vis: !document.querySelector('#btnClearMin').hidden, text: document.querySelector('#minDoc').innerText.slice(0,60)})");
    await shot('clearmin-before.png');
    await js("window.confirm = () => true; document.querySelector('#btnClearMin').click()");
    await wait(1200);
    const after = await js("document.querySelector('#minDoc').innerText.slice(0,80)");
    await shot('clearmin-after.png');
    const subs = await js("document.querySelectorAll('#subs .entry').length");
    await wait(9000);
    const later = await js('window.api.minutesStatus()');
    await js("document.querySelector('#tabSubs').click()");
    await wait(300);
    const visBack = await js("!document.querySelector('#btnClearMin').hidden");
    console.log('CLEARMIN ' + JSON.stringify({ visSubs, before, after, subsKept: subs, laterSentences: later.sentences, laterHasResult: !!later.result, visBack }));
    await js("document.querySelector('#btnStop').click()");
    await wait(1500);
    require('electron').app.quit();
  });
}
module.exports.clearMinCheck = clearMinCheck;

/* MI_PERSIST=1 / 2：第一次修改字号、关闭“我方”等，第二次启动检查是否保留 */
function persistCheck({ mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    await wait(1500);
    const read = () => js(`({ font: document.querySelector('#fontSizeLabel').textContent,
      self: document.querySelector('section[data-ch=self] .ch-enabled') && document.querySelector('section[data-ch=self] .ch-enabled').checked,
      history: document.querySelector('#tgHistory').checked, save: document.querySelector('#tgSave').checked,
      side: document.body.classList.contains('side-collapsed') })`);
    if (process.env.MI_PERSIST === '1') {
      await js(`document.querySelector('#btnFontUp').click(); document.querySelector('#btnFontUp').click();`);
      await wait(300);
      await js(`(() => { const c = document.querySelector('section[data-ch=self] .ch-enabled'); c.checked = false; c.dispatchEvent(new Event('change')); const s = document.querySelector('#tgSave'); s.checked = true; s.dispatchEvent(new Event('change')); })()`);
      await wait(800);
      console.log('PERSIST_SET ' + JSON.stringify(await read()));
    } else {
      console.log('PERSIST_GOT ' + JSON.stringify(await read()));
    }
    require('electron').app.quit();
  });
}
module.exports.persistCheck = persistCheck;

/* MI_SETSHOT=1：设置 › 会议纪要 截图（含“获取可用模型”） */
function settingsMinutesShot({ mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    await wait(1500);
    await js("document.querySelector('#btnSettings').click()");
    await wait(600);
    if (process.env.MI_SCROLL) { await js(`document.querySelector(${JSON.stringify(process.env.MI_SCROLL)}).scrollIntoView({block:'center'})`); await wait(600); } else {
    await js("document.querySelector('#setMinModel').scrollIntoView({block:'center'}); document.querySelector('#btnListModels').click()");
    await wait(1500);
    await js("[...document.querySelectorAll('#modelList .chip')].find(b => /glm/.test(b.textContent)).click()");
    await wait(500);
    await js("document.querySelector('#btnTestMin').click()");
    await wait(2500); }
    const img = await mainWin.webContents.capturePage();
    require('fs').writeFileSync(require('path').join(process.env.MI_SHOT || '/tmp', `settings-min-${process.env.MI_LANG || ''}.png`), img.toPNG());
    console.log('SETSHOT ' + JSON.stringify(await js("({models: document.querySelector('#setMinModel').value, hint: document.querySelector('#minHint').textContent})")));
    require('electron').app.quit();
  });
}
module.exports.settingsMinutesShot = settingsMinutesShot;

/* MI_ENT=1：企业微信扫码登录 → 经公司服务器翻译、生成纪要 */
function entCheck({ mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    const js = (c) => mainWin.webContents.executeJavaScript(c);
    const shot = async (n, win) => { const img = await (win || mainWin).webContents.capturePage(); require('fs').writeFileSync(require('path').join(process.env.MI_SHOT || '/tmp', n), img.toPNG()); };
    await wait(1500);
    await js("document.querySelector('#btnSettings').click()");
    await wait(400);
    await js(`document.querySelector('#setEntUrl').value = ${JSON.stringify(process.env.MI_ENT_URL)}; document.querySelector('#btnEntUrl').click()`);
    await wait(400);
    await shot('ent-settings-before.png');
    await js("document.querySelector('#btnEntLogin').click()");
    await wait(1200);
    const { BrowserWindow } = require('electron');
    const lw = BrowserWindow.getAllWindows().find((w) => /扫码|企业微信/.test(w.getTitle()));
    if (lw) await shot('ent-login-window.png', lw);
    let st;
    for (let i = 0; i < 20; i++) { await wait(500); st = await js('window.api.entState()'); if (st.loggedIn || st.status === 'error') break; }
    await wait(800);
    await shot('ent-settings-after.png');
    console.log('ENT_LOGIN ' + JSON.stringify({ loggedIn: st.loggedIn, user: st.user, status: st.status, message: st.message, title: await js("document.querySelector('#entTitle').textContent") }));
    await js("document.querySelector('#dlgSettings').close()");
    await wait(300);
    await js("document.querySelector('#btnStart').click()");
    await wait(14000);
    await js("document.querySelector('#btnStop').click()");
    await wait(5000);
    const ms = await js('window.api.minutesStatus()');
    const subs = await js("document.querySelectorAll('#subs .entry').length");
    await shot('ent-main.png');
    console.log('ENT_RUN ' + JSON.stringify({ subs, minutesFinal: !!(ms.result && ms.result.final), model: ms.model, error: ms.error, footer: await js("document.querySelector('#stProvider').textContent") }));
    await js('window.api.entLogout()');
    await wait(800);
    console.log('ENT_LOGOUT ' + JSON.stringify(await js('window.api.entState()')));
    require('electron').app.quit();
  });
}
module.exports.entCheck = entCheck;

/* MI_FLOAT=1：打开悬浮字幕 → 检查按钮 → 主界面按钮 → 关闭按钮 */
function floatCheck({ mainWin }) {
  mainWin.webContents.once('did-finish-load', async () => {
    const { BrowserWindow } = require('electron');
    const js = (w, c) => w.webContents.executeJavaScript(c);
    await wait(1200);
    await js(mainWin, "document.querySelector('#btnFloat').click()");
    await wait(1500);
    const fw = BrowserWindow.getAllWindows().find((w) => w !== mainWin && /subtitle\.html/.test(w.webContents.getURL()));
    const btns = await js(fw, "[...document.querySelectorAll('.bar button')].map(b => ({ id: b.id, hidden: b.hidden, op: getComputedStyle(b).opacity, text: b.textContent }))");
    const img = await fw.webContents.capturePage();
    require('fs').writeFileSync(require('path').join(process.env.MI_SHOT || '/tmp', 'float.png'), img.toPNG());
    mainWin.hide();
    await js(fw, "document.querySelector('#main').click()");
    await wait(600);
    const mainBack = mainWin.isVisible();
    await js(fw, "document.querySelector('#close').click()");
    await wait(800);
    console.log('FLOAT ' + JSON.stringify({ btns, mainBack, floatClosed: fw.isDestroyed(), mainStill: !mainWin.isDestroyed() && mainWin.isVisible() }));
    require('electron').app.quit();
  });
}
module.exports.floatCheck = floatCheck;
