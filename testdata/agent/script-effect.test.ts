import { expect, it } from 'vitest'
import { isReadOnlyBrowserScript } from '../../src/services/agent/core/scriptEffect'
import { inspectEvalScript } from '../../src/services/agent/browserEvalGuard'

it.each([
  'return document.title',
  'return document.body.innerText.includes("完成")',
  'document.querySelector("p")?.textContent?.trim() === "完成"',
  'document.title /* video.play() or .click() */',
  'document.querySelector("[title=contentDocument]")?.textContent',
  'document.body.innerText === "location.href = 1"',
  'document.querySelector("img").src === "x"',
  'location.href === "https://example.test/"',
  'document.querySelector("video")?.paused === false',
  'document.querySelectorAll("li")[0]?.textContent',
])('只读脚本与操作记录一致，字符串和注释不产生操作 %s', script => {
  expect(inspectEvalScript(script, 'read')).toBeNull()
  expect(isReadOnlyBrowserScript(script)).toBe(true)
})

it.each([
  'document.title = "draft"', 'document.body.scrollTop++',
  'document.querySelector("input").value = "draft"',
  'document.querySelector("button")["click"]()',
  'document.querySelector("video")?.play?.()',
  'window.someUnknownFunction()', '(() => { const run = document.body.click; run() })()',
  'document.querySelector(',
])('只读策略拒绝写入、未知调用和不完整脚本 %s', script => {
  expect(inspectEvalScript(script, 'read')).toMatch(/只读|语法/)
  expect(isReadOnlyBrowserScript(script)).toBe(false)
})

it.each([
  'window.location.assign("/other")', 'location["href"] = target',
  'document.querySelector("iframe").src = url', 'window.location = url',
  'document.querySelector("iframe").setAttribute("src", url)',
])('跳转按写入节点判定，保留导航工具的校验 %s', script => {
  expect(inspectEvalScript(script, 'full')).toContain('browser_navigate')
})

it.each([
  'frame["contentDocument"]', 'document.querySelector("iframe")?.["content" + "Window"]',
  'const { contentWindow: child } = frame',
])('读取子框需要明确框身份 %s', script => {
  expect(inspectEvalScript(script, 'full')).toContain('frameId')
  expect(isReadOnlyBrowserScript(script)).toBe(false)
})

it.each([
  'document.title',
  'document.querySelector("h1")?.textContent',
  'document.getElementById("player").getAttribute("src")',
  '(() => { const el = document.querySelector("h1"); return { title: el?.textContent, url: window.location.href } })()',
  '(() => document.body.innerText)()',
  'document.title.includes("foo")',
])('classifies read expression conservatively: %s', script => {
  expect(isReadOnlyBrowserScript(script)).toBe(true)
})

it.each([
  'document.title = "changed"', 'document.body.scrollTop++', 'delete document.title',
  'document.querySelector("video").play()', 'document.querySelector("button").click()',
  'fetch("/submit")', 'eval("document.title = 1")',
  'window.custom.includes("foo")', 'window.custom.title.trim()',
  'document.title.includes(window.someFunction())', 'document.body.innerText.replace("a", run)',
  'document.querySelector("p").textContent["click"]()',
  '(() => { const f = document.querySelector; return f("h1") })()',
  '(() => { const document = window; return document.querySelector("h1") })()',
  'document[window.method]()', 'document.constructor("return fetch(\"/submit\")")()',
  'new Image()', '(() => { throw new Error("oops") })()',
  'var globalValue = document.title',
  'function invalid(', '',
])('retains the journal for side effects or unknown code: %s', script => {
  expect(isReadOnlyBrowserScript(script)).toBe(false)
})
