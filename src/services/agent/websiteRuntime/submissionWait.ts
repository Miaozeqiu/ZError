type PackageWait = { signal: AbortSignal; pause: () => void; resume: () => void }
const packageWaits = new Map<string, PackageWait>()

// 申请确认时暂停当前标签的包计时，网站卸载、换页接管或停止任务会同时取消申请。
export function registerPackageWait(browserId: string, wait: PackageWait) {
  packageWaits.set(browserId, wait)
  return () => {
    if (packageWaits.get(browserId) === wait) packageWaits.delete(browserId)
  }
}

export const packageWaitFor = (browserId: string) => packageWaits.get(browserId)
