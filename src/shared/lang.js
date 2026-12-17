'use strict';
/**
 * 语言判定、文本清理、术语表与去重工具。
 * 纯函数，主进程与单元测试共用。
 *
 * 部分思路参考开源项目「会译 HuiYi」(Apache-2.0)：识别结果杂音清理、按内容去回声、
 * 词库“常被听成”纠错、流式译文按已结束分句增量翻译。详见 NOTICE。
 */

const PAIRS = {
  'zh-ja': ['zh', 'ja'],
  'zh-en': ['zh', 'en'],
  'zh-ko': ['zh', 'ko'],
};

const PAIR_LABELS = {
  'zh-ja': '中日自动',
  'zh-en': '中英自动',
  'zh-ko': '中韩自动',
};

const LANG_NAMES = { zh: '中文', ja: '日语', en: '英语', ko: '韩语' };

const LOCALES = { zh: 'zh-CN', ja: 'ja-JP', en: 'en-US', ko: 'ko-KR' };

const RE_KANA = /[぀-ゟ゠-ヿㇰ-ㇿｦ-ﾟ]/g;
const RE_HANGUL = /[가-힯ᄀ-ᇿ㄰-㆏]/g;
const RE_HAN = /[㐀-䶿一-鿿豈-﫿]/g;
const RE_LATIN_WORD = /[A-Za-z][A-Za-z0-9'’\-\.]*/g;

function count(re, s) {
  const m = s.match(re);
  return m ? m.length : 0;
}

/**
 * 品牌、缩写、型号等“可保留”词：全大写缩写、含数字、驼峰（iPhone、PowerPoint）。
 * 这些词不参与整句语言判断，避免“这款 iPhone 15 Pro”被判成英语。
 */
function isProtectedToken(w) {
  if (/\d/.test(w)) return true;
  if (/^[A-Z]{2,}[a-z]?s?$/.test(w)) return true; // CEO / SKU / PCs
  if (/[a-z][A-Z]/.test(w)) return true; // iPhone, PowerPoint, eBay
  return false;
}

function analyze(text) {
  const s = String(text || '');
  const kana = count(RE_KANA, s);
  const hangul = count(RE_HANGUL, s);
  const han = count(RE_HAN, s);
  const words = s.match(RE_LATIN_WORD) || [];
  let latin = 0;
  let protectedWords = 0;
  for (const w of words) {
    if (isProtectedToken(w)) protectedWords++;
    else latin++;
  }
  return { kana, hangul, han, latin, protectedWords, cjk: kana + hangul + han };
}

function normLang(l) {
  if (!l) return null;
  const s = String(l).toLowerCase();
  if (s.startsWith('zh') || s === 'yue' || s.startsWith('cmn')) return 'zh';
  if (s.startsWith('ja')) return 'ja';
  if (s.startsWith('ko')) return 'ko';
  if (s.startsWith('en')) return 'en';
  return s.slice(0, 2);
}

/**
 * 在给定语言对内判定发言语言。
 * 返回 { src, tgt, ambiguous }，src/tgt 一定属于该语言对——不会产生语言对之外的译文。
 * @param {string} text 识别文本
 * @param {string|null} serviceLang 识别服务返回的语言（可能为空或不在语言对内）
 * @param {string} pair 'zh-ja' | 'zh-en' | 'zh-ko'
 */
function decideLanguage(text, serviceLang, pair) {
  const [a, b] = PAIRS[pair] || PAIRS['zh-ja'];
  const other = (x) => (x === a ? b : a);
  const svc = normLang(serviceLang);
  const svcIn = svc === a || svc === b ? svc : null;
  const h = analyze(text);
  let src;
  let ambiguous = false;

  if (b === 'ja') {
    const ratio = h.kana + h.han > 0 ? h.kana / (h.kana + h.han) : 0;
    if (h.kana > 0 && ratio >= 0.15) src = 'ja';
    else if (h.kana === 0 && h.han > 0) {
      // 不含假名的短句（如“会議開始”）可能是日语，此时信任识别服务，但标记为难以区分
      if (svcIn === 'ja' && h.han <= 6) { src = 'ja'; ambiguous = true; }
      else src = 'zh';
    } else if (h.kana > 0) { src = svcIn || 'zh'; ambiguous = true; }
    else { src = svcIn || 'zh'; ambiguous = !svcIn; }
  } else if (b === 'ko') {
    const ratio = h.hangul + h.han > 0 ? h.hangul / (h.hangul + h.han) : 0;
    if (h.hangul > 0 && ratio >= 0.3) src = 'ko';
    else if (h.hangul === 0 && h.han > 0) src = 'zh';
    else if (h.hangul > 0) { src = svcIn || 'zh'; ambiguous = true; }
    else { src = svcIn || 'zh'; ambiguous = !svcIn; }
  } else {
    // zh-en：汉字按字计，英文按词计（1 词约等于 1.5 个汉字的信息量）
    const zhWeight = h.han + h.kana + h.hangul;
    const enWeight = h.latin * 1.5;
    if (zhWeight === 0 && h.latin > 0) src = 'en';
    else if (zhWeight > 0 && h.latin === 0) src = 'zh';
    else if (zhWeight > 0 && h.latin > 0) {
      src = zhWeight >= enWeight ? 'zh' : 'en';
      if (Math.abs(zhWeight - enWeight) < 3) { src = svcIn || src; ambiguous = true; }
    } else { src = svcIn || 'zh'; ambiguous = !svcIn; }
  }
  return { src, tgt: other(src), ambiguous };
}

/** 显示规则：默认译文大字；语言对含中文且无法明确区分时，中文大字。 */
function primarySide(entry) {
  if (entry.ambiguous && (entry.srcLang === 'zh' || entry.tgtLang === 'zh')) {
    return entry.srcLang === 'zh' ? 'src' : 'tgt';
  }
  return 'tgt';
}

// ---------- 文本清理 ----------
const NOISE_TAGS = /(?:\s*[\[\(（【]\s*(?:laughter|laughing|laughs|music|applause|cough|coughing|sigh|silence|blank_audio|inaudible|noise|笑|笑声|音乐|掌声|咳嗽|杂音|噪音|静音)\s*[\]\)）】]\s*)|♪[^♪]*♪|🎵/gi;

function cleanText(text) {
  let s = String(text || '').replace(NOISE_TAGS, ' ');
  s = s.replace(/\s*[.。]{3,}|\s*…+/g, '…');
  s = s.replace(/…(?:[\s,，]*…)+/g, '…');
  s = s.replace(/([,，])(?:\s*[,，])+/g, '$1');
  s = s.replace(/\s+([,，.。…?？!！;；:：])/g, '$1');
  s = s.replace(/\s{2,}/g, ' ');
  s = s.replace(/^[\s.,;:!?…、，。；：！？\-–—]+/, '');
  return s.trim();
}

/** 是否含有可显示的文字（避免空白记录）。 */
function hasWords(text) {
  return /[\p{L}\p{N}]/u.test(String(text || ''));
}

// ---------- 术语表 ----------
/**
 * 每行一条：正确写法 | 常被听成1,常被听成2 | 固定译法
 * 例：  雪花秀 | 雪花袖,血花秀 | 雪花秀
 *       SKU-2025A | | SKU-2025A
 * 也接受 Tab 分隔。# 开头为注释。
 */
function parseGlossary(textOrLines) {
  const lines = Array.isArray(textOrLines) ? textOrLines : String(textOrLines || '').split(/\r?\n/);
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s*[|\t｜]\s*/);
    const term = (parts[0] || '').trim();
    if (!term) continue;
    const heard = (parts[1] || '').split(/[,，、]/).map((x) => x.trim()).filter((x) => x && x !== term);
    const translation = (parts[2] || '').trim();
    out.push({ term, heard, translation });
  }
  return out;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 识别后纠错：把“常被听成”的写法替换为正确写法。返回 { text, fixes } */
