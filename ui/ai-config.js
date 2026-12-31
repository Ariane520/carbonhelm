/**
 * ui/ai-config.js —— 站点 AI 配置（**不含任何密钥**）
 *
 * ============================================================
 * 安全模型（2026-12-31 起）
 * ============================================================
 * 这是纯前端静态站（GitHub Pages / 双击 index.html）——
 * 浏览器里的任何东西都是公开的：F12 看请求头就能拿到。
 * 所以：**API Key 不在这个文件里，也不在仓库里的任何文件里。**
 *
 * Key 放在「服务端代理」：腾讯云函数 SCF（函数 URL）的环境变量里。
 *     浏览器（本站，无 Key） --POST--> 云函数（加 Authorization）--> api.deepseek.com
 * 部署步骤见  E:\Branch of Learning\达飞杯\ai-proxy\README.md
 *
 * 你要做的只有一件：把云函数的「函数 URL」填到下面的 proxyUrl。
 * 留空 = 未接通 AI（界面提示「未配置 Key」，其它功能一切照旧）。
 *
 * 另：用户在 AI 页「配置」里自己填 Key 也可以 —— 那条路直连 DeepSeek，不经过代理。
 *
 * ============================================================
 */

window.AI_CONFIG = {
  // ↓↓↓ 填这里：腾讯云函数 URL（控制台「函数 URL」里那一串，例如
  //     https://xxxxxxxx.ap-guangzhou.tencentcloudapi.com/ ）
  proxyUrl: 'https://1499600367-dss34ins9g.ap-shanghai.tencentscf.com',

  // 直连用（用户自填 Key 时走这条，默认 DeepSeek 官方端点）
  endpoint: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-flash',

  // 故意留空：本站不存放任何 API Key（Key 只在云函数的环境变量里）
  apiKey: '',

  temperature: 0.35,
  maxTokens: 1600,
  stream: true,
  timeoutMs: 60000,
  includeTraceDigest: true,
};
