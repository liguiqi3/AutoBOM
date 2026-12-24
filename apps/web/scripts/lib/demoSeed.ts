import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import type { Job } from 'bullmq'
import type { Payload } from 'payload'

import { ensureBuiltInRoles, roleIdByCode } from '../../src/modules/identity'
import { ensureDefaultRuleVersion } from '../../src/modules/matching'
import { decideRows, REVIEW_BATCH_LIMIT } from '../../src/modules/review'
import { createDraftFromVersions, parseTruthSignature } from '../../src/modules/rules'
import { seedGeneratedLibrary } from '../../src/modules/processingFee'
import { createDemoBoard } from '../../src/modules/solder'
import { putObject } from '../../src/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '../../src/lib/storage/storedFiles'
import { type AdminImportJobData, processMaterialImport } from '../../src/modules/conversion'
import { createLibrary } from '../../src/modules/materials'
import { type BomImportJobData, processBomImport } from '../../src/worker/importWorker'
import { importMaterialsFromCli } from './materialsImport'
import { importRulesFromCli } from './rulesImport'
import { realignSampleMaterialCodes } from './sampleCodeRealign'
import { importTruthFromCli } from './truthImport'

// 演示数据（pnpm seed:demo）：给在线演示与本地试用准备一个「已经有数据」的环境。核心逻辑放在这里是为了能被测试直接调用。
//   试用账号（普通用户角色，只能看演示客户）→ 演示客户与项目 → 规则（三个旧规则库合并成一个已发布版本）、物料库、真值表
//   → 示例 BOM（示例目录里的文件，走真实的导入与匹配）→ 一部分 BOM 的复核（匹配上的行确认第一候选）
// 物料库、真值表与示例 BOM 默认取仓库里随公开仓库提供的虚构示例包（samples/），用环境变量可以换成自己的文件；
// 文件不在的步骤逐项跳过并写明原因
// 幂等：账号、客户、项目、规则版本、BOM 按编码 / 版本号 / 文件哈希查到了就不动（账号每次按环境变量重置口令与客户范围）；
// 物料库与真值表的导入自己幂等。重复执行不会产生重复的业务数据。
// 示例包的物料编号换过一次（清单第 194 节）：物料库导入之前先给库里已经载入的示例物料换号（按制造商料号对上，
// 换成示例包现在的编号），已经载入旧示例包的库重跑 seed:demo 不会把同一只料再建一遍。
// 做的每个改动都记在试用账号名下，演示环境里「我触发的任务」看起来就是这个人做的。
// 物料库一步（libraries，清单第 206 节）：给试用账号建自己的私有物料库并导入物料表（演示「我的物料库」与上传页选库）；
// 按名称与文件哈希认出来，重复执行不重导、不多建。
// 这里会把合并后的规则版本发布出去：在已有自己的规则版本的库上执行，它会成为「已发布版本里最新的一个」，匹配随之改用它。
// 所以演示数据只该在专门做演示的库里跑（见文档「部署与运维 → 在线演示」）

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const DEMO_NOTE = '演示数据（pnpm seed:demo 创建）'
const RULE_BUNDLE_CODE = 'demo-bundle-1'

export type DemoBom = {
  // 示例文件的绝对路径
  file: string
  // 文件在对象存储、导入任务与 BOM 记录里的名字
  label: string
  customer: { name: string; code: string }
  // 这份 BOM 归属的项目（按编码查到了就复用）
  project: { name: string; code: string }
  // reviewed：匹配上的行替用户确认掉，演示「已经复核过」的样子；open：留在复核队列里等人处理
  review: 'open' | 'reviewed'
}

