import type { readQuestionServerConfig } from '../questionServer/control'

type Config = Awaited<ReturnType<typeof readQuestionServerConfig>>

export function isQuestionConfig(value: Record<string, unknown>): value is Config {
  return typeof value.running === 'boolean' && typeof value.configured_port === 'number'
    && (value.active_port == null || typeof value.active_port === 'number')
    && typeof value.lan_access_configured === 'boolean' && typeof value.ocs_query_url === 'string'
    && typeof value.auto_add_to_local_bank === 'boolean' && typeof value.ocs_config_available === 'boolean'
    && Array.isArray(value.answer_models) && value.answer_models.every(name => typeof name === 'string')
    && (value.ocs_config === undefined || Array.isArray(value.ocs_config))
}

// 可复制的配置必须来自真实回执，避免模型省略处理器或改写 OCS 的变量。
export function questionConfigReply(config: Config, jsonOnly = false) {
  const json = config.ocs_config && ['```json', JSON.stringify(config.ocs_config, null, 2), '```'].join('\n')
  if (jsonOnly && json) return json
  const models = config.answer_models.map(name => name.replace(/[\r\n]/g, ' ').replace(/([\\`*_\[\]<>])/g, '\\$1'))
  const state = config.running ? '运行中' : '未启动'
  const different = config.active_port && config.active_port !== config.configured_port
  const lines = [
    `**本机题库服务${state}**`,
    '',
    `- ${different ? '监听端口 ' + config.active_port + '，保存的' : ''}配置端口为 ${config.configured_port}，局域网访问${config.lan_access_configured ? '已开启' : '已关闭'}`,
    `- OCS 查题地址 \`${config.ocs_query_url}\``,
    `- 答题模型${models.length ? '为 ' + models.join('、') : '未选择，启动后仍可查已有题目'}`,
    `- AI 回答自动入库${config.auto_add_to_local_bank ? '已开启' : '已关闭'}`,
    '',
  ]
  if (json) {
    lines.push('将下面的完整配置粘贴到 OCS「题库配置」中保存。', '', json)
  } else {
    lines.push('在「本机题库服务 → OCS题库配置」点「复制配置」，粘贴到 OCS 时需保留完整 JSON。')
  }
  if (!config.running) lines.push('', '现在就可以复制配置，查题前再启动服务。')
  return lines.join('\n')
}
