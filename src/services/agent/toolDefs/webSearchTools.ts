/** 普通 Agent 的联网搜索工具。连接参数由应用设置统一管理。 */
export const WEB_SEARCH_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '联网搜索。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
        },
        required: ['query'],
      },
    },
  },
]
