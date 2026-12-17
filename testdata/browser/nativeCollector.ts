import { readFileSync } from 'node:fs'

const rust = readFileSync(new URL('../../src-tauri/src/cef/browser.rs', import.meta.url), 'utf8')
const menuTriggers = readFileSync(new URL('../../src/services/browser/engine/menuTriggers.inject.js', import.meta.url), 'utf8')

export function nativeCollector(name: 'COLLECT_DOM' | 'COLLECT_FRAMES') {
  const marker = `const ${name}: &str = concat!(r#"`
  const definition = rust.split(marker)[1]?.split('"#);')[0]
  const fragments = definition?.split(/"#, include_str!\("[^"]+"\), r#"/)
  if (fragments?.length !== 2) throw new Error(`找不到 ${name} 的运行时快照脚本`)
  return fragments.join(menuTriggers)
}
