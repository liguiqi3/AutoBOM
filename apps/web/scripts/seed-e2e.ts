import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import { classificationRulesImporter, packageRulesImporter, regexPatternsImporter, sha256File } from '@autobom/importers'
import { getPayload } from 'payload'

import config from '../src/payload.config.js'
import { buildTruthSignature } from '../src/modules/rules'

// 端到端用例在空库上的最小数据集。CI 每次从空库开始，需要它；本地开发库已有这些数据，重复执行无副作用：
//   - 客户 Everfield、Aurora：全链路用例以 Everfield 的身份上传 BOM，规则中心用例按 Aurora 找真值记录
//   - 物料 RC0603FR-071KL：夹具 BOM 里这一行靠制造商 PN 精确命中，才有候选可确认、有物料可供手工绑定
//   - Aurora 的一条真值记录：真值表页的客户标签条要出现 Aurora
//   - 三个遗留规则库文件（分类、封装、算子）各自导入为一个草稿版本：算子库页面要有算子行与测试台，
//     规则版本页要有可勾选合并的版本。也就是文档「准备数据」一节里首次运行的导入步骤
// 用法：pnpm seed:e2e
const payload = await getPayload({ config })

// 客户编码必填且唯一，直接用客户名称当编码
const customer = async (name: string) => {
  const found = await payload.find({ collection: 'customers', where: { name: { equals: name } }, limit: 1, overrideAccess: true })
  return found.docs[0] ?? payload.create({ collection: 'customers', data: { name, code: name, status: 'active' } as never, overrideAccess: true })
}

const everfield = await customer('Everfield')
const aurora = await customer('Aurora')
console.log('customers ready:', everfield.name, aurora.name)

const pn = 'RC0603FR-071KL'
const hasMaterial = await payload.count({ collection: 'materials', where: { manufacturerPN: { equals: pn } }, overrideAccess: true })
if (hasMaterial.totalDocs === 0) {
  await payload.create({
    collection: 'materials',
    data: { materialCode: pn, normalizedName: '贴片电阻 10kΩ ±1% 0603', category: '电阻', manufacturerPN: pn, defaultPackage: '0603' } as never,
    overrideAccess: true,
  })
}
console.log('material ready:', pn)

const signature = buildTruthSignature({ customerName: String(aurora.name), refdesPattern: '^R\\d+', category: '电阻', packageName: '0603' })
const hasTruth = await payload.count({ collection: 'truth-records', where: { inputSignature: { equals: signature } }, overrideAccess: true })
if (hasTruth.totalDocs === 0) {
  await payload.create({
    collection: 'truth-records',
    // 位号正则只存在于签名字符串里：集合没有单独的位号字段，签名的各段由 parseTruthSignature 拆出
    data: { inputSignature: signature, customer: aurora.id, category: '电阻', package: '0603', notes: 'e2e seed' } as never,
    overrideAccess: true,
  })
}
console.log('truth record ready:', signature)

// 与 pnpm import:rules 的结果一致：版本号是 legacy-{文件名}-{内容哈希前 8 位}，所以同一份文件不会重复导入
type RuleRecord = { validationErrors: string[]; normalized: Record<string, unknown> }
type RuleImporter = typeof classificationRulesImporter | typeof packageRulesImporter | typeof regexPatternsImporter
// 三个导入器的行类型各不相同，这里只用到它们共有的部分：校验问题与标准化结果
type LooseImporter = { parse(file: string): Promise<unknown>; normalize(parsed: unknown): unknown; validate(input: unknown): RuleRecord[] }
const importLegacyRules = async (filename: string, importer: RuleImporter) => {
  const { parse, normalize, validate } = importer as unknown as LooseImporter
  const file = fileURLToPath(new URL(`../../../json/${filename}`, import.meta.url))
  const hash = await sha256File(file)
  const versionCode = `legacy-${filename}-${hash.slice(0, 8)}`
  const existing = await payload.count({ collection: 'rule-versions', where: { versionCode: { equals: versionCode } }, overrideAccess: true })
  if (existing.totalDocs > 0) {
    console.log(`rule version ready: ${versionCode} (already imported)`)
    return
  }
  const version = await payload.create({
    collection: 'rule-versions',
    data: { versionCode, status: 'draft', description: `从 ${filename} 导入的旧 JSON 规则（e2e seed）`, hash } as never,
    overrideAccess: true,
  })
  const records = validate(normalize(await parse(file)))
  let created = 0
  for (const record of records) {
    if (record.validationErrors.length > 0) continue
    if (importer === regexPatternsImporter) {
      await payload.create({ collection: 'regex-patterns', data: { ruleVersion: version.id, ...record.normalized } as never, overrideAccess: true })
    } else if (importer === packageRulesImporter) {
      const aliases = record.normalized.aliases as string[]
      await payload.create({
        collection: 'package-rules',
        data: { ruleVersion: version.id, ...record.normalized, aliases: aliases.map((value) => ({ value })) } as never,
        overrideAccess: true,
      })
    } else {
      await payload.create({ collection: 'classification-rules', data: { ruleVersion: version.id, ...record.normalized } as never, overrideAccess: true })
    }
    created += 1
  }
  console.log(`rule version ready: ${versionCode} (${created} rules)`)
}

await importLegacyRules('base_class.json', classificationRulesImporter)
await importLegacyRules('Package_All_Lib.json', packageRulesImporter)
await importLegacyRules('base_patterns.json', regexPatternsImporter)

process.exit(0)
