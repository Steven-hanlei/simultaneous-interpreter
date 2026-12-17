'use strict';
/**
 * 把各种底层错误归类成用户能看懂、能处理的提示。
 * kind: auth | quota | rate | network | cert | proxy | server | timeout | protocol | permission | unknown
 */
const CERT_CODES = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_NOT_YET_VALID', 'ERR_CERT_AUTHORITY_INVALID', 'ERR_CERT_DATE_INVALID', 'ERR_CERT_COMMON_NAME_INVALID',
]);
const NET_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE',
  'ERR_INTERNET_DISCONNECTED', 'ERR_NAME_NOT_RESOLVED', 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET',
  'ERR_NETWORK_CHANGED', 'ERR_ADDRESS_UNREACHABLE', 'ERR_CONNECTION_CLOSED',
]);

function classify(err) {
  const e = err || {};
  const status = e.status || e.statusCode || 0;
  const code = String(e.code || '');
  const msg = String(e.message || e.error || e || '');
  const low = msg.toLowerCase();

  if (status === 401 || /unauthori[sz]ed|invalid api key|invalid_api_key|authentication/i.test(msg)) {
    return { kind: 'auth', retry: false, text: '鉴权失败：API Key 无效或已过期，请在“设置”中重新填写 Zoom AI Services 的 API Key。' };
  }
  if (status === 403 || /forbidden|permission denied for|not entitled|not enabled/i.test(msg)) {
    return { kind: 'auth', retry: false, text: '无访问权限：该 API Key 未开通 Scribe 实时识别或 Translator 翻译服务，请在 zoom.ai 控制台确认已开通。' };
  }
  if (status === 402 || /quota|insufficient|credit|balance|billing|exceeded your/i.test(low)) {
    return { kind: 'quota', retry: false, text: '额度不足：Zoom AI Services 账户额度已用完或未购买套餐，请在 zoom.ai 查看用量。' };
  }
  if (status === 429 || /rate limit|too many requests/i.test(low)) {
    return { kind: 'rate', retry: true, text: '请求过于频繁（被限流），稍后会自动重试；可开启“省流模式”减少请求。' };
  }
  if (CERT_CODES.has(code) || /certificate|cert_|self.signed|ssl/i.test(low)) {
    return { kind: 'cert', retry: false, text: `网络证书错误（${code || '证书校验失败'}）：通常是公司网络的代理或安全软件拦截了加密连接，或电脑时间不正确。请检查系统时间，或联系 IT 放行翻译服务的服务器地址。` };
  }
  if (status === 407 || /proxy/i.test(low)) {
    return { kind: 'proxy', retry: false, text: '代理服务器需要认证或拒绝了连接，请检查系统代理设置。' };
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || /timed? ?out|timeout|aborted/i.test(low)) {
    return { kind: 'timeout', retry: true, text: '连接超时：网络较慢或无法访问翻译服务，正在重试。' };
  }
  if (NET_CODES.has(code) || /network|getaddrinfo|socket hang up|fetch failed|net::/i.test(low)) {
    return { kind: 'network', retry: true, text: '网络连接失败：请检查电脑是否联网，或是否能访问翻译服务。' };
  }
  if (status >= 500) {
    return { kind: 'server', retry: true, text: `翻译服务暂时不可用（HTTP ${status}），正在重试。` };
  }
  if (status >= 400) {
    return { kind: 'protocol', retry: false, text: `服务拒绝了请求（HTTP ${status}）：${msg.slice(0, 160)}` };
  }
  return { kind: 'unknown', retry: true, text: msg ? `发生错误：${msg.slice(0, 200)}` : '发生未知错误' };
}

module.exports = { classify };
