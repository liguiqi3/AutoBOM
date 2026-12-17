import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'path'

import type { Payload } from 'payload'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyLegacyPlan, buildLegacyPlan, legacyCustomerCode, parseLegacyCustomers, verifyLegacyPlan } from './legacy'
import type { LegacyPlanItem } from './legacy'
import { legacyRuleBundleIdentity } from './legacyRuleBundle'

// 旧系统目录里九个源文件的名字（与 legacy.ts 的来源定义一一对应）
const RULE_FILES = [
  'base_class.json',
  'Configurable_Classify_Key_Parameter_Lib.json',
  'Configurable_Classify_Name_Lib.json',
  'Local_Parameters_Standardize_Gear_Mapping_Lib.json',
  'Package_All_Lib.json',
  'base_patterns.json',
]
const SOURCE_IDS = ['customers', 'base-class', 'classification-keys', 'classification-names', 'gear-mapping', 'packages', 'regex-patterns', 'materials', 'truth']

// 自己造一份旧系统目录：九个源文件都放小样本。不读仓库里的真实数据——客户名单、物料库与真值表是业务数据、不随公开仓库提供
const roots: string[] = []
const makeLegacyRoot = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'autobom-legacy-'))
  roots.push(root)
  mkdirSync(path.join(root, 'json'))
  writeFileSync(path.join(root, 'json', 'Client_Name_Lib.json'), JSON.stringify(['--选择客户--', '新增客户', 'Aurora', '青岚', '东山', 'Everfield']), 'utf8')
  for (const name of RULE_FILES) writeFileSync(path.join(root, 'json', name), '{"sample":true}', 'utf8')
  writeFileSync(path.join(root, '1_Material_Lib_performance_parameter_standlization.xlsx'), 'materials-bytes', 'utf8')
  writeFileSync(path.join(root, 'BOM Truth Tabulate Lib.xlsx'), 'truth-bytes', 'utf8')
  return root
}
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('旧数据迁移规划', () => {
  it('六份规则按固定来源顺序生成稳定的完整规则包版本', async () => {
    const rules = (await buildLegacyPlan(path.resolve(process.cwd(), '../..'), ['rules']))
    const first = legacyRuleBundleIdentity(rules)
    expect(first?.versionCode).toMatch(/^legacy-bundle-[a-f0-9]{12}$/)
    expect(legacyRuleBundleIdentity([...rules].reverse())).toEqual(first)
    expect(legacyRuleBundleIdentity(rules.slice(1))).toBeNull()
  })

  it('识别旧系统目录里的全部 9 个源文件：顺序固定，大小与哈希对得上文件，客户名单滤掉占位项', async () => {
    const root = makeLegacyRoot()
    const plan = await buildLegacyPlan(root)
    expect(plan.map((item) => item.id)).toEqual(SOURCE_IDS)
    expect(plan.every((item) => item.size > 0)).toBe(true)
    for (const item of plan) {
      expect(item.sha256, item.id).toMatch(/^[a-f0-9]{64}$/)
      expect(item.sha256, item.id).toBe(sha256(item.file))
    }
    // 占位项（--选择客户--、新增客户）不算客户
    expect(plan[0].customers).toEqual(['Aurora', '青岚', '东山', 'Everfield'])
  })

  it('缺一个源文件就报出是哪一个，不留到执行时才发现', async () => {
    const root = makeLegacyRoot()
    rmSync(path.join(root, 'json', 'Package_All_Lib.json'))
    await expect(buildLegacyPlan(root, ['rules'])).rejects.toThrow('缺少旧系统源文件')
  })

  it('过滤旧 UI 占位项，并为不同中文客户生成不同编码', () => {
    expect(parseLegacyCustomers('["--选择客户--","新增客户","Aurora","青岚","东山","Aurora"]')).toEqual(['Aurora', '青岚', '东山'])
    // 英文名：清洗后转大写当编码；中文名清洗后不含字母数字，退化为确定性的哈希编码，彼此不同
    expect(legacyCustomerCode('Aurora')).toBe('AURORA')
    expect(legacyCustomerCode(' Example Works ')).toBe('EXAMPLE_WORKS')
    expect(legacyCustomerCode('青岚')).toMatch(/^LEGACY_[A-F0-9]{12}$/)
    expect(legacyCustomerCode('青岚')).not.toBe(legacyCustomerCode('东山'))
  })

  it('客户与系统角色重复执行不创建脏数据，核验能检查落库状态', async () => {
    const customers: Array<{ id: string; name: string; code: string }> = []
    const roles: Array<{ id: string; code: string }> = []
    const payload = {
      find: vi.fn(async ({ collection, where }: { collection: string; where: Record<string, { equals: string }> }) => {
        const records = collection === 'customers' ? customers : roles
        const key = Object.keys(where)[0]
        const docs = records.filter((record) => String(record[key as keyof typeof record]) === where[key].equals)
        return { docs, totalDocs: docs.length }
      }),
      create: vi.fn(async ({ collection, data }: { collection: string; data: { name?: string; code: string } }) => {
        const record = { id: String(customers.length + roles.length + 1), ...data }
        if (collection === 'customers') customers.push(record as { id: string; name: string; code: string })
        else roles.push(record)
        return record
      }),
    } as unknown as Payload
    const plan: LegacyPlanItem[] = [{
      id: 'customers', category: 'customers', relativePath: 'json/Client_Name_Lib.json', file: 'unused',
      sha256: 'a'.repeat(64), size: 1, customers: ['Aurora', '东山'],
    }]

    const first = await applyLegacyPlan(payload, plan)
    const second = await applyLegacyPlan(payload, plan)
    expect(first[0].outcome).toBe('created')
    expect(second[0].outcome).toBe('skipped')
    expect(customers).toHaveLength(2)
    expect(roles).toHaveLength(4)
    expect(await verifyLegacyPlan(payload, plan)).toEqual({ ok: true, problems: [] })
  })

  it('已有真值数据但没有同源完成任务时拒绝覆盖', async () => {
    const payload = {
      find: vi.fn(async ({ collection }: { collection: string }) =>
        collection === 'truth-records' ? { docs: [{ id: 'existing' }], totalDocs: 1 } : { docs: [], totalDocs: 0 }),
    } as unknown as Payload
    const plan: LegacyPlanItem[] = [{
      id: 'truth', category: 'truth', relativePath: 'BOM Truth Tabulate Lib.xlsx', file: 'unused',
      sha256: 'b'.repeat(64), size: 1,
    }]
    await expect(applyLegacyPlan(payload, plan)).rejects.toThrow('已有数据')
  })
})
