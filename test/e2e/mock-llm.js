'use strict';
// 本地模拟 OpenAI 兼容的 chat/completions（流式），用于纪要联调
const http = require('http');
let n = 0; let lastUser = '';
http.createServer((req, res) => {
  if (req.url === '/last') { res.end(lastUser); return; }
  if (req.method === 'GET' && /\/models$/.test(req.url)) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ object: 'list', data: [{ id: 'doubao-seed-2-1-lite-260915' }, { id: 'glm-5-4-mock' }, { id: 'kimi-k3-1-pro-mock' }, { id: 'mock-model' }] })); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.headers.authorization !== 'Bearer llm-test') { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":{"message":"invalid api key"}}'); return; }
    const j = JSON.parse(body);
    n++;
    if (/^quota-/.test(j.model)) { res.writeHead(429, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { code: 'QuotaExceeded', message: `Your account has exhausted its free trial quota for the [${j.model}] model.` } })); return; }
    const user = j.messages[j.messages.length - 1].content;
    lastUser = user;
    const lines = (user.match(/^\[\d\d:\d\d:\d\d\].*$/gm) || []);
    const final = /会议已结束/.test(user);
    const md = `## 会议概要\n本次为春季订货会洽谈（第 ${n} 次更新${final ? '，最终版' : ''}），双方围绕新品价格与交期进行了沟通，共 ${lines.length} 条发言。\n\n## 主要议题与讨论\n### 议题一：新品批发价\n- 我方：介绍三款新品，批发价每件 **128 元**，起订量 500 件\n- 对方：询问型号 SKU-2025A 的价格与交期\n- 结论：4 月 15 日前下单享九五折\n\n## 达成的决定\n- 以每件 128 元作为报价基础\n\n## 待办事项\n| 事项 | 负责方 | 截止时间 |\n|---|---|---|\n| 发送正式报价单 | 我方 | 未提及 |\n| 确认订货数量 | 对方 | 4 月 15 日 |\n\n## 关键数据\n| 项目 | 内容 |\n|---|---|\n| 批发价 | 128 元/件 |\n| 起订量 | 500 件 |\n| 型号 | SKU-2025A |\n\n## 未决问题与后续跟进\n- 交货期（待确认）`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const parts = md.match(/[\s\S]{1,40}/g);
    let i = 0;
    const t = setInterval(() => {
      if (i < parts.length) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: parts[i++] } }] })}\n\n`);
      else {
        if (j.stream_options && j.stream_options.include_usage) res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: Math.round(user.length * 0.8), completion_tokens: Math.round(md.length * 0.7), total_tokens: 0 } })}\n\n`);
        res.write('data: [DONE]\n\n'); res.end(); clearInterval(t);
      }
    }, 10);
  });
}).listen(8097, () => console.log('mock llm on 8097'));
