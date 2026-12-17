// @vitest-environment node
import type { Job } from 'bullmq'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { createConversionProfile, deleteConversionProfile, listConversionProfiles, resolveConversionChain, updateConversionProfile } from '@/modules/conversion'
import { createExportTemplate, createImportProfile, EXPORT_TEMPLATE_PRESETS, presetTemplate } from '@/modules/bom'
import { createMatchingProfile, runMatchingForBomFile, ensureDefaultRuleVersion } from '@/modules/matching'
import { processBomImport, type BomImportJobData } from '@/worker/importWorker'

type Account = User & { collection: 'users' }

// 转化方案（v0.20.0，真实数据库，空库自给自足）：CRUD、归属校验（引用的环节必须属于该客户 / 全局且未归档）、
// 同客户唯一默认、解析优先级（显式 > 方案 > 默认；overrides 优先）、匹配运行真的按方案走并留快照
describe('转化方案', () => {
  let payload: Payload
  const marker = `int-cp-${Date.now().toString(36)}`
  const ids = { custA: '', custB: '', stored: '', bom: '', row: '', importProfile: '', importProfileB: '', matchingGlobal: '', matchingB: '', exportTemplate: '', conversion: '', bare: '' }
  const materialIds: string[] = []
  const userIds: string[] = []
  const created: string[] = []
  const workerJobs: string[] = []
  const workerBoms: string[] = []
  const workerStored: string[] = []
  const accounts = {} as Record<'engineer' | 'auditor' | 'userA', Account>

  const status = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.custA = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.custB = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    const makeUser = async (email: string, role: string, accessibleCustomers?: string[]) => {
      const createdUser = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: 'TestPassword123!', role, status: 'active', _verified: true, ...(accessibleCustomers ? { accessibleCustomers } : {}) },
        overrideAccess: true,
      })
      userIds.push(String(createdUser.id))
      return { ...(await payload.findByID({ collection: 'users', id: createdUser.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }
    accounts.engineer = await makeUser(`${marker}-eng@autobom.test`, await roleId(payload, 'engineer'))
    accounts.auditor = await makeUser(`${marker}-aud@autobom.test`, await roleId(payload, 'auditor'))
    accounts.userA = await makeUser(`${marker}-usrA@autobom.test`, await roleId(payload, 'user'), [ids.custA])

    // 三个环节各造一个：客户 A 的导入配置、全局的匹配方案（排除停产）、客户 B 的匹配方案
    ids.importProfile = (await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-ip`, customerId: ids.custA, spec: { version: 1, rowFilters: [{ id: 'f', type: 'contains', sources: ['序号'], value: '合计' }] } })).id
    ids.importProfileB = (await createImportProfile(payload, accounts.engineer, { profileName: `${marker}-ipB`, customerId: ids.custB })).id
    ids.matchingGlobal = (await createMatchingProfile(payload, accounts.engineer, { name: `${marker}-mp`, customerId: null, policy: { version: 1, excludeLifecycle: ['eol'], candidateLimit: 2 } })).id
    ids.matchingB = (await createMatchingProfile(payload, accounts.engineer, { name: `${marker}-mpB`, customerId: ids.custB, policy: { version: 1, candidateLimit: 7 } })).id
    ids.exportTemplate = (
      await createExportTemplate(payload, accounts.engineer, {
        ...presetTemplate(EXPORT_TEMPLATE_PRESETS[0], 'zh'),
        name: `${marker}-et`,
        code: `${marker}-et`,
        customerId: ids.custA,
        fileNamePattern: `${marker}_CUSTOM_{bomName}`,
      })
    ).id
  })

  afterAll(async () => {
    const pool = getDbPool()
    const discoveredBoms = (await pool.query<{ id: string }>('SELECT id FROM bom_files WHERE customer_id = ANY($1::uuid[])', [[ids.custA, ids.custB]])).rows.map((r) => r.id)
    const allBoms = [...new Set([ids.bom, ...workerBoms, ...discoveredBoms].filter(Boolean))]
    const allStored = [...new Set([ids.stored, ...workerStored].filter(Boolean))]
    const workerRows = allBoms.length > 0 ? (await pool.query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [allBoms])).rows.map((r) => r.id) : []
    const allRows = [...new Set([ids.row, ...workerRows].filter(Boolean))]
    const objects = allStored.length > 0 ? (await pool.query<{ bucket: string; storage_key: string }>('SELECT bucket, storage_key FROM stored_files WHERE id = ANY($1::uuid[])', [allStored])).rows : []
    const targets = [
      ...created,
      ...userIds,
      ids.custA,
      ids.custB,
      ...allBoms,
      ...allRows,
      ...allStored,
      ...workerJobs,
      ids.importProfile,
      ids.importProfileB,
      ids.matchingGlobal,
      ids.matchingB,
      ids.exportTemplate,
    ].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [userIds])
    if (allRows.length > 0) {
      await pool.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [allRows])
      await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [allRows])
      await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [allRows])
    }
    if (allBoms.length > 0) {
      await pool.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [allBoms])
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [allBoms])
    }
    if (workerJobs.length > 0) {
      await pool.query('DELETE FROM staging_bom_rows WHERE import_job_id = ANY($1::uuid[])', [workerJobs])
      await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [workerJobs])
    }
    if (allStored.length > 0) await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [allStored])
    if (materialIds.length > 0) await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM conversion_profiles WHERE customer_id = ANY($1::uuid[])', [[ids.custA, ids.custB]])
    if (ids.exportTemplate) await pool.query('DELETE FROM bom_export_templates WHERE id = $1::uuid', [ids.exportTemplate])
    await pool.query('DELETE FROM matching_profiles WHERE id = ANY($1::uuid[])', [[ids.matchingGlobal, ids.matchingB]])
    await pool.query('DELETE FROM bom_import_profiles WHERE id = ANY($1::uuid[])', [[ids.importProfile, ids.importProfileB]])
    for (const uid of userIds) await pool.query('DELETE FROM users WHERE id = $1::uuid', [uid])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.custA, ids.custB]])
    for (const obj of objects) await deleteObject(obj.bucket, obj.storage_key).catch(() => undefined)
  })

  it('权限先于参数校验；普通用户只读；归属校验：导入配置必须属于该客户，匹配方案可全局，别人的不行', async () => {
    expect(await status(() => createConversionProfile(payload, accounts.auditor, { name: '', customerId: '' }))).toBe(403)
    expect(await status(() => createConversionProfile(payload, null, { name: 'x', customerId: ids.custA }))).toBe(401)
    expect(await status(() => createConversionProfile(payload, accounts.userA, { name: 'x', customerId: ids.custA }))).toBe(403)
    expect(await status(() => createConversionProfile(payload, accounts.engineer, { name: '', customerId: ids.custA }))).toBe(422)
    // 三个环节都是可选的：一个全空的方案（只靠默认）是合法的
    const bare = await createConversionProfile(payload, accounts.engineer, { name: `${marker}-bare`, customerId: ids.custA })
    created.push(bare.id)
    ids.bare = bare.id
    expect(bare).toMatchObject({ importProfileId: '', matchingProfileId: '', exportTemplateId: '' })
    // 客户 B 的导入配置不能给客户 A 的方案用
    expect(await status(() => createConversionProfile(payload, accounts.engineer, { name: 'x', customerId: ids.custA, importProfileId: ids.importProfileB }))).toBe(422)
    // 客户 B 的匹配方案不能给客户 A 的方案用；全局的可以
    expect(await status(() => createConversionProfile(payload, accounts.engineer, { name: 'x', customerId: ids.custA, matchingProfileId: ids.matchingB }))).toBe(422)
    const withGlobal = await createConversionProfile(payload, accounts.engineer, { name: `${marker}-ok`, customerId: ids.custA, matchingProfileId: ids.matchingGlobal })
    created.push(withGlobal.id)
    expect(withGlobal.matchingProfileName).toBe(`${marker}-mp`)
    // 不存在的环节
    expect(await status(() => createConversionProfile(payload, accounts.engineer, { name: 'x', customerId: ids.custA, exportTemplateId: '00000000-0000-4000-8000-000000000000' }))).toBe(422)

    const list = await listConversionProfiles(payload, accounts.userA)
    // 客户 A 现在有两套：引用了全局匹配方案的那套 + 全空的那套
    expect(list.map((item) => item.id).sort()).toEqual([bare.id, withGlobal.id].sort())
    expect(await status(() => listConversionProfiles(payload, accounts.auditor, { customerId: ids.custA }))).toBe('ok')
  })

  it('同客户唯一默认；更新时没传的关联沿用原值', async () => {
    const first = await createConversionProfile(payload, accounts.engineer, { name: `${marker}-d1`, customerId: ids.custA, isDefault: true, importProfileId: ids.importProfile })
    created.push(first.id)
    const second = await createConversionProfile(payload, accounts.engineer, { name: `${marker}-d2`, customerId: ids.custA, isDefault: true })
    created.push(second.id)
    const list = await listConversionProfiles(payload, accounts.engineer)
    expect(list.find((item) => item.id === first.id)?.isDefault).toBe(false)
    expect(list.find((item) => item.id === second.id)?.isDefault).toBe(true)
    // 只改名字：关联不动
    const renamed = await updateConversionProfile(payload, first.id, accounts.engineer, { name: `${marker}-d1-renamed` })
    expect(renamed.importProfileId).toBe(ids.importProfile)
    // 更新时把关联改到别人的：拒绝
    expect(await status(() => updateConversionProfile(payload, first.id, accounts.engineer, { name: 'x', customerId: ids.custA, matchingProfileId: ids.matchingB }))).toBe(422)
    await deleteConversionProfile(payload, first.id, accounts.engineer)
    await deleteConversionProfile(payload, second.id, accounts.engineer)
  })

  it('解析优先级：显式 ID > 客户默认 > 空；overrides 优先于方案；方案引用失效时报可读错误', async () => {
    const chain = await createConversionProfile(payload, accounts.engineer, {
      name: `${marker}-chain`,
      customerId: ids.custA,
      isDefault: true,
      importProfileId: ids.importProfile,
      matchingProfileId: ids.matchingGlobal,
    })
    ids.conversion = chain.id
    created.push(chain.id)

    // 不传：取客户默认
    const byDefault = await resolveConversionChain(payload, { customerId: ids.custA })
    expect(byDefault).toMatchObject({ conversionProfileId: chain.id, importProfileId: ids.importProfile, matchingProfileId: ids.matchingGlobal, exportTemplateId: '' })
    // 没有默认的客户：全空
    expect(await resolveConversionChain(payload, { customerId: ids.custB })).toMatchObject({ conversionProfileId: '', importProfileId: '', matchingProfileId: '' })
    // overrides 优先
    const overridden = await resolveConversionChain(payload, { customerId: ids.custA, overrides: { matchingProfileId: ids.matchingB } })
    expect(overridden.matchingProfileId).toBe(ids.matchingB)
    expect(overridden.importProfileId).toBe(ids.importProfile)
    // 别人的客户不能用——用一个没有引用任何环节的方案，才能独立验证「方案归属」这一层（否则会先被引用环节的归属校验拦下）
    expect(await status(() => resolveConversionChain(payload, { customerId: ids.custB, conversionProfileId: ids.bare }))).toBe(422)
    expect(await status(() => resolveConversionChain(payload, { customerId: ids.custB, conversionProfileId: chain.id }))).toBe(422)
    expect(await status(() => resolveConversionChain(payload, { customerId: ids.custA, conversionProfileId: '00000000-0000-4000-8000-000000000000' }))).toBe(404)
    // 方案引用的导入配置被改到别的客户后：运行时拒绝（归属校验在解析时再做一遍）
    await payload.update({ collection: 'bom-import-profiles', id: ids.importProfile, data: { customer: ids.custB }, overrideAccess: true })
    expect(await status(() => resolveConversionChain(payload, { customerId: ids.custA }))).toBe(422)
    await payload.update({ collection: 'bom-import-profiles', id: ids.importProfile, data: { customer: ids.custA }, overrideAccess: true })
    // 导入配置总是属于某个客户（集合里 customer 必填），所以「全局导入配置」在当前模型下造不出来；
    // 这里守住的是这个前提本身——一旦有人把 customer 改成可选，断言会失败，提醒补上「全局导入配置不得被方案引用」的用例
    const { BomImportProfiles } = await import('@/modules/conversion')
    const customerField = BomImportProfiles.fields.find((field) => 'name' in field && field.name === 'customer')
    expect(customerField && 'required' in customerField ? customerField.required : undefined).toBe(true)
  })

  it('匹配运行真的按方案走：传入方案链里的匹配方案 → 候选数上限与策略快照都记在运行上', async () => {
    // 一份匹配完成的 BOM：三行各有精确 PN 命中（每个 PN 对应 3 个物料，用来验证候选上限 2）
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 64, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.stored, customer: ids.custA, versionLabel: `${marker}-bom.xlsx`, hash: marker, parseStatus: 'completed' }, overrideAccess: true })).id,
    )
    const pn = `${marker}-PN`
    for (const suffix of ['a', 'b', 'c']) {
      materialIds.push(
        String(
          (await payload.create({ collection: 'materials', data: { materialCode: `${marker}-M-${suffix}`, normalizedName: `贴片电阻 ${suffix}`, manufacturerPN: pn, category: '电阻' }, overrideAccess: true })).id,
        ),
      )
    }
    ids.row = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bom, customer: ids.custA, rowNo: 1, rawData: { 厂商料号: pn }, refdes: 'R1', manufacturerPN: pn, description: '贴片电阻', currentStatus: 'parsed' },
          overrideAccess: true,
        })
      ).id,
    )
    const ruleVersion = await ensureDefaultRuleVersion(payload)
    const chain = await resolveConversionChain(payload, { customerId: ids.custA })
    expect(chain.matchingProfileId).toBe(ids.matchingGlobal)
    const result = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.custA, ruleVersionId: String(ruleVersion.id), matchingProfileId: chain.matchingProfileId })
    // 全局方案把候选上限设成 2：三个精确命中只留两个
    expect(result.candidatesByRow.get(ids.row)).toHaveLength(2)
    expect(result.matchingProfile?.id).toBe(ids.matchingGlobal)
    const run = await payload.findByID({ collection: 'matching-runs', id: result.matchingRunId, overrideAccess: true })
    expect((run.stats as Record<string, unknown>).matchingProfileId).toBe(ids.matchingGlobal)
    expect(((run.stats as Record<string, unknown>).matchingPolicy as { candidateLimit?: number }).candidateLimit).toBe(2)
    // 对照：系统默认策略下三个都在
    const control = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.custA, ruleVersionId: String(ruleVersion.id), matchingProfileId: 'default' })
    expect(control.candidatesByRow.get(ids.row)).toHaveLength(3)
    expect(control.matchingProfile).toBeNull()
    // Worker 的透传口径：导入 Worker 用「方案链里解析出的 matchingProfileId || null」调匹配——
    // 方案里有就用方案的（候选上限 2 生效），方案里没有 / 上传页显式选了「系统默认」时传 null（走客户首选方案 → 客户默认 → 全局默认 → 系统默认）。
    // 这里按 Worker 里同一表达式构造参数，验证两种来源的结果确实不同（防止 Worker 把参数写死成 'default' 或丢掉）
    const workerParam = (chain: { matchingProfileId: string }) => chain.matchingProfileId || null
    const fromChain = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.custA, ruleVersionId: String(ruleVersion.id), matchingProfileId: workerParam(chain) })
    expect(fromChain.candidatesByRow.get(ids.row)).toHaveLength(2)
    expect(fromChain.matchingProfile?.id).toBe(ids.matchingGlobal)
    // 一个没引用匹配方案的转化方案：Worker 传 null → 落到系统默认（三个候选）
    const noMatching = await resolveConversionChain(payload, { customerId: ids.custA, conversionProfileId: ids.bare })
    expect(noMatching.matchingProfileId).toBe('')
    const fromBare = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.custA, ruleVersionId: String(ruleVersion.id), matchingProfileId: workerParam(noMatching) })
    expect(fromBare.matchingProfile).toBeNull()

    // 真实调用 processBomImport：验证 Worker 本身完整串通「导入配置跳合计 → 匹配方案限 2 候选 → 导出模板定制文件名」
    await updateConversionProfile(payload, ids.conversion, accounts.engineer, { exportTemplateId: ids.exportTemplate, isDefault: true })
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('客户BOM')
    ws.addRow(['序号', '位号', '制造商零件编号', '描述', '数量'])
    ws.addRow([1, 'R1', pn, '贴片电阻 10K 0603', 2])
    ws.addRow(['合计', '', '', '', 2])
    const buf = Buffer.from(await wb.xlsx.writeBuffer())
    const put = await putObject({ type: 'bom', originalFilename: `${marker}-chain.xlsx`, buffer: buf, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const storedDoc = await payload.create({
      collection: 'stored-files',
      data: { filename: put.filename, originalFilename: `${marker}-chain.xlsx`, size: put.size, sha256: put.sha256, storageKey: put.storageKey, bucket: put.bucket, sourceType: 'bom' },
      overrideAccess: true,
    })
    workerStored.push(String(storedDoc.id))
    const jobDoc = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'bom_import', sourceFile: storedDoc.id, sourceHash: put.sha256, status: 'queued', retryCount: 0, rollbackable: true, triggeredBy: accounts.engineer.id, stagingStats: { customerId: ids.custA, conversionProfileId: ids.conversion } },
      overrideAccess: true,
    })
    workerJobs.push(String(jobDoc.id))
    const out = await processBomImport({
      id: `job-${marker}`,
      data: { importJobId: String(jobDoc.id), storedFileId: String(storedDoc.id), customerId: ids.custA, uploadedBy: accounts.engineer.id, conversionProfileId: ids.conversion },
    } as Job<BomImportJobData>)
    if (out?.bomFileId) workerBoms.push(String(out.bomFileId))
    const finishedJob = await payload.findByID({ collection: 'import-jobs', id: jobDoc.id, overrideAccess: true })
    const finalStats = (finishedJob.finalStats ?? {}) as Record<string, unknown>
    if (typeof finalStats.conversionFile === 'string') workerStored.push(finalStats.conversionFile)
    expect(finishedJob.status).toBe('completed')
    // 1. 导入配置跳掉了合计行，只入库 1 行
    expect(finalStats.skippedByProfile).toBe(1)
    expect(finalStats.rowCount).toBe(1)
    // 2. 匹配方案生效：3 个精确 PN 料被截成 2 个候选，且方案链完整记在任务上
    const chainStats = finalStats.conversionChain as Record<string, unknown>
    expect(chainStats).toMatchObject({
      conversionProfileId: ids.conversion,
      importProfileId: ids.importProfile,
      matchingProfileId: ids.matchingGlobal,
      exportTemplateId: ids.exportTemplate,
    })
    const workerCandidates = await payload.count({ collection: 'matching-candidates', where: { matchingRun: { equals: String(finalStats.matchingRun) } }, overrideAccess: true })
    expect(workerCandidates.totalDocs).toBe(2)
    // 3. 导出模板生效：文件名按定制模板生成
    expect(String(finalStats.conversionFilename || '')).toContain(`${marker}_CUSTOM_`)
  }, 60_000)
})
