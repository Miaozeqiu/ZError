import type { WorkflowSubmissions } from './checkpoints'

type PackageWait = {
  signal: AbortSignal; pause: () => void; resume: () => void
  clickPending?: boolean
  selectPopup?: () => void
  submissions?: WorkflowSubmissions & { sessionId: string; host: string }
}
const packageWaits = new Map<string, PackageWait>()

// 申请确认时暂停当前标签的包计时，网站卸载、换页接管或停止任务会同时取消申请。
export function registerPackageWait(browserId: string, wait: PackageWait) {
  packageWaits.set(browserId, wait)
  return () => {
    if (packageWaits.get(browserId) !== wait) return
    packageWaits.delete(browserId)
    if (!wait.signal.aborted) wait.selectPopup?.()
  }
}

export const packageWaitFor = (browserId: string) => packageWaits.get(browserId)

// 大型对话的加密落盘由宿主控制。仍要等待写入成功，但不消耗运行包的执行时间。
export async function savePackageCheckpoint<T>(browserId: string, write: () => Promise<T>): Promise<T> {
  const wait = packageWaitFor(browserId)
  if (!wait) return write()
  wait.pause()
  try { return await write() }
  finally { if (packageWaitFor(browserId) === wait && !wait.signal.aborted) wait.resume() }
}
