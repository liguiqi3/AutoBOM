// @vitest-environment node
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { User } from '@/payload-types'
import config from '@/payload.config'
import { translate } from '@/i18n/dictionaries'
import type { Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { getExportQueue } from '@/lib/queue/queues'
import { deleteObject, getObjectBuffer } from '@/lib/storage/objectStorage'
import { BOM_COMPARE_EXPORT_JOB, BOM_COMPARE_EXPORT_MESSAGES, compareBomVersions, enqueueBomCompareExport, runBomCompareExportJob } from '@/modules/bom'
import { seedComparePair, type CompareSeed } from '../helpers/seedComparePair'

type Account = User & { collection: 'users' }

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// 清单第 187 节（BOM 换版对比的物料汇总与 Excel 导出），真实数据库、空库自给自足。
// 物料汇总的口径：人工结论里选的物料优先；全部驳回的行不算用料、也不按原厂料号接续；没有结论的行先按原厂料号接上，其次认自动匹配选中的候选。
// 导出：没有「BOM：导出」权限 403、范围外的 BOM 404、任务编号带前缀与时间戳；Worker 里生成的文件落对象存储并记一条审计；发起的账号没了就拒绝
describe('BOM 换版对比的物料汇总与导出（清单第 187 节）', () => {
  let payload: Payload
  let seed: CompareSeed
  let cleanupSeed: () => Promise<void>
  const marker = `int-cmpexp-${Date.now().toString(36)}`
  const codeA = `${marker}-A`
  const codeB = `${marker}-B`
  let otherCustomerId = ''
  const roleIds: string[] = []
  const userIds: string[] = []
  const candidateIds: string[] = []
  const exportFiles: Array<{ id: string; bucket: string; storageKey: string }> = []
  const accounts = {} as Record<'reviewer' | 'reader' | 'outsider', Account>

  const readAccount = async (id: string | number, key: 'reviewer' | 'reader' | 'outsider') => {
    accounts[key] = { ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const role = async (suffix: string, permissions: Permission[]) => {
      const created = await payload.create({
        collection: 'roles',
        data: { name: `对比导出 ${suffix} ${marker}`, code: `ce-${suffix}-${Date.now().toString(36)}`, permissions, dataScope: 'customers', isSystem: false, status: 'active' },
        overrideAccess: true,
      })
      roleIds.push(String(created.id))
      return String(created.id)
    }
    const fullRole = await role('full', ['bom.read', 'bom.review', 'bom.export'])
    const readRole = await role('read', ['bom.read'])
    const outRole = await role('out', ['bom.read', 'bom.export'])
    otherCustomerId = String((await payload.create({ collection: 'customers', data: { name: `${marker}-other`, code: `${marker}-o`, status: 'active' }, overrideAccess: true })).id)

    // 夹具里旧版的人工结论要挂在一个人工复核的账号上：先建账号，夹具建好客户后再给它客户的范围
    const reviewer = await payload.create({
      collection: 'users',
      data: { email: `${marker}-reviewer@autobom.test`, username: `${marker}-reviewer`, password: 'TestPassword123!', role: fullRole, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(reviewer.id))
    const seeded = await seedComparePair(marker, String(reviewer.id))
    seed = seeded.seed
    cleanupSeed = seeded.cleanup
    await payload.update({ collection: 'users', id: reviewer.id, data: { accessibleCustomers: [seed.customerId] }, overrideAccess: true })
    await readAccount(reviewer.id, 'reviewer')

    const makeAccount = async (key: 'reader' | 'outsider', roleId: string, customers: string[]) => {
      const created = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: 'TestPassword123!', role: roleId, status: 'active', _verified: true, accessibleCustomers: customers },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      await readAccount(created.id, key)
    }
    await makeAccount('reader', readRole, [seed.customerId])
    await makeAccount('outsider', outRole, [otherCustomerId])
  })

  afterAll(async () => {
    const pool = getDbPool()
    // 只删这次用例自己生成的：导出的文件先删对象存储里的对象，再删记录
    for (const file of exportFiles) {
      await deleteObject(file.bucket, file.storageKey).catch(() => undefined)
      await pool.query('DELETE FROM stored_files WHERE id = $1', [file.id])
    }
    await cleanupSeed()
    if (candidateIds.length > 0) await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [candidateIds])
    if (userIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    }
    for (const id of roleIds) await pool.query('DELETE FROM roles WHERE id = $1', [id])
    if (otherCustomerId) await pool.query('DELETE FROM customers WHERE id = $1', [otherCustomerId])
  })

  const compare = () => compareBomVersions(payload, { baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, user: accounts.reviewer })

  it('报告带物料汇总：人工结论优先，全部驳回的行不算用料也不接续，没结论的行按原厂料号接上', async () => {
    const report = await compare()

    expect(report.materials.summary).toEqual({ baseMaterials: 3, targetMaterials: 2, added: 1, removed: 2, qtyIncreased: 1, qtyDecreased: 0, refdesChanged: 0, unchanged: 0, swaps: 1 })
    // 排序：删掉的在前（对上物料的优先），其次新增，最后用量增加
    expect(report.materials.entries.map((entry) => entry.key)).toEqual([`mat:${codeB}`, `mpn:${marker.toUpperCase()}-PN-A`, `mpn:${marker.toUpperCase()}-PN-B`, `mat:${codeA}`])
    const [removedB, rejectedR3, newR2, materialA] = report.materials.entries

    // 旧版 R1 确认成物料 A；新版 R1 与新增的 L1 料号相同、还没确认 → 接到物料 A 上，用量 1 → 2
    expect(materialA).toMatchObject({ matched: true, materialCode: codeA, kind: 'qty_increased', qtyDelta: 1, addedRefdes: ['L1'], removedRefdes: [], replaces: [], replacedBy: [] })
    expect(materialA.base).toMatchObject({ qty: 1, rowCount: 1, rowNos: [1], refdes: ['R1'], source: 'review', decidedRows: 1 })
    expect(materialA.target).toMatchObject({ qty: 2, rowCount: 2, rowNos: [1, 3], refdes: ['L1', 'R1'], source: '', decidedRows: 0 })
    // 旧版 R2 手工绑定了物料 B；新版同一个位号换了料号、还没确认 → 物料 B 删掉、新料号算新增，两者记为一笔换料
    expect(removedB).toMatchObject({ matched: true, materialCode: codeB, kind: 'removed', base: { rowNos: [2], refdes: ['R2'], source: 'review' }, target: null })
    expect(removedB.replacedBy).toEqual([{ key: newR2.key, code: '', name: '', manufacturerPN: `${marker}-PN-B`, refdes: 'R2', rowNos: [2] }])
    expect(newR2).toMatchObject({ matched: false, materialCode: '', kind: 'added', manufacturerPN: `${marker}-PN-B`, base: null, target: { rowNos: [2], refdes: ['R2'], source: '' } })
    expect(newR2.replaces).toEqual([{ key: removedB.key, code: codeB, name: expect.stringContaining('B'), manufacturerPN: `${marker}-PN-A`, refdes: 'R2', rowNos: [2] }])
    // 旧版 R3 的候选被全部驳回：夹具里它的结论带着一个物料，但人否了候选 → 不进物料 A 的用量，按料号单独列成删掉的一组
    expect(rejectedR3).toMatchObject({ matched: false, kind: 'removed', manufacturerPN: `${marker}-PN-A`, base: { qty: 1, rowNos: [3], refdes: ['R3'], source: '', decidedRows: 0 }, target: null })
  })

  it('自动匹配选中候选之后：物料 B 两版都有、位号没变 → 没变，不再记换料', async () => {
    const rowR2 = await payload.find({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: seed.targetBomId } }, { refdes: { equals: 'R2' } }] }, limit: 1, depth: 0, overrideAccess: true })
    const candidate = await payload.find({ collection: 'matching-candidates', where: { bomRow: { equals: String(rowR2.docs[0].id) } }, limit: 1, depth: 0, overrideAccess: true })
    candidateIds.push(String(candidate.docs[0].id))
    await payload.update({ collection: 'matching-candidates', id: candidate.docs[0].id, data: { isSelected: true }, overrideAccess: true })

    const report = await compare()

    expect(report.materials.summary).toEqual({ baseMaterials: 3, targetMaterials: 2, added: 0, removed: 1, qtyIncreased: 1, qtyDecreased: 0, refdesChanged: 0, unchanged: 1, swaps: 0 })
    expect(report.materials.entries).toHaveLength(3)
    const materialB = report.materials.entries.find((entry) => entry.key === `mat:${codeB}`)
    expect(materialB).toMatchObject({ kind: 'unchanged', qtyDelta: 0, replaces: [], replacedBy: [] })
    expect(materialB?.base).toMatchObject({ source: 'review', decidedRows: 1 })
    expect(materialB?.target).toMatchObject({ source: 'auto', decidedRows: 0 })
  })

  it('导出：没有「BOM：导出」权限 403，范围外的 BOM 404，入队的任务编号带前缀与时间戳', async () => {
    const input = { baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, locale: 'en' as const }

    await expect(enqueueBomCompareExport(payload, { ...input, user: accounts.reader })).rejects.toMatchObject({ status: 403, message: BOM_COMPARE_EXPORT_MESSAGES.EXPORT_DENIED })
    await expect(enqueueBomCompareExport(payload, { ...input, user: accounts.outsider })).rejects.toMatchObject({ status: 404 })

    const { jobId } = await enqueueBomCompareExport(payload, { ...input, user: accounts.reviewer })
    expect(jobId.startsWith(`${BOM_COMPARE_EXPORT_JOB}-${seed.baseBomId}-${seed.targetBomId}-`)).toBe(true)
    const job = await getExportQueue().getJob(jobId)
    expect(job?.name).toBe(BOM_COMPARE_EXPORT_JOB)
    expect(job?.data).toMatchObject({ baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, userId: String(accounts.reviewer.id), locale: 'en' })
    // 用例里不跑 Worker：把排队的任务拿掉
    await getExportQueue().remove(jobId)
  })

  it('Worker 里生成文件：按导出语言出三张表，落对象存储、记一条审计；发起的账号没了就拒绝', async () => {
    const data = { baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, userId: String(accounts.reviewer.id), locale: 'en' as const }
    const result = await runBomCompareExportJob(payload, data)

    // 版本标签默认是上传的文件名：文件名里去掉了表格的扩展名
    expect(result.filename).toBe(`${translate('en', 'cmp.export.name')}-${marker}-old-${marker}-new.xlsx`)
    const file = await payload.findByID({ collection: 'stored-files', id: result.storedFileId, depth: 0, overrideAccess: true })
    exportFiles.push({ id: String(file.id), bucket: String(file.bucket), storageKey: String(file.storageKey) })
    expect(file).toMatchObject({ sourceType: 'export', mimeType: XLSX, originalFilename: result.filename, size: result.size })

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(await getObjectBuffer(String(file.bucket), String(file.storageKey)))
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['Summary', 'By material', 'Row by row'])
    // 物料汇总：表头 + 3 组（上一条用例选中候选之后：一组删掉、一组没变、一组用量增加）
    const byMaterial = workbook.getWorksheet('By material')!
    expect(byMaterial.rowCount).toBe(4)
    expect(byMaterial.getRow(2).getCell(1).value).toBe(translate('en', 'cmp.mat.kind.removed'))
    // 逐行差异：表头 + 4 条（R1、R2 各配成一对，R3 只在旧版，L1 只在新版）
    expect(workbook.getWorksheet('Row by row')!.rowCount).toBe(5)

    const { rows } = await getDbPool().query("SELECT count(*)::int AS n FROM audit_logs WHERE actor_id = $1::uuid AND action = 'export_bom_compare'", [data.userId])
    expect(rows[0].n).toBe(1)

    await expect(runBomCompareExportJob(payload, { ...data, userId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow(BOM_COMPARE_EXPORT_MESSAGES.USER_MISSING)
  })
})