export type DemoSeedOptions = {
  payload: Payload
  email: string
  password: string
  boms: DemoBom[]
  // 只建客户、不预置 BOM 的演示客户（示例清单里不预置的示例的归属客户）：与 BOM 的客户一样建出来、放进试用账号的客户范围，
  // 真值表里写着它们名字的记录也关联过去。上传页选用示例时要把客户切到它名下，账号的范围里得先有它（清单第 166 节）
  customers?: Array<{ name: string; code: string }>
  // 三个旧规则 JSON（分类、封装、算子）；给了就各导入成一个草稿版本，再合并成一个已发布的版本
  ruleFiles?: string[]
  // 系统物料库与真值表（xlsx）。给了才导入，导入是幂等的
  materialsFile?: string
  truthFile?: string
  // 给试用账号建的自建物料库（名称、说明、工作簿内容）：给了才建；已有同名的库且内容哈希相同就跳过
  libraries?: DemoLibraryFile[]
  // 只建账号、客户与项目（用例用）：不导入规则、物料、真值与 BOM
  accountsOnly?: boolean
  log?: (line: string) => void
}

export type DemoSeedBomResult = { label: string; bomFileId: string; created: boolean; rows: number; matched: number; needsReview: number; confirmed: number }

export type DemoSeedLibraryResult = {
  id: string
  name: string
  revision: number
  materials: number
  created: boolean
  imported: boolean
}

export type DemoSeedResult = {
  account: { id: string; email: string; username: string | null; roleCode: string; customerIds: string[] }
  ruleVersion: { id: string; versionCode: string } | null
  boms: DemoSeedBomResult[]
  libraries: DemoSeedLibraryResult[]
  durationsMs: Record<string, number>
}

// 演示库的工作簿（来自 lib/samples/samplePack/demoLibraries；脚本里运行时生成）
export type DemoLibraryFile = { name: string; description: string; filename: string; bytes: Buffer }

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

const chunk = <T,>(items: T[], size: number): T[][] => {
  const out: T[][] = []
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size))
  return out
}

type Step = { log?: (line: string) => void; startedAt: number; durations: Record<string, number> }
const step = async <T,>(state: Step, name: string, run: () => Promise<T>): Promise<T> => {
  const at = Date.now()
  try {
    return await run()
  } finally {
    state.durations[name] = Date.now() - at
    state.log?.(`[seed:demo] ${name} done in ${state.durations[name]}ms`)
  }
}

