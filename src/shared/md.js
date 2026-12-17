/* 极简 Markdown 解析：纪要只用到标题、段落、列表、表格、加粗。主进程（导出 Word/TXT）与界面共用。 */
(function (root) {
  'use strict';

  /** 行内：**加粗**，其余为普通文字 */
  function inline(text) {
    const runs = [];
    const re = /\*\*([^*]+)\*\*|__([^_]+)__/g;
    let last = 0; let m;
    const s = String(text || '');
    while ((m = re.exec(s))) {
      if (m.index > last) runs.push({ text: s.slice(last, m.index), bold: false });
      runs.push({ text: m[1] || m[2], bold: true });
      last = m.index + m[0].length;
    }
    if (last < s.length) runs.push({ text: s.slice(last), bold: false });
    return runs.map((r) => ({ ...r, text: r.text.replace(/`([^`]+)`/g, '$1') }));
  }

  const isTableRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

  function parse(md) {
    const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) { blocks.push({ type: 'h', level: h[1].length, runs: inline(h[2].trim()) }); i++; continue; }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { i++; continue; }
      if (isTableRow(line)) {
        const rows = [];
        while (i < lines.length && isTableRow(lines[i])) {
          if (!isSep(lines[i])) rows.push(cells(lines[i]).map(inline));
          i++;
        }
        if (rows.length) blocks.push({ type: 'table', header: rows[0], rows: rows.slice(1) });
        continue;
      }
      const li = line.match(/^(\s*)([-*•]|\d+[.)、])\s+(.*)$/);
      if (li) {
        const ordered = /\d/.test(li[2]);
        const items = [];
        while (i < lines.length) {
          const m = lines[i].match(/^(\s*)([-*•]|\d+[.)、])\s+(.*)$/);
          if (!m) {
            // 列表项的续行
            if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) { items[items.length - 1].runs.push({ text: ' ' + lines[i].trim(), bold: false }); i++; continue; }
            break;
          }
          items.push({ level: Math.min(3, Math.floor(m[1].replace(/\t/g, '  ').length / 2)), runs: inline(m[3]) });
          i++;
        }
        blocks.push({ type: ordered ? 'ol' : 'ul', items });
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        blocks.push({ type: 'quote', runs: inline(q.join(' ')) });
        continue;
      }
      const p = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6})\s/.test(lines[i]) && !isTableRow(lines[i]) && !/^(\s*)([-*•]|\d+[.)、])\s+/.test(lines[i])) { p.push(lines[i].trim()); i++; }
      blocks.push({ type: 'p', runs: inline(p.join('\n')) });
    }
    return blocks;
  }

  const plain = (runs) => runs.map((r) => r.text).join('');

  /** 转为纯文本（TXT 导出） */
  function toText(md) {
    const out = [];
    for (const b of parse(md)) {
      if (b.type === 'h') {
        const t = plain(b.runs);
        if (b.level === 1) out.push(t, '='.repeat(Math.min(40, t.length * 2)), '');
        else if (b.level === 2) out.push('', `【${t}】`);
        else out.push('', `■ ${t}`);
      } else if (b.type === 'p') out.push(plain(b.runs), '');
      else if (b.type === 'quote') out.push(`  ${plain(b.runs)}`, '');
      else if (b.type === 'ul' || b.type === 'ol') {
        let n = 0;
        for (const it of b.items) out.push(`${'  '.repeat(it.level)}${b.type === 'ol' && it.level === 0 ? `${++n}. ` : '・'}${plain(it.runs)}`);
        out.push('');
      } else if (b.type === 'table') {
        const head = b.header.map(plain);
        b.rows.forEach((r, idx) => {
          const parts = r.map((c, k) => `${head[k] || ''}：${plain(c)}`).filter((x) => !/：$/.test(x));
          out.push(`${idx + 1}. ${parts.join('；')}`);
        });
        out.push('');
      }
    }
    return out.join('\r\n').replace(/(\r\n){3,}/g, '\r\n\r\n').trim() + '\r\n';
  }

  const api = { parse, inline, toText, plain };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MD = api;
})(typeof window !== 'undefined' ? window : this);
