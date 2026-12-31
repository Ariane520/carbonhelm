/**
 * ui/ai-config.example.js —— AI 配置模板
 *
 * ============================================================
 * 怎么用
 * ============================================================
 *
 * 方式一（推荐）：什么都不做。
 *   直接打开 index.html → 进「AI 助手」页 → 点「配置」→ 填 Key。
 *   Key 存在浏览器 localStorage 里，不进任何文件，换机器要重填。
 *
 * 方式二：复制本文件为 ui/ai-config.js，填入 Key。
 *   适合固定演示机。ui/ai-config.js 已被 .gitignore 排除，
 *   打包发布时不会被带走。
 *
 * ============================================================
 * 安全提醒（很重要）
 * ============================================================
 *
 * 这是纯前端应用，运行在浏览器里。
 * 任何写进 JS 的 Key 对「能打开这个页面的人」都是可见的 ——
 * 浏览器开发者工具里一眼就能看到网络请求的 Authorization 头。
 *
 * 所以：
 *   · 不要把 ai-config.js 提交进仓库、压缩包、演示 U 盘
 *   · 给评委的版本用 tools/pack_release.py 打包，会自动排除
 *   · 万一 Key 泄露，去 DeepSeek 控制台吊销重发
 *
 * ============================================================
 * 可调项
 * ============================================================
 *
 *   proxyUrl   服务端代理地址（腾讯云函数 URL）。**推荐**：填了它，本站就不需要任何 Key ——
 *              云函数在服务端加 Authorization，浏览器与仓库都不含密钥。
 *              留空则只能靠本机填的 apiKey 直连 DeepSeek。
 *   endpoint   接口地址。默认 DeepSeek 官方端点（仅「自备 Key 直连」时用到）。
 *              换成别的 OpenAI 兼容服务也行，只要支持 /chat/completions
 *   model      模型名。deepseek-flash 便宜快，deepseek-v4-pro 更会讲
 *   apiKey     你的 Key
 *   temperature 0—2。解读类任务建议 0.3—0.5，别太高，不然爱编
 *   maxTokens  单次回复上限
 *   stream     是否流式输出（边生成边显示）
 *
 * ============================================================
 */

window.AI_CONFIG = {
  proxyUrl: '',                     // 服务端代理（腾讯云函数 URL）；填了它就不需要 apiKey
  endpoint: 'https://api.deepseek.com/chat/completions',
  model: 'deepseek-flash',
  apiKey: '',

  temperature: 0.35,
  maxTokens: 1600,
  stream: true,

  // 请求超时（毫秒）
  timeoutMs: 60000,

  // 是否把引擎的 trace 摘要一起给 AI（能让解释更具体，但更费 token）
  includeTraceDigest: true,
};
