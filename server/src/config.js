'use strict';
/**
 * 配置全部来自环境变量（或同目录 .env 文件）。密钥只放在服务器上，不会下发到员工电脑。
 */
const fs = require('fs');
const path = require('path');

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^".*"$|^'.*'$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

function load() {
  loadDotEnv(process.env.ENV_FILE || path.join(__dirname, '..', '.env'));
  const e = process.env;
  const cfg = {
    port: Number(e.PORT || 8080),
    publicUrl: String(e.PUBLIC_URL || '').replace(/\/+$/, ''),
    dataDir: e.DATA_DIR || path.join(__dirname, '..', 'data'),
    tokenDays: Number(e.TOKEN_DAYS || 30),
    wecom: {
      corpId: e.WECOM_CORP_ID || '',
      agentId: e.WECOM_AGENT_ID || '',
      secret: e.WECOM_SECRET || '',
      apiBase: (e.WECOM_API_BASE || 'https://qyapi.weixin.qq.com').replace(/\/+$/, ''),
      loginUrl: e.WECOM_LOGIN_URL || 'https://login.work.weixin.qq.com/wwlogin/sso/login',
    },
    volc: {
      apiKey: e.VOLC_API_KEY || '',
      appId: e.VOLC_APP_ID || '',
      accessToken: e.VOLC_ACCESS_TOKEN || '',
      astUrl: e.VOLC_AST_URL || 'wss://openspeech.bytedance.com/api/v4/ast/v2/translate',
      resourceId: e.VOLC_RESOURCE_ID || 'volc.service_type.10053',
    },
    youdao: {
      appKey: e.YOUDAO_APP_KEY || '',
      appSecret: e.YOUDAO_APP_SECRET || '',
      url: e.YOUDAO_URL || 'wss://openapi.youdao.com/stream_speech_trans',
    },
    ark: {
      apiKey: e.ARK_API_KEY || '',
      baseUrl: (e.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/+$/, ''),
    },
    admin: { user: e.ADMIN_USER || 'admin', password: e.ADMIN_PASSWORD || '' },
    // 可选：只允许这些成员（企业微信账号，逗号分隔）登录；留空表示企业内所有成员
    allowUsers: String(e.ALLOW_USERS || '').split(/[,，\s]+/).filter(Boolean),
  };
  return cfg;
}

function problems(cfg) {
  const p = [];
  if (!cfg.publicUrl) p.push('PUBLIC_URL 未设置（服务的 https 地址，需与企业微信可信域名一致）');
  if (!cfg.wecom.corpId || !cfg.wecom.agentId || !cfg.wecom.secret) p.push('企业微信 WECOM_CORP_ID / WECOM_AGENT_ID / WECOM_SECRET 未设置');
  if (!cfg.volc.apiKey && !(cfg.volc.appId && cfg.volc.accessToken)) p.push('火山引擎同传凭证 VOLC_API_KEY（或 VOLC_APP_ID + VOLC_ACCESS_TOKEN）未设置');
  if (!cfg.ark.apiKey) p.push('火山方舟 ARK_API_KEY 未设置（会议纪要将不可用）');
  if (!cfg.admin.password) p.push('ADMIN_PASSWORD 未设置（管理页面将无法登录）');
  return p;
}

module.exports = { load, problems };
