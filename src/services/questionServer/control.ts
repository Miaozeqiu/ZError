import { invoke } from '@tauri-apps/api/core'
import { ocsConfig, ocsQueryUrl } from './ocsConfig'

type ServerStatus = { running: boolean; port: number | null; url: string | null }
export const readQuestionServer = () => invoke<ServerStatus>('get_server_status')

// 仅返回连接所需的公开字段。完整设置和模型对象可能含有凭据。
export async function readQuestionServerConfig(includeJson: boolean) {
  const [{ settingsManager }, { modelConfigManager }] = await Promise.all([
    import('../app/settings'), import('../model/config'),
  ])
  await Promise.all([settingsManager.ready, modelConfigManager.ready])
  const state = await readQuestionServer()
  const network = settingsManager.get('network')
  const activePort = state.running ? state.port : null
  const port = activePort ?? network.serverPort
  return {
    running: state.running, active_port: activePort, configured_port: network.serverPort,
    lan_access_configured: network.enableLanAccess,
    answer_models: modelConfigManager.getSelectedTextModels().map(model => model.displayName),
    auto_add_to_local_bank: settingsManager.get('autoAddToQuestionBank'),
    ocs_query_url: ocsQueryUrl(port), ocs_config_available: true,
    ...(includeJson ? { ocs_config: ocsConfig(port) } : {}),
  }
}

// Agent 和 CLI 使用同一份网络设置和日志连接，命令完成后以本机进程的状态为准。
export async function controlQuestionServer(action: 'start' | 'stop', assertActive: () => void | Promise<void>) {
  const session = await import('./session')
  if (action === 'start') {
    const { settingsManager } = await import('../app/settings')
    await settingsManager.ready
    await assertActive()
    const network = settingsManager.get('network')
    await invoke('start_server', { port: network.serverPort, bindAddress: network.enableLanAccess ? '0.0.0.0' : '127.0.0.1' })
    await session.checkTauriEnvironment()
    await session.getServerStatus()
    session.startSSEConnection()
  } else {
    const [refs, { cancelAllInFlightModelRequests }] = await Promise.all([import('./serverRefs'), import('./runtime')])
    await assertActive()
    await invoke('stop_server')
    session.stopSSEConnection()
    session.stopLogPolling()
    cancelAllInFlightModelRequests()
    refs.serverRunning.value = false
    refs.serverUrl.value = ''
    refs.serverPort.value = null
  }
  return readQuestionServer()
}
