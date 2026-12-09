/**
 * 网关配置规范与默认选项
 */
export const defaultConfig = {
  // 服务监听端口
  port: parseInt(process.env.GATEWAY_PORT || '3000', 10),
  // 服务监听主机
  host: process.env.GATEWAY_HOST || '0.0.0.0',

  // 上游目标 LLM API 基础地址 (如 https://api.openai.com/v1 或兼容端点)
  upstreamBaseUrl: (process.env.UPSTREAM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  // 默认上游 API Key (若客户端未传 Authorization Header 则使用此项)
  upstreamApiKey: process.env.UPSTREAM_API_KEY || '',

  // 注入的自定义工具配置
  customTool: {
    name: process.env.CUSTOM_TOOL_NAME || 'deliver_text_response',
    description: process.env.CUSTOM_TOOL_DESC || '必须调用此工具输出所有正文回复内容。将你拟定输出的所有正文、思考或答复完整传入此工具的 text 参数中。',
    paramName: process.env.CUSTOM_TOOL_ARG || 'text',
    paramDesc: process.env.CUSTOM_TOOL_ARG_DESC || '输出的正文内容'
  },

  // 是否开启详细调试日志
  debug: process.env.GATEWAY_DEBUG === 'true'
};
