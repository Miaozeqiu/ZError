import { expect, it } from 'vitest'
import { addFixtureModel } from '../../scripts/release/fixture-model.mjs'

const baseUrl = 'http://127.0.0.1:38888/v1'
const platform = (id: string, name: string, isRemote = false) => ({
  id, name, isRemote, baseUrl, models: [{ id: `model-${id}`, modelId: 'fixture', platformId: id }],
})

it('同步平台和其他本地模型同时出现时，只选择本次创建的平台和模型', async () => {
  const call = async (method: string, input: { name: string }) => {
    expect(method).toBe('models.add')
    return { platforms: [
      platform('remote', input.name, true),
      platform('unrelated', '用户自定义平台'),
      { ...platform('other-endpoint', input.name), baseUrl: 'http://127.0.0.1:39999/v1' },
      platform('own', input.name),
    ] }
  }
  await expect(addFixtureModel(call, baseUrl, 'fixture')).resolves.toEqual({ platformId: 'own', id: 'model-own' })
})

it('只有远程平台或存在多份匹配时不返回可用于删除的平台 ID', async () => {
  for (const ids of [[], ['one', 'two']]) {
    const call = async (_: string, { name }: { name: string }) => ({
      platforms: [platform('remote', name, true), ...ids.map(id => platform(id, name))],
    })
    await expect(addFixtureModel(call, baseUrl, 'fixture')).rejects.toThrow('无法唯一确认')
  }
})
