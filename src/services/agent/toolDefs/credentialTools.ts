export const PROTECT_CREDENTIALS_TOOL = {
  type: 'function',
  function: {
    name: 'protect_credentials',
    description: '立即加密登记用户消息中的真实凭据。逐字保留空格和符号，不猜测、不从网页提取、不重复登记变量。',
    parameters: { type: 'object', properties: {
      source_message_id: { type: 'string', description: '默认最近用户消息' },
      site: { type: 'string', description: '已核实的主域名，归属不明则省略' },
      account: { type: 'string' },
      password: { type: 'string' },
      api_key: { type: 'string' },
      provider_id: { type: 'string', description: '模型平台 ID 或 search/{exa,deepseek,tavily,brave,you}' },
    } },
  },
}
