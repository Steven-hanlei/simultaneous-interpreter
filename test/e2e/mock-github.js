'use strict';
// 本地模拟 GitHub Releases 接口，用于测试检查更新与下载
const http = require('http');
const PAYLOAD = Buffer.alloc(256 * 1024, 7);
http.createServer((req, res) => {
  if (req.url.startsWith('/releases/latest')) {
    res.setHeader('content-type', 'application/json');
    const base = 'http://127.0.0.1:8096/dl/';
    res.end(JSON.stringify({
      tag_name: 'v9.9.9', html_url: 'https://github.com/example/simultaneous-interpreter/releases/tag/v9.9.9',
      body: '## 更新内容\n- 新增托盘与开机自启\n- 修复若干问题',
      assets: ['同声传译-9.9.9.exe', '同声传译-9.9.9-mac-arm64.zip', '同声传译-9.9.9-mac-x64.zip', 'linux-9.9.9.AppImage'].map((n) => ({ name: n, size: PAYLOAD.length, browser_download_url: base + encodeURIComponent(n) })),
    }));
    return;
  }
  if (req.url.startsWith('/dl/')) { res.setHeader('content-length', PAYLOAD.length); res.end(PAYLOAD); return; }
  res.statusCode = 404; res.end('{}');
}).listen(8096, () => console.log('mock github on 8096'));
