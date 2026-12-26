import { describe, expect, it } from 'vitest'
import { BROWSER_EXECUTE_PROMPT, BROWSER_EXPLORE_PROMPT, browserWorkflowInstructions, buildAgentSystemPrompt, buildBrowserSystemPrompt, buildLearningSystemPrompt, siteToolWorkflowInstructions } from '../../src/services/agent/prompts'
import { estimateTextTokens } from '../../src/services/model/contextBudget'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const bundled = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../src/services/agent/skills/bundled')

describe('agent language', () => {
  it('内置提示词不带开发改动说明', () => {
    for (const prompt of [buildAgentSystemPrompt(), buildBrowserSystemPrompt(), buildLearningSystemPrompt(),
      BROWSER_EXPLORE_PROMPT, BROWSER_EXECUTE_PROMPT, siteToolWorkflowInstructions]) {
      expect(prompt).not.toMatch(/已(?:经)?(?:删除|精简|移除|优化|简化)|开发者备注|变更说明/)
    }
  })

  it('浏览器系统提示用中文说怎么做', () => {
    const text = buildBrowserSystemPrompt()
    expect(text).toMatch(/用中文/)
    expect(text).toMatch(/不要写英文句子/)
    expect(text).not.toMatch(/字段名可保留英文/)
    expect(text).toMatch(/怎么做/)
    expect(text).toMatch(/索引，不是全文/)
    expect(text).toMatch(/SKILL\.md/)
    expect(text).not.toMatch(/see\.json/)
    expect(text).toMatch(/browser_watch/)
    expect(text).toMatch(/不能改播当前条/)
    expect(text).not.toMatch(/绕过解析器/)
  })

  it('学习系统提示用中文说怎么做', () => {
    expect(buildLearningSystemPrompt()).toMatch(/用中文/)
    expect(buildLearningSystemPrompt()).toMatch(/怎么做/)
  })
})

describe('skill 渐进披露', () => {
  it('常驻浏览器流程保持精简，保留凭据、协议、监控与写入边界', () => {
    const workflow = browserWorkflowInstructions
    expect(estimateTextTokens(workflow)).toBeLessThanOrEqual(500)
    for (const rule of ['effect="accept_terms"', 'browser_finish(watching)', 'browser_finish(blocked)', 'write_scope']) {
      expect(workflow).toContain(rule)
    }
    for (const prompt of [buildAgentSystemPrompt(), buildBrowserSystemPrompt()]) {
      for (const rule of ['protect_credentials', '已隐藏的网站凭据', 'replace_rejected=true', 'secret_ref', '用户接管立即停止']) {
        expect(prompt).toContain(rule)
      }
      expect(prompt).not.toContain('networkState')
    }
  })

  it('点击先看回执，区分网页保存和另行记录经验', async () => {
    const { readBundledSkillFile } = await import('../../src/services/agent/skills/builtinSkillAssets')
    expect(browserWorkflowInstructions).toContain('回执和新快照')
    expect(browserWorkflowInstructions).not.toContain('保存 references/workflow.md')
    for (const text of [browserWorkflowInstructions, siteToolWorkflowInstructions,
      readBundledSkillFile('site-learn', 'SKILL.md'), readBundledSkillFile('site-learn', 'references/workflow.md')]) {
      expect(text).toContain('用户要求记录')
    }
  })

  it('浏览器流程中列出的参考文件可单独发现，不把排障细节常驻', async () => {
    const { readBundledSkillFile } = await import('../../src/services/agent/skills/builtinSkillAssets')
    const main = readBundledSkillFile('site-learn', 'SKILL.md')
    for (const [name, detail] of Object.entries({
      login: 'agreement_declined', navigation: 'website_experience', video: 'networkState', workflow: 'repository_version',
    })) {
      const path = `references/${name}.md`
      expect(browserWorkflowInstructions).toContain(path)
      expect(main).toContain(path)
      expect(readBundledSkillFile('site-learn', path)).toContain(detail)
      expect(browserWorkflowInstructions).not.toContain(detail)
    }
  })

  it('旧配置中启用的 parser 也不再注入 Agent Skill 索引', async () => {
    const { agentSkillsState, getEnabledSkillCatalog } = await import('../../src/services/agent/agentSkills')
    const prev = agentSkillsState.items
    try {
      agentSkillsState.items = [{ id: 'parser', name: '旧解析器', description: '遗留配置', enabled: true, builtin: true, customized: false, scope: 'browser' }]
      expect(getEnabledSkillCatalog('browser').some(item => item.id === 'parser')).toBe(false)
    } finally {
      agentSkillsState.items = prev
    }
  })
  it('site-learn 主文件指向本站 SKILL 和 workflow，不塞别站细则', () => {
    const text = readFileSync(resolve(bundled, 'site-learn/SKILL.md'), 'utf8')
    expect(text).toContain('sites/<主网站域名>/SKILL.md')
    expect(text).toContain('同一网站的多个域名')
    expect(text).toContain('只允许编辑 `local_experience`')
    expect(text).toContain('references/workflow.md')
    expect(text).not.toContain('zhihuishu.com/parsers')
    expect(text).not.toContain('## 不要做')
  })

  it('site-learn workflow 写经验，不写解析器', () => {
    const text = readFileSync(resolve(bundled, 'site-learn/references/workflow.md'), 'utf8')
    expect(text).toContain('SKILL.md')
    expect(text).toContain('哪一页')
    expect(text).not.toContain('see.json')
  })

  it('read_agent_skill 只露出 SKILL 和本站入口，不列出 see.json', async () => {
    const { listBundledSkillFiles } = await import('../../src/services/agent/skills/builtinSkillAssets')
    const { nextSkillFileHint, skillSurfaceFiles } = await import('../../src/services/agent/agentSkills')
    const all = listBundledSkillFiles('site-learn')
    const surface = skillSurfaceFiles(all)
    expect(surface).toContain('SKILL.md')
    expect(surface).not.toContain('sites/zjooc.cn/SKILL.md')
    expect(surface).not.toContain('sites/zhihuishu.com/SKILL.md')
    expect(surface).toContain('references/workflow.md')
    expect(surface.some((file) => file.includes('see.json'))).toBe(false)
    expect(surface.some((file) => file.includes('fixtures/'))).toBe(false)
    expect(nextSkillFileHint('site-learn', 'sites/zjooc.cn/SKILL.md', all)).toMatch(/SKILL\.md/)
    expect(nextSkillFileHint('site-learn', 'sites/zjooc.cn/SKILL.md', all)).toMatch(/zjooc\.cn/)
    expect(nextSkillFileHint('site-learn', 'sites/zjooc.cn/SKILL.md', all)).toMatch(/其中一条/)
  })
})

it('导入方式由 Agent 自主选择，默认本地并按目录结构自行定位，不向用户追问位置',()=>{
  const prompt=buildLearningSystemPrompt()
  expect(prompt).toContain('自主选择 JavaScript')
  expect(prompt).toContain('普通导入默认本地题库')
  expect(prompt).toContain('list_folders 看本地父子结构')
  expect(prompt).toContain('不要仅因未指定保存位置而追问')
})
