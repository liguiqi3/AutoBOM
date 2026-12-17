import path from 'path'

import { classificationRulesImporter, packageRulesImporter, regexPatternsImporter, sha256File } from '@autobom/importers'

import { getPayloadClient } from '../../src/lib/payload'

export type RulesImportResult =
  | { imported: number; valid: number; ruleVersion: string; versionCode: string; reusedExistingVersion: false }
  | { imported: 0; valid: 0; ruleVersion: string; versionCode: string; reusedExistingVersion: true }

// 行类型各导入器不同，这里只用到共有的部分：校验问题与标准化结果。写入数据的类型由导入器保证，
// Payload 按集合推导 data 的类型，这里不重复声明
type RuleRecord = { validationErrors: unknown[]; normalized: Record<string, unknown> }
type LooseImporter = { parse(file: string): Promise<unknown>; normalize(parsed: unknown): unknown; validate(input: unknown): RuleRecord[] }

// 规则 JSON 的命令行导入：一个文件导入为一个草稿规则版本，版本号是 legacy-{文件名}-{内容哈希前 8 位}。
// pnpm import:rules 是它的薄封装；核心逻辑放在这里是为了能被测试直接调用
export const importRulesFromCli = async (file: string): Promise<RulesImportResult> => {
  const kind = path.basename(file)
  const payload = await getPayloadClient()
  const hash = await sha256File(file)
  const versionCode = `legacy-${kind}-${hash.slice(0, 8)}`

  // 幂等：版本号由文件名与内容哈希决定，同一份文件再导入一次会命中已有版本。此时直接复用、什么都不改
  // （与后台上传面板的导出口径一致）。此前会因版本号重复抛出未处理的校验错误
  const existing = await payload.find({ collection: 'rule-versions', where: { versionCode: { equals: versionCode } }, limit: 1, overrideAccess: true })
  if (existing.docs[0]) {
    return { imported: 0, valid: 0, ruleVersion: String(existing.docs[0].id), versionCode, reusedExistingVersion: true }
  }

  const ruleVersion = await payload.create({
    collection: 'rule-versions',
    data: {
      versionCode,
      status: 'draft',
      description: `从 ${kind} 导入的旧 JSON 规则`,
      hash,
    },
    overrideAccess: true,
  })

  const importer = (kind.includes('pattern')
    ? regexPatternsImporter
    : kind.includes('Package')
      ? packageRulesImporter
      : classificationRulesImporter) as unknown as LooseImporter

  const records = importer.validate(importer.normalize(await importer.parse(file)))
  let imported = 0
  for (const record of records.filter((item) => item.validationErrors.length === 0)) {
    if (importer === regexPatternsImporter) {
      await payload.create({ collection: 'regex-patterns', data: { ruleVersion: ruleVersion.id, ...record.normalized } as never, overrideAccess: true })
    } else if (importer === packageRulesImporter) {
      await payload.create({
        collection: 'package-rules',
        data: {
          ruleVersion: ruleVersion.id,
          ...record.normalized,
          aliases: (record.normalized.aliases as string[]).map((value) => ({ value })),
        } as never,
        overrideAccess: true,
      })
    } else {
      await payload.create({ collection: 'classification-rules', data: { ruleVersion: ruleVersion.id, ...record.normalized } as never, overrideAccess: true })
    }
    imported += 1
  }

  return { imported: records.length, valid: imported, ruleVersion: String(ruleVersion.id), versionCode, reusedExistingVersion: false }
}