export const seedDemo = async (options: DemoSeedOptions): Promise<DemoSeedResult> => {
  const { payload, email, password, boms } = options
  if (!email || !password) throw new Error('试用账号的邮箱与口令不能为空。')
  const log = options.log ?? ((line: string) => console.error(line))
  const state: Step = { log, startedAt: Date.now(), durations: {} }
  // 演示客户的编码 → ID（第一步建好，后面的项目、BOM 与真值记录都用它）
  const customerIdByCode = new Map<string, string>()
  // 这次要有的演示客户：只建客户的那几个在前，BOM 的客户在后；同一个编码只算一次
  const demoCustomers = [...(options.customers ?? []), ...boms.map((bom) => bom.customer)]

  // 1. 角色与试用账号
  const account = await step(state, 'account', async () => {
    await ensureBuiltInRoles(payload)
    const userRoleId = await roleIdByCode(payload, 'user')

    // 客户按编码找，查不到才建；BOM 的客户与项目都从这里来
    for (const code of [...new Set(demoCustomers.map((customer) => customer.code))]) {
      const wanted = demoCustomers.find((customer) => customer.code === code)?.name ?? code
      const found = await payload.find({ collection: 'customers', where: { code: { equals: code } }, limit: 1, overrideAccess: true })
      const customer = found.docs[0] ?? (await payload.create({ collection: 'customers', data: { name: wanted, code, status: 'active', notes: DEMO_NOTE }, overrideAccess: true }))
      customerIdByCode.set(code, String(customer.id))
    }
    const customerIds = [...customerIdByCode.values()]

    const existing = await payload.find({ collection: 'users', where: { email: { equals: email } }, limit: 1, depth: 0, overrideAccess: true })
    // 这个邮箱已经是别的角色（比如管理员）的账号：不能为了演示把它改成普通用户，换个邮箱再来
    const existingRole = relationId(existing.docs[0]?.role)
    if (existing.docs[0] && existingRole !== userRoleId) {
      throw new Error(`邮箱 ${email} 已经是别的角色的账号，不能拿来当试用账号。请用 AUTOBOM_DEMO_EMAIL 换一个邮箱。`)
    }
    const data = {
      password,
      role: userRoleId,
      status: 'active' as const,
      _verified: true,
      emailVerifiedAt: new Date().toISOString(),
      authMethods: ['email_password'] as 'email_password'[],
      accessibleCustomers: customerIds,
    }
    const existingUser = existing.docs[0]
    if (existingUser) {
      await payload.update({ collection: 'users', id: existingUser.id, data, overrideAccess: true })
    } else {
      // 用户名唯一：'demo' 被别人占了就不写用户名（这一栏不是必填）
      const taken = (await payload.count({ collection: 'users', where: { username: { equals: 'demo' } }, overrideAccess: true })).totalDocs > 0
      // 建账号时 Payload 一律发一封验证邮件（不看账号是不是已经验证过）：试用账号收不到信，不给它发
      await payload.create({ collection: 'users', data: { email, username: taken ? undefined : 'demo', ...data }, overrideAccess: true, disableVerificationEmail: true })
    }
    // 重新读一遍：账号上的角色编码、权限与客户范围由读取钩子补出来，后面以它的身份复核要用
    const saved = (await payload.find({ collection: 'users', where: { email: { equals: email } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
    if (!saved) throw new Error(`试用账号没有建成功：${email}`)
    const roleCode = (await payload.find({ collection: 'roles', where: { id: { equals: userRoleId } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]?.code
    return { id: String(saved.id), email, username: saved.username ?? null, roleCode: String(roleCode ?? ''), customerIds }
  })

  // 之后的步骤都以试用账号的身份做：导入任务、BOM 与复核结论都记在它名下
  const actor = await payload.findByID({ collection: 'users', id: account.id, depth: 0, overrideAccess: true })
  if (options.accountsOnly) return { account, ruleVersion: null, boms: [], libraries: [], durationsMs: state.durations }

  // 2. 规则：三个旧规则库各导入成一个草稿版本，再合并成一个版本发布（三类规则齐全，发布后成为匹配采用的版本）
  const ruleVersion = await step(state, 'rules', async () => {
    const sourceIds: string[] = []
    for (const file of options.ruleFiles ?? []) {
      const buffer = await readFile(file).catch(() => null)
      if (!buffer) {
        log(`[seed:demo] 规则文件不存在，跳过：${file}`)
        continue
      }
      sourceIds.push((await importRulesFromCli(file)).ruleVersion)
    }
    // 没有任何已发布版本时先补上系统初始版本，保证后面匹配有版本可用（不带操作人：它是系统的版本，不属于试用账号）
    await ensureDefaultRuleVersion(payload)
    let bundle = (await payload.find({ collection: 'rule-versions', where: { versionCode: { equals: RULE_BUNDLE_CODE } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
    if (!bundle && sourceIds.length > 0) {
      const draft = await createDraftFromVersions(payload, { sourceVersionIds: sourceIds, versionCode: RULE_BUNDLE_CODE, description: `${DEMO_NOTE}：三个旧规则库合并后的版本`, user: actor })
      bundle = await payload.findByID({ collection: 'rule-versions', id: draft.id, depth: 0, overrideAccess: true })
    }
    if (!bundle) return null
    if (bundle.status !== 'published') {
      // 发布不带操作人：状态流转的钩子只拦「有人操作却没有发布权限」的更新，系统调用不受限；发布门槛（三类规则齐全）照常把关
      bundle = await payload.update({ collection: 'rule-versions', id: bundle.id, data: { status: 'published' }, overrideAccess: true })
    }
    return { id: String(bundle.id), versionCode: String(bundle.versionCode) }
  })

  // 3. 加工费规则库（清单第 197 节）：库里没有现行版本时，建「生成的基线（归档）+ 基线加 0.3 元（现行）」两份；
  //    幂等，重跑演示库不会重建。没有操作人：它是系统的规则库，不属于试用账号
  await step(state, 'fees', async () => {
    const seeded = await seedGeneratedLibrary(payload)
    if (seeded.created) log(`[seed:demo] 加工费规则库：现行版本 ${seeded.activeVersion}`)
    return seeded
  })

  // 4. 物料库与真值表（文件不在就跳过：镜像默认不带它们）
  if (options.materialsFile) {
    await step(state, 'materials', async () => {
      if (await readFile(options.materialsFile as string).catch(() => null)) {
        // 示例包的物料编号换过一次（清单第 194 节）：先把库里已经载入的示例物料换成示例包现在的编号，再导入——
        // 不换的话，导入会按新编号把同一只料再建一遍。全新库上这一步什么都不改。
        const realigned = await realignSampleMaterialCodes(options.materialsFile as string)
        if (realigned.renamed > 0 || realigned.skipped.length > 0) {
          log(`[seed:demo] 示例物料换号：对上 ${realigned.matched} 行，换了 ${realigned.renamed} 行，没换 ${realigned.skipped.length} 行`)
        }
        await importMaterialsFromCli(options.materialsFile as string, 'pg-fast-upsert')
      } else log(`[seed:demo] 物料库文件不存在，跳过：${options.materialsFile}`)
    })
  }
  if (options.truthFile) {
    await step(state, 'truth', async () => {
      if (!(await readFile(options.truthFile as string).catch(() => null))) {
        log(`[seed:demo] 真值表文件不存在，跳过：${options.truthFile}`)
        return
      }
      await importTruthFromCli(options.truthFile as string)
      const linked = await linkTruthRecordsToCustomers(
        payload,
        demoCustomers.map((customer) => ({ id: customerIdByCode.get(customer.code) ?? '', name: customer.name })),
      )
      if (linked > 0) log(`[seed:demo] 真值记录关联到演示客户 ${linked} 条`)
    })
  }

  // 4b. 试用账号自己的物料库（清单第 206 节）：建库并把物料表经 Worker 的入口导入（保留库自己的编码、修订号加一）。
  //     同名库已有一样的内容哈希时跳过，重复执行不重导；内容变了（新版本改了演示物料表）才按新文件再导一次
  const libraries: DemoSeedLibraryResult[] = []
  for (const spec of options.libraries ?? []) {
    libraries.push(
      await step(state, `library:${spec.name}`, async () => {
        const sha256 = createHash('sha256').update(spec.bytes).digest('hex')
        const existing = (
          await payload.find({
            collection: 'material-libraries',
            where: { and: [{ owner: { equals: account.id } }, { name: { equals: spec.name } }] },
            limit: 1,
            depth: 0,
            overrideAccess: true,
          })
        ).docs[0]
        const library = existing ?? (await createLibrary(payload, { user: actor, name: spec.name, description: spec.description }))
        const created = !existing
        const current = await payload.findByID({ collection: 'material-libraries', id: library.id, depth: 0, overrideAccess: true })
        if (String(current.contentHash ?? '') === sha256 && Number(current.materialCount ?? 0) > 0) {
          return { id: String(current.id), name: String(current.name), revision: Number(current.revision ?? 1), materials: Number(current.materialCount ?? 0), created, imported: false }
        }
        const stored = await putObject({ type: 'materials', originalFilename: spec.filename, buffer: spec.bytes, contentType: XLSX_TYPE })
        const storedFile = await ensureStoredFileRecord(payload, {
          storageKey: stored.storageKey,
          filename: stored.filename,
          originalFilename: spec.filename,
          mimeType: XLSX_TYPE,
          size: stored.size,
          sha256: stored.sha256,
          bucket: stored.bucket,
          uploadedBy: account.id,
          sourceType: 'materials',
        })
        const importJob = await payload.create({
          collection: 'import-jobs',
          data: {
            jobType: 'material_import',
            sourceFile: storedFile.id,
            sourceHash: stored.sha256,
            status: 'queued',
            retryCount: 0,
            triggeredBy: account.id,
            library: String(current.id),
          },
          overrideAccess: true,
        })
        const stats = await processMaterialImport({
          data: { importJobId: String(importJob.id), storedFileId: String(storedFile.id), triggeredBy: account.id, libraryId: String(current.id) },
          attemptsMade: 0,
        } as unknown as Job<AdminImportJobData>)
        const fresh = await payload.findByID({ collection: 'material-libraries', id: current.id, depth: 0, overrideAccess: true })
        log(`[seed:demo] 自建物料库「${spec.name}」：导入 ${stats.committed} 只物料，修订号 ${fresh.revision ?? 1}`)
        return { id: String(fresh.id), name: String(fresh.name), revision: Number(fresh.revision ?? 1), materials: Number(fresh.materialCount ?? 0), created, imported: true }
      }),
    )
  }

  // 5. 项目：一份 BOM 一个演示项目，按（客户，编码）查到了就复用
  const projectIds = new Map<string, string>()
  await step(state, 'projects', async () => {
    for (const bom of boms) {
      if (projectIds.has(bom.project.code)) continue
      const customerId = customerIdByCode.get(bom.customer.code) ?? ''
      const found = await payload.find({
        collection: 'projects',
        where: { and: [{ code: { equals: bom.project.code } }, { customer: { equals: customerId } }] },
        limit: 1,
        overrideAccess: true,
      })
      const project = found.docs[0] ?? (await payload.create({ collection: 'projects', data: { name: bom.project.name, code: bom.project.code, customer: customerId, status: 'active', notes: DEMO_NOTE }, overrideAccess: true }))
      projectIds.set(bom.project.code, String(project.id))
    }
  })

  // 6. 示例 BOM：走真实的导入与匹配。同一份文件给同一个客户只导一次（按文件哈希判断，与上传接口的重复判断一致）
  const results: DemoSeedBomResult[] = []
  for (const bom of boms) {
    results.push(
      await step(state, `bom:${bom.label}`, async () => {
        const customerId = customerIdByCode.get(bom.customer.code) ?? ''
        const buffer = await readFile(bom.file)
        const sha256 = createHash('sha256').update(buffer).digest('hex')
        const existing = await payload.find({
          collection: 'bom-files',
          where: { and: [{ hash: { equals: sha256 } }, { customer: { equals: customerId } }] },
          limit: 1,
          depth: 0,
          overrideAccess: true,
        })
        if (existing.docs[0]) return { label: bom.label, bomFileId: String(existing.docs[0].id), created: false, ...(await tallyRows(payload, String(existing.docs[0].id))) }

        const stored = await putObject({ type: 'bom', originalFilename: bom.label, buffer, contentType: XLSX_TYPE })
        const storedFile = await ensureStoredFileRecord(payload, {
          storageKey: stored.storageKey,
          filename: stored.filename,
          originalFilename: bom.label,
          mimeType: XLSX_TYPE,
          size: stored.size,
          sha256: stored.sha256,
          bucket: stored.bucket,
          uploadedBy: account.id,
          sourceType: 'bom',
        })
        const importJob = await payload.create({
          collection: 'import-jobs',
          data: {
            jobType: 'bom_import',
            sourceFile: storedFile.id,
            sourceHash: stored.sha256,
            status: 'queued',
            retryCount: 0,
            rollbackable: true,
            triggeredBy: account.id,
            stagingStats: { customerId, projectId: projectIds.get(bom.project.code) ?? null, demo: true },
          },
          overrideAccess: true,
        })
        // 脚本里没有 BullMQ 的 Job 对象，直接调用处理函数（与 run-bom-demo、seed-quotation 一样）
        const imported = await processBomImport({
          data: { importJobId: importJob.id, storedFileId: storedFile.id, customerId, uploadedBy: account.id, projectId: projectIds.get(bom.project.code) ?? null },
        } as unknown as Job<BomImportJobData>)
        if (!imported.bomFileId) throw new Error(`示例 BOM 导入失败：${bom.label}`)
        return { label: bom.label, bomFileId: imported.bomFileId, created: true, ...(await tallyRows(payload, imported.bomFileId)) }
      }),
    )
  }

  // 7. 复核：reviewed 的那几份把匹配上的行确认掉（每个批次不超过复核接口的上限）。已经确认过的行再跑一次不会有变化
  for (const [index, bom] of boms.entries()) {
    if (bom.review !== 'reviewed') continue
    const bomFileId = results[index]?.bomFileId
    if (!bomFileId) continue
    await step(state, `review:${bom.label}`, async () => {
      const open = await payload.find({
        collection: 'bom-rows',
        where: { and: [{ bomFile: { equals: bomFileId } }, { currentStatus: { equals: 'matched' } }] },
        limit: 5000,
        depth: 0,
        overrideAccess: true,
      })
      const rowIds = open.docs.map((row) => String(row.id))
      for (const batch of chunk(rowIds, REVIEW_BATCH_LIMIT)) await decideRows(payload, { bomFileId, user: actor, action: 'confirm_top', rowIds: batch })
    })
    results[index] = { ...(results[index] as DemoSeedBomResult), ...(await tallyRows(payload, bomFileId)) }
  }

  // 7. 焊接演示板（清单第 194 节）：运行时生成的虚构板子，让在线演示能看到「BOM焊接」的样子。
  // 板子挂在试用账号名下、归属演示客户里的第一个；只建一次（按标题 + 建立人查到了就复用）
  await step(state, 'solder-board', async () => {
    const customerId = account.customerIds[0]
    const board = await createDemoBoard(payload, { userId: account.id, customerId })
    log(`[seed:demo] 焊接演示板：${board.created ? '已创建' : '已存在'}（${board.id}）`)
  })

  state.durations.total = Date.now() - state.startedAt
  return { account, ruleVersion, boms: results, libraries, durationsMs: state.durations }
}

// 把真值记录关联到演示客户：真值表的导入只写签名（客户名|位号|类别|封装），不带客户关联，按客户筛真值记录时就筛不出来。
// 签名里的客户名与演示客户的名字完全相同的那些补上关联；别的客户的记录不动（它们由 backfill:truth-customers 处理）
const linkTruthRecordsToCustomers = async (payload: Payload, customers: Array<{ id: string; name: string }>): Promise<number> => {
  let linked = 0
  for (const customer of customers) {
    const records = await payload.find({
      collection: 'truth-records',
      where: { and: [{ customer: { exists: false } }, { inputSignature: { like: `${customer.name}|%` } }] },
      limit: 1000,
      depth: 0,
      overrideAccess: true,
    })
    for (const record of records.docs) {
      // like 只限定了前缀：客户名是另一个客户名的前缀时（ExampleWorks 与 ExampleWorks2），靠这一步分开
      if (parseTruthSignature(record.inputSignature).customerName?.trim() !== customer.name) continue
      await payload.update({ collection: 'truth-records', id: record.id, data: { customer: customer.id }, overrideAccess: true })
      linked += 1
    }
  }
  return linked
}

// 一份 BOM 的行数分布：总行数、匹配上的、待人工处理的、已确认的
const tallyRows = async (payload: Payload, bomFileId: string) => {
  const rows = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: bomFileId } }, limit: 5000, depth: 0, overrideAccess: true })
  const count = (status: string) => rows.docs.filter((row) => row.currentStatus === status).length
  return { rows: rows.totalDocs, matched: count('matched'), needsReview: count('needs_review'), confirmed: count('confirmed') }
}
