import type { Payload } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { loadParameterPatterns } from './parameterPatterns'
import { assertRuleVersionEditable, ruleVersionPublicationProblem } from './ruleVersionGuard'
import { loadRuleBundle } from './simpleMatcher'

describe('规则版本严格绑定', () => {
  it('分类、封装和参数算子只查询运行指定版本', async () => {
    const find = vi.fn(async ({ collection }: { collection: string }) => ({
      docs: collection === 'classification-rules'
        ? [{ name: '电阻', outputs: { category: '电阻' }, priority: 1 }]
        : collection === 'package-rules'
          ? [{ normalizedPackage: '0603', aliases: [{ value: '0603-2' }] }]
          : [{ name: '阻值', pattern: 'R\\d+', flags: 'i' }],
    }))
    const payload = { find } as unknown as Payload
    const bundle = await loadRuleBundle(payload, 'version-A')
    const patterns = await loadParameterPatterns(payload, 'version-A')
    expect(bundle.packageAliases.get('0603-2')).toBe('0603')
    expect(patterns).toHaveLength(1)
    expect(find).toHaveBeenCalledTimes(3)
    for (const [query] of find.mock.calls) {
      expect(JSON.stringify(query)).toContain('version-A')
      expect(JSON.stringify(query)).not.toContain('createdAt')
    }
  })

  it('单文件旧版本不能发布，任何版本缺少任一规则族也不能发布', async () => {
    const payloadFor = (missing: string) =>
      ({
        find: vi.fn(async ({ collection }: { collection: string }) => ({ totalDocs: collection === missing ? 0 : 1 })),
      }) as unknown as Payload
    // 这里只看结构化的原因（码 + 缺哪一类）；给人看的说明按语言从词典取词，由集成用例覆盖
    expect(await ruleVersionPublicationProblem(payloadFor(''), { id: 'single', versionCode: 'legacy-base_class.json-12345678' })).toEqual({
      code: 'legacy_single_file',
    })
    expect(await ruleVersionPublicationProblem(payloadFor('regex-patterns'), { id: 'bundle', versionCode: 'legacy-bundle-123456789abc' })).toEqual({
      code: 'missing_family',
      collection: 'regex-patterns',
    })
    // 自建草稿同样要求三类规则齐全：匹配运行不跨版本回退
    expect(await ruleVersionPublicationProblem(payloadFor('package-rules'), { id: 'draft', versionCode: 'bundle-20261123-1' })).toEqual({
      code: 'missing_family',
      collection: 'package-rules',
    })
    expect(await ruleVersionPublicationProblem(payloadFor(''), { id: 'draft', versionCode: 'bundle-20261123-1' })).toBeNull()
    expect(await ruleVersionPublicationProblem(payloadFor(''), { versionCode: 'bundle-20261123-1' })).toEqual({ code: 'not_persisted' })
  })

  it('已发布规则不能更新或删除', async () => {
    const payload = { findByID: vi.fn(async () => ({ status: 'published' })) } as unknown as Payload
    await expect(assertRuleVersionEditable(payload, 'version-A')).rejects.toThrow('不可原地修改')
  })
})
