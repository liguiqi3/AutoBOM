import { describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { ruleSetFingerprint } from './fingerprint'

// 规则内容的指纹：发布门槛靠它判断「仿真之后规则有没有改过」。
// 同样的规则内容算出同样的指纹；三类规则里任何一条的增、删、改都要让指纹变；别的版本里改规则不影响这个版本

type RuleRow = { id: string; ruleVersion: string; updatedAt: string }
type Tables = Record<string, RuleRow[]>

const ruleOf = (version: string, updatedAt: string, id = 'r1'): RuleRow => ({ id, ruleVersion: version, updatedAt })

// 只实现指纹用得到的那一次查询：按规则版本筛，按改动时间倒序取一条
const fakePayload = (tables: Tables, reads: { collections: string[]; req: unknown[] } = { collections: [], req: [] }) =>
  ({
    find: async (args: { collection: string; where: { ruleVersion: { equals: string } }; req?: unknown }) => {
      reads.collections.push(args.collection)
      reads.req.push(args.req)
      const rows = [...(tables[args.collection] ?? [])]
        .filter((row) => row.ruleVersion === args.where.ruleVersion.equals)
        .sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : -1))
      return { docs: rows.slice(0, 1), totalDocs: rows.length }
    },
  }) as unknown as Payload

const full: Tables = {
  'classification-rules': [ruleOf('draft', '2026-12-10T02:00:00.000Z')],
  'package-rules': [ruleOf('draft', '2026-12-10T03:00:00.000Z', 'p1'), ruleOf('draft', '2026-12-09T03:00:00.000Z', 'p2')],
  'regex-patterns': [ruleOf('draft', '2026-12-10T01:00:00.000Z', 'x1')],
}

describe('规则内容的指纹', () => {
  it('三类规则各查一次：条数与最近一次改动的时间；在事务里时带着 req 读', async () => {
    const reads = { collections: [] as string[], req: [] as unknown[] }
    const payload = fakePayload(full, reads)
    const req = { transactionID: 'tx-1' }
    const fingerprint = await ruleSetFingerprint(payload, 'draft', req as never)

    expect(reads.collections).toEqual(['classification-rules', 'package-rules', 'regex-patterns'])
    expect(reads.req).toEqual([req, req, req])
    expect(fingerprint).toMatch(/^[0-9a-f]{32}$/)
  })

  it('同样的规则内容算出同样的指纹；换了数据库连接（另一次查询）也一样', async () => {
    expect(await ruleSetFingerprint(fakePayload(full), 'draft')).toBe(await ruleSetFingerprint(fakePayload(structuredClone(full)), 'draft'))
  })

  it('三类规则里任何一条改了、加了一条、删了一条，指纹都会变', async () => {
    const before = await ruleSetFingerprint(fakePayload(full), 'draft')

    for (const collection of Object.keys(full)) {
      // 改一条：改动时间更新
      const edited: Tables = structuredClone(full)
      edited[collection][0].updatedAt = '2026-12-10T09:00:00.000Z'
      expect(await ruleSetFingerprint(fakePayload(edited), 'draft'), `改了 ${collection}`).not.toBe(before)

      // 加一条
      const added: Tables = structuredClone(full)
      added[collection].push(ruleOf('draft', '2026-12-10T08:00:00.000Z', 'new'))
      expect(await ruleSetFingerprint(fakePayload(added), 'draft'), `加了 ${collection}`).not.toBe(before)

      // 删一条：条数变
      const removed: Tables = structuredClone(full)
      removed[collection].pop()
      expect(await ruleSetFingerprint(fakePayload(removed), 'draft'), `删了 ${collection}`).not.toBe(before)
    }
  })

  it('只看这个版本自己的规则；别的版本里增删改，这个版本的指纹不变', async () => {
    const before = await ruleSetFingerprint(fakePayload(full), 'draft')
    const other: Tables = {
      ...structuredClone(full),
      'package-rules': [...full['package-rules'], ruleOf('other', '2026-12-10T09:00:00.000Z', 'p9'), ruleOf('other', '2026-12-10T09:30:00.000Z', 'p10')],
    }
    expect(await ruleSetFingerprint(fakePayload(other), 'draft')).toBe(before)
    // 两个版本的规则内容一样时指纹一样：指纹只认内容，不认版本号
    expect(await ruleSetFingerprint(fakePayload(other), 'other')).not.toBe(before)
  })

  it('版本里还没有规则：条数为零、没有改动时间，指纹照样算得出来且稳定', async () => {
    const payload = fakePayload({})
    const fingerprint = await ruleSetFingerprint(payload, 'draft')
    expect(fingerprint).toMatch(/^[0-9a-f]{32}$/)
    expect(await ruleSetFingerprint(fakePayload({}), 'draft')).toBe(fingerprint)
    expect(fingerprint).not.toBe(await ruleSetFingerprint(fakePayload(full), 'draft'))
  })
})
