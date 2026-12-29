import type { RunCheckpoint } from './run'

// One monotonic clock for the whole turn. A retry still belongs to the open
// model request. Parallel tools share one interval. Human and playback waits
// take precedence so they do not inflate either duration.
export function createRunTiming() {
  let since = Math.round(performance.now())
  let model = false
  let tools = 0
  return (run: RunCheckpoint, event: 'request' | 'response_end' | 'tool_start' | 'tool_end' | 'state' | 'stop') => {
    const now = Math.round(performance.now())
    const key = run.status === 'waiting_user' ? 'userWaitMs' : run.status === 'waiting_video' ? 'videoWaitMs'
      : model ? 'modelMs' : tools ? 'toolMs' : undefined
    if (key) run.usage[key] = (run.usage[key] || 0) + Math.max(0, now - since)
    since = now
    if (event === 'request') model = true
    if (event === 'response_end') model = false
    if (event === 'tool_start') tools++
    if (event === 'tool_end') tools = Math.max(0, tools - 1)
    if (event === 'stop') { model = false; tools = 0 }
  }
}