function applyCorrections(text, glossary) {
  let s = String(text || '');
  const fixes = [];
  for (const g of glossary || []) {
    for (const h of g.heard) {
      if (!h) continue;
      const re = new RegExp(escapeRe(h), /^[\x00-\x7f]+$/.test(h) ? 'gi' : 'g');
      if (re.test(s)) {
        s = s.replace(re, g.term);
        fixes.push({ from: h, to: g.term });
      }
    }
  }
  return { text: s, fixes };
}

/**
 * 翻译前保护术语：把带固定译法的术语换成占位符，翻译后再还原为固定译法。
 * 占位符使用不易被翻译的形式 ⟦1⟧。
 */
function protectTerms(text, glossary) {
  let s = String(text || '');
  const slots = [];
  const items = (glossary || []).filter((g) => g.translation).sort((x, y) => y.term.length - x.term.length);
  for (const g of items) {
    const re = new RegExp(escapeRe(g.term), /^[\x00-\x7f]+$/.test(g.term) ? 'gi' : 'g');
    if (!re.test(s)) continue;
    const id = slots.length + 1;
    slots.push({ id, translation: g.translation, term: g.term });
    s = s.replace(re, `⟦${id}⟧`);
  }
  return { text: s, slots };
}

function restoreTerms(translated, slots) {
  let s = String(translated || '');
  for (const slot of slots || []) {
    const re = new RegExp(`[⟦\\[【［]\\s*${slot.id}\\s*[⟧\\]】］]`, 'g');
    // 占位符被翻译服务吞掉时不强行插入，避免把术语放错位置
    s = s.replace(re, slot.translation);
  }
  return s;
}

