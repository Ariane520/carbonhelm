/**
 * ui/ai-config.js —— 本机 AI 配置（含密钥，绝不提交）
 *
 * ============================================================
 * 这个文件【故意】携带真实 Key
 * ============================================================
 *
 * 按用户要求：把 Key 打进包里，这样系统复制到任何一台电脑都能直接用 AI，
 * 不需要再配置。用户已确认额度有限、不怕盗刷。
 *
 * 代价（知情接受）：
 *   这是纯前端应用，任何能打开页面的人按 F12 看网络请求头就能拿到这个 Key。
 *   源码一旦上传到公开仓库，Key 就永久公开。
 *
 * 想收回时：
 *   1. 打开 tools/pack_release.py 里的排除开关，把 "ai-config.js" 加回 DENY_NAMES
 *   2. 在 .gitignore 里加回 ui/ai-config.js
 *   3. 已泄露的 Key 去 DeepSeek 控制台吊销重发
 *
 * ============================================================
 */

window.AI_CONFIG = {
  endpoint: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-flash',
  apiKey: 'sk-b08c8569992847938788dec1d39059e0',

  temperature: 0.35,
  maxTokens: 1600,
  stream: true,
  timeoutMs: 60000,
  includeTraceDigest: true,
};
