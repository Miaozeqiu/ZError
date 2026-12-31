// 同一份配置用于设置弹窗、复制和 Agent 查询。保留 OCS 的变量占位符。
export const ocsQueryUrl = (port: number) => `http://localhost:${port}/query`

export function ocsConfig(port: number) {
  return [{
    "name": "ZE题库(自建版)",
    "homepage": "http://app.zerror.cc",
    "url": ocsQueryUrl(port),
    "method": "post",
    "type": "GM_xmlhttpRequest",
    "contentType": "json",
    "data": {
      "title": "${title}",
      "options": "${options}",
      "type": "${type}",
      "images": { "handler": "return (env)=>env.images" },
      "suggestion_title": "${suggestion_title}",
      "suggestion_options": "${suggestion_options}"
    },
    "handler": "return (res)=>res.code === 0 ? [res.message, undefined] : [res.data.question,res.data.answer,{ai: res.data.is_ai}]"
  }]
}