/** 识别热词（发送给识别服务的 vocabulary），最多 100 条。 */
function hotwordPhrases(hotwords, glossary) {
  const set = new Set();
  for (const h of hotwords || []) { const t = String(h).trim(); if (t) set.add(t); }
  for (const g of glossary || []) set.add(g.term);
  return [...set].filter((x) => x.length <= 60).slice(0, 100);
}

// ---------- 数字核对 ----------
const FULLWIDTH_DIGITS = /[０-９]/g;
function toHalfWidth(s) {
  return String(s || '').replace(FULLWIDTH_DIGITS, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}
/** 提取原文中 ≥2 位的数字/货号（如 2025、SKU-88A、12.5），检查译文是否都包含。 */
function missingNumbers(src, tgt) {
  const norm = (x) => toHalfWidth(x).replace(/[,，\s]/g, '');
  const s = norm(src);
  const t = norm(tgt);
  const nums = s.match(/\d+(?:\.\d+)?/g) || [];
  const missing = [];
  for (const n of nums) {
    if (n.replace('.', '').length < 2) continue;
    if (!t.includes(n)) missing.push(n);
  }
  return [...new Set(missing)];
}

// ---------- 去重 ----------
function normalizeForCompare(text) {
  return toHalfWidth(String(text || '')).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** 两句话内容是否基本相同（用于回声/重连造成的重复判断） */
function similarText(a, b) {
  const x = normalizeForCompare(a);
  const y = normalizeForCompare(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const short = x.length <= y.length ? x : y;
  const long = x.length <= y.length ? y : x;
  if (short.length < 6) return false;
  if (long.includes(short) && short.length / long.length >= 0.8) return true;
  // 字符二元组 Dice 系数
  const grams = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const gx = grams(x); const gy = grams(y);
  let inter = 0;
  for (const [g, c] of gx) inter += Math.min(c, gy.get(g) || 0);
  const dice = (2 * inter) / (x.length - 1 + y.length - 1);
  return dice >= 0.85 && short.length / long.length >= 0.75;
}

/**
 * 回声判定（思路参考 Cicada EchoMatch，Apache-2.0）：
 * 我方麦克风的一句话，与前后 3 秒内对方（系统声音）的发言在“字/词二元组”上重合 ≥60%，即视为扬声器回声。
 * @param {{text:string,start:number,end:number}} mine  毫秒时间戳
 * @param {Array<{text:string,start:number,end:number}>} theirs
 */
function textUnits(text) {
  const out = [];
  let word = '';
  for (const c of toHalfWidth(String(text || '')).toLowerCase()) {
    if (/[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/.test(c)) {
      if (word) { out.push(word); word = ''; }
      out.push(c);
    } else if (/[\p{L}\p{N}]/u.test(c)) word += c;
    else if (word) { out.push(word); word = ''; }
  }
  if (word) out.push(word);
  return out;
}
function unitPairs(u) {
  if (u.length < 2) return u.slice();
  const p = [];
  for (let i = 1; i < u.length; i++) p.push(u[i - 1] + ' ' + u[i]);
  return p;
}
function isEcho(mine, theirs, windowMs = 3000, contained = 0.6) {
  const near = (theirs || []).filter((t) => t.end >= mine.start - windowMs && t.start <= mine.end + windowMs);
  if (!near.length) return false;
  const r = textUnits(mine.text);
  if (!r.length) return false;
  const o = near.map((t) => textUnits(t.text));
  if (r.length <= 2) return o.some((x) => x.join(' ') === r.join(' '));
  const minePairs = new Set(unitPairs(r));
  const theirPairs = new Set(o.flatMap(unitPairs));
  let inter = 0;
  for (const p of minePairs) if (theirPairs.has(p)) inter++;
  return inter / minePairs.size >= contained;
}

// ---------- 流式分句 ----------
const PIECE_END = /[。！？；，、.!?;,]/;
/**
 * 流式中间结果里“已经说完”的部分：到最后一个标点（其后还有文字）为止，且至少 6 个字母/字。
 * 返回已结束部分的长度，0 表示整句都还在说。
 */
function endedUpTo(text) {
  const s = String(text || '');
  let lastWord = -1;
  for (let i = s.length - 1; i >= 0; i--) if (/[\p{L}\p{N}]/u.test(s[i])) { lastWord = i; break; }
  for (let i = lastWord - 1; i >= 0; i--) {
    if (PIECE_END.test(s[i])) {
      const letters = (s.slice(0, i).match(/[\p{L}\p{N}]/gu) || []).length;
      return letters >= 6 ? i + 1 : 0;
    }
  }
  return 0;
}

module.exports = {
  PAIRS, PAIR_LABELS, LANG_NAMES, LOCALES,
  analyze, normLang, decideLanguage, primarySide, isProtectedToken,
  cleanText, hasWords,
  parseGlossary, applyCorrections, protectTerms, restoreTerms, hotwordPhrases,
  missingNumbers, normalizeForCompare, similarText, endedUpTo, isEcho, textUnits,
};
