export const PROTECT_CREDENTIALS_TOOL = {
  type: 'function',
  function: {
    name: 'protect_credentials',
    description: '仅加密本轮用户正文里的真实凭据原文。禁止取自历史、引用、网页或变量。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      source_message_id: { type: 'string', description: '本轮用户消息 ID' },
      site: { type: 'string', description: '本站主域名，不明则省略' },
      account: { type: 'string' },
      password: { type: 'string' },
      api_key: { type: 'string' },
      provider_id: { type: 'string', description: '指定的平台全名、ID 或 search/{exa,deepseek,tavily,brave,you}' },
    } },
  },
}
