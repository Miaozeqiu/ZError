import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// models.add 返回完整配置。启动时远程同步也可能新增平台，不能用列表差集确定清理对象。
export async function addFixtureModel(call, baseUrl, modelId) {
  const name = `CLI fixture ${randomUUID()}`;
  const { platforms } = await call('models.add', {
    name, baseUrl, apiKey: 'synthetic-cli-smoke-key', model: { modelId, supportsTools: true },
  });
  const matches = platforms.filter(p => p.isRemote === false && p.name === name && p.baseUrl === baseUrl);
  assert.equal(matches.length, 1, '无法唯一确认本次创建的本地测试平台');
  const [platform] = matches;
  const model = platform.models.find(m => m.modelId === modelId && m.platformId === platform.id);
  assert.ok(platform.id && model?.id, '未找到本次创建的测试模型');
  return { platformId: platform.id, id: model.id };
}
