import { getQuickJS } from '../../script/quickjs'

export async function withWebsiteSandbox<T>(
  source: string,
  work: (next: (receipt: string) => unknown) => T | Promise<T>,
): Promise<T> {
  const quickjs = await getQuickJS()
  const runtime = quickjs.newRuntime()
  try {
    runtime.setMemoryLimit(8 * 1024 * 1024)
    runtime.setMaxStackSize(256 * 1024)
    let deadline = 0, interrupted = false
    runtime.setInterruptHandler(() => {
      if (performance.now() > deadline) interrupted = true
      return interrupted
    })
    const context = runtime.newContext()
    try {
      // 只编译一次。回执按 JSON 解析，不进入脚本源码，也不在错误信息中回显网页内容。
      deadline = performance.now() + 500
      const compiled = context.evalCode(source, 'website-adapter.js', { type: 'global' })
      if (!('value' in compiled)) {
        compiled.error.dispose()
        throw new Error(interrupted ? '网站脚本初始化超时。' : '网站脚本初始化失败。')
      }
      let step = 0
      try {
        return await work(receipt => {
          const input = context.newString(receipt)
          try {
            step++
            interrupted = false
            deadline = performance.now() + 100
            const result = context.callFunction(compiled.value, context.undefined, input)
            if (!('value' in result)) {
              result.error.dispose()
              throw new Error(`网站脚本第 ${step} 步执行${interrupted ? '超时' : '失败'}。`)
            }
            try { return JSON.parse(context.getString(result.value)) } finally { result.value.dispose() }
          } finally { input.dispose() }
        })
      } finally { compiled.value.dispose() }
    } finally { context.dispose() }
  } finally { runtime.dispose() }
}
