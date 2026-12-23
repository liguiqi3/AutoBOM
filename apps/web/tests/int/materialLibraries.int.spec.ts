// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Job } from 'bullmq'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'

import config from '@/payload.config'
import type { StoredFile, User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { type AdminImportJobData, processMaterialImport } from '@/modules/conversion'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { runMatchingForBomFile } from '@/modules/matching/services/runMatching'
import { decideRow } from '@/modules/review'
import {
  FAVORITE_MATERIAL_MISSING,
  LIBRARY_IN_USE,
  LIBRARY_LIMIT_REACHED,
  LIBRARY_NAME_DUPLICATE,
  LIBRARY_NOT_ACCESSIBLE,
  LIBRARY_OWNER_IMMUTABLE,
  LIBRARY_SYSTEM_DELETE,
  MAX_LIBRARIES_PER_USER,
  SYSTEM_MATERIAL_LIBRARY_ID,
  createLibrary,
  createMaterialChangeRequest,
  decideMaterialChangeRequest,
  deleteLibrary,
  findReadableMaterial,
  listFavorites,
  listUsableLibraries,
  renameLibrary,
  resolveMaterialLibrary,
  setMaterialFavorite,
} from '@/modules/materials'

// 物料库（清单第 205 节，真实数据库）：物料主数据按库归属，账号在自己的私有库里导入自己的物料数据，
// 别的账号看不到、用不了；一次匹配只在一个库里找候选，运行记下用的是哪个库的第几版；
// 调用方指名一只物料的入口（手工绑定、使用记录、收藏、变更申请）只认他用得了的库。
// 两个账号都用内置的「普通用户」角色（只有「物料库：自建维护」，没有「物料：查看 / 维护」与「数据导入」），
// 另有一个管理员只用来核对系统库不能删。用例造的数据全部记下 ID，收尾时按 ID 清；工作簿现场生成，编码带本用例的标记
type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const forbidden = { status: 403 }

describe('物料库：账号自己的物料数据按库隔开', () => {
  const stamp = Date.now().toString(36).toUpperCase()
  const marker = `int-lib-${stamp.toLowerCase()}`
  // 同一个制造商 PN 在系统库与私有库里各有一只物料：匹配对着哪个库，候选就是哪个库里的那一只
  const sharedPN = `LIBPN${stamp}`
  const pool = getDbPool()
  let payload: Payload
  let owner: Account
  let other: Account
  let admin: Account
  let customerId = ''
  // owner 建的第一个库：导入、匹配都用它；收尾时库里还有物料，按库清
  let libraryId = ''
  const libraryIds: string[] = []
  const userIds: string[] = []
  // 自建的角色（范围是「全部」、只有「物料库：自建维护」）与用它的账号
  const roleIds: string[] = []
  const jobIds: string[] = []
  const runIds: string[] = []
  const bomFileIds: string[] = []
  const storedObjectKeys: string[] = []
  let systemMaterialId = ''
  let privateMaterialId = ''
  let dir = ''
  let workbook = ''
  let workbookHash = ''

  const doc = async (id: string) => ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  const account = async (role: string) => {
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-${userIds.length + 1}@autobom.test`, password: PASSWORD, role, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    return doc(String(user.id))
  }

  const libraryRow = async (id: string) =>
    (
      await pool.query<{ name: string; kind: string; owner_id: string | null; revision: number; material_count: number; content_hash: string | null; last_import_job_id: string | null }>(
        'SELECT name, kind, owner_id, revision::int AS revision, material_count::int AS material_count, content_hash, last_import_job_id FROM material_libraries WHERE id = $1::uuid',
        [id],
      )
    ).rows[0]

  const ownLibraryCount = async () =>
    (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM material_libraries WHERE owner_id = $1::uuid', [owner.id])).rows[0]?.n ?? 0

  const materialRows = async (library: string) =>
    (
      await pool.query<{ id: string; material_code: string; legacy_code: string | null; manufacturer_pn: string | null }>(
        'SELECT id, material_code, legacy_code, manufacturer_p_n AS manufacturer_pn FROM materials WHERE library_id = $1::uuid ORDER BY material_code',
        [library],
      )
    ).rows

  // 与 requestDataImport 落文件、建任务的两步相同，然后直接走 Worker 的入口（不经队列）：
  // 队列那一段由导入任务的既有用例覆盖，这里要看的是导入写进了哪个库、编码怎么定的
  const importInto = async (library: string) => {
    const stored = await putObject({ type: 'materials', originalFilename: `${marker}.xlsx`, buffer: await readFile(workbook), contentType: XLSX })
    storedObjectKeys.push(`${stored.bucket}/${stored.storageKey}`)
    const storedFile = (await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: `${marker}.xlsx`,
      mimeType: XLSX,
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      uploadedBy: String(owner.id),
      sourceType: 'materials',
    })) as StoredFile
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'material_import', sourceFile: storedFile.id, sourceHash: stored.sha256, status: 'queued', retryCount: 0, triggeredBy: owner.id, library },
      overrideAccess: true,
    })
    jobIds.push(String(job.id))
    const stats = await processMaterialImport({
      data: { importJobId: String(job.id), storedFileId: storedFile.id, triggeredBy: String(owner.id), libraryId: library },
      attemptsMade: 0,
    } as unknown as Job<AdminImportJobData>)
    return { jobId: String(job.id), sha256: stored.sha256, stats }
  }

  // 一份只有一行的 BOM，制造商 PN 就是两只物料共用的那一个。没带库：第一个用例里由匹配显式选库
  const seedBom = async (suffix: string) => {
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-${suffix}.xlsx`, originalFilename: `${marker}-${suffix}.xlsx`, size: 128, sha256: `${marker}-${suffix}`, storageKey: `int/${marker}-${suffix}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: storedFile.id, customer: customerId, versionLabel: `${marker}-${suffix}`, hash: `${marker}-${suffix}`, parseStatus: 'completed' },
      overrideAccess: true,
    })
    bomFileIds.push(String(bomFile.id))
    await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFile.id, customer: customerId, rowNo: 1, rawData: { marker }, description: `占位行 ${marker}`, manufacturerPN: sharedPN, currentStatus: 'unprocessed' },
      overrideAccess: true,
    })
    return String(bomFile.id)
  }

  const runDoc = async (runId: string | number) => {
    const run = await payload.findByID({ collection: 'matching-runs', id: String(runId), depth: 0, overrideAccess: true })
    runIds.push(String(run.id))
    const { docs } = await payload.find({ collection: 'matching-candidates', where: { matchingRun: { equals: String(run.id) } }, depth: 0, overrideAccess: true })
    expect(docs, '这一行只应有一只候选物料').toHaveLength(1)
    return { run, candidateMaterialId: String(docs[0]?.material) }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-material-libraries-'))
    // 英文列名的一份物料表：编码用账号自己的（带字母与小写，换不成 AB 编号）
    workbook = path.join(dir, 'materials.xlsx')
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Materials')
    sheet.addRow(['MaterialCode', 'Name', 'ManufacturerPN', 'Package', 'Category'])
    sheet.addRow([`${marker}-C1`, 'Resistor 10kΩ 1%', sharedPN, '0603', 'Resistor'])
    sheet.addRow([`${marker}-C2`, 'Capacitor 100nF 50V', `LIBPN2${stamp}`, '0603', 'Capacitor'])
    await book.xlsx.writeFile(workbook)
    workbookHash = createHash('sha256').update(await readFile(workbook)).digest('hex')

    owner = await account(await roleId(payload, 'user'))
    other = await account(await roleId(payload, 'user'))
    admin = await account(await roleId(payload, 'admin'))
    const customer = await payload.create({ collection: 'customers', data: { name: marker, code: marker, status: 'active' }, overrideAccess: true })
    customerId = String(customer.id)
    await ensureDefaultRuleVersion(payload)

    // owner 经访问控制建自己的库（不是系统调用）
    const created = await payload.create({ collection: 'material-libraries', data: { name: `我的物料 ${marker}`, description: 'int 用例' } as never, user: owner, overrideAccess: false })
    libraryId = String(created.id)
    libraryIds.push(libraryId)
  })

  afterAll(async () => {
    // 只清理本用例造出来的数据：候选与运行、BOM、暂存与任务、文件库记录、物料（按库，加系统库里那一只）、库、客户、账号，审计按操作人与目标一并清
    const materialIds = (
      await pool.query<{ id: string }>('SELECT id FROM materials WHERE library_id = ANY($1::uuid[]) OR id = $2::uuid', [libraryIds, systemMaterialId || '00000000-0000-4000-8000-000000000000'])
    ).rows.map((row) => row.id)
    // 本用例账号提交的、或指着本用例物料的变更申请，连同它们待审批时发出的通知
    const requestIds = (
      await pool.query<{ id: string }>(
        'SELECT id FROM material_change_requests WHERE requested_by_id = ANY($1::uuid[]) OR target_material_id = ANY($2::uuid[]) OR duplicate_material_id = ANY($2::uuid[])',
        [userIds, materialIds],
      )
    ).rows.map((row) => row.id)
    if (requestIds.length > 0) await pool.query('DELETE FROM notifications WHERE target_id = ANY($1::text[])', [requestIds])
    const targets = [...libraryIds, ...jobIds, ...runIds, ...bomFileIds, ...userIds, customerId, ...materialIds, ...requestIds].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [runIds])
    await pool.query('DELETE FROM bom_row_reviews WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))', [bomFileIds])
    await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runIds])
    await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomFileIds])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomFileIds])
    await pool.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM stored_files WHERE original_filename LIKE $1', [`${marker}%`])
    await pool.query('DELETE FROM material_favorites WHERE material_id = ANY($1::uuid[])', [materialIds])
    if (requestIds.length > 0) await pool.query('DELETE FROM material_change_requests WHERE id = ANY($1::uuid[])', [requestIds])
    await pool.query('DELETE FROM material_parameters WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM material_aliases WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM material_libraries WHERE id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM customers WHERE id = $1::uuid', [customerId])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [roleIds])
    for (const key of storedObjectKeys) {
      const separator = key.indexOf('/')
      await deleteObject(key.slice(0, separator), key.slice(separator + 1)).catch(() => undefined)
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  })

  it('私有库只有建立人看得到、用得了', async () => {
    expect(await libraryRow(libraryId)).toMatchObject({ kind: 'private', owner_id: String(owner.id), revision: 1, material_count: 0 })

    // 建立人：列表是系统库加上自己的库（系统库在前），匹配与导入时选自己的库也行
    expect((await listUsableLibraries(payload, owner)).map((library) => String(library.id))).toEqual([SYSTEM_MATERIAL_LIBRARY_ID, libraryId])
    expect(String((await resolveMaterialLibrary(payload, { user: owner, libraryId })).id)).toBe(libraryId)
    // 类型不交给请求决定：经访问控制新建时提交 system 也还是建立人的私有库
    const forced = await payload.create({ collection: 'material-libraries', data: { name: `类型不认 ${marker}`, kind: 'system' } as never, user: owner, overrideAccess: false })
    libraryIds.push(String(forced.id))
    expect(await libraryRow(String(forced.id))).toMatchObject({ kind: 'private', owner_id: String(owner.id) })

    // 另一个普通用户：列表里只有系统库，没有它；按 ID 读按「不存在」回（Payload 对读不到的文档回 404，不说明它在不在），
    // 选它来匹配或导入是 403，改名与删除都是 403
    expect((await listUsableLibraries(payload, other)).map((library) => String(library.id))).toEqual([SYSTEM_MATERIAL_LIBRARY_ID])
    await expect(payload.findByID({ collection: 'material-libraries', id: libraryId, depth: 0, user: other, overrideAccess: false })).rejects.toMatchObject({ status: 404 })
    await expect(resolveMaterialLibrary(payload, { user: other, libraryId })).rejects.toMatchObject({ status: 403, message: LIBRARY_NOT_ACCESSIBLE })
    await expect(payload.update({ collection: 'material-libraries', id: libraryId, data: { name: '改名' }, user: other, overrideAccess: false })).rejects.toMatchObject(forbidden)
    await expect(payload.delete({ collection: 'material-libraries', id: libraryId, user: other, overrideAccess: false })).rejects.toMatchObject(forbidden)
    await expect(renameLibrary(payload, { user: other, id: libraryId, name: '改名' })).rejects.toMatchObject({ status: 403, message: LIBRARY_NOT_ACCESSIBLE })
    await expect(deleteLibrary(payload, { user: other, id: libraryId })).rejects.toMatchObject({ status: 403, message: LIBRARY_NOT_ACCESSIBLE })
    // 建立人也改不了归属与类型（改归属等于把库里的物料送给别人）：明说原因；原样提交自己的归属不算改
    await expect(payload.update({ collection: 'material-libraries', id: libraryId, data: { owner: other.id }, user: owner, overrideAccess: false })).rejects.toMatchObject({ status: 403, message: LIBRARY_OWNER_IMMUTABLE })
    await expect(payload.update({ collection: 'material-libraries', id: libraryId, data: { kind: 'system' }, user: owner, overrideAccess: false })).rejects.toMatchObject({ status: 403, message: LIBRARY_OWNER_IMMUTABLE })
    await payload.update({ collection: 'material-libraries', id: libraryId, data: { owner: owner.id, kind: 'private', description: '改了说明' }, user: owner, overrideAccess: false })
    expect(await libraryRow(libraryId)).toMatchObject({ name: `我的物料 ${marker}`, kind: 'private', owner_id: String(owner.id) })
  })

  it('库里的物料跟着库隔开：别人读不到，建立人也写不进系统库；物料不能在库之间移动', async () => {
    const code = `${marker}-OWN-1`
    // 建立人往自己的库里新建物料（经访问控制）
    const created = await payload.create({ collection: 'materials', data: { materialCode: code, normalizedName: code, library: libraryId }, user: owner, overrideAccess: false })
    const materialId = String(created.id)
    expect((await materialRows(libraryId)).map((row) => row.id)).toEqual([materialId])
    // 参数的库跟着物料走
    const parameter = await payload.create({ collection: 'material-parameters', data: { material: materialId, resistance: '10kΩ' }, user: owner, overrideAccess: false })
    expect(String((await payload.findByID({ collection: 'material-parameters', id: parameter.id, depth: 0, overrideAccess: true })).library)).toBe(libraryId)

    // 另一个普通用户：查不到这只物料与它的参数，按 ID 读是 403
    const visible = await payload.find({ collection: 'materials', where: { materialCode: { equals: code } }, user: other, overrideAccess: false }).catch(() => null)
    expect(visible ? visible.totalDocs : 0).toBe(0)
    await expect(payload.findByID({ collection: 'materials', id: materialId, depth: 0, user: other, overrideAccess: false })).rejects.toMatchObject({ status: 404 })
    await expect(payload.findByID({ collection: 'material-parameters', id: parameter.id, depth: 0, user: other, overrideAccess: false })).rejects.toMatchObject({ status: 404 })

    // 建立人不带库新建：默认是系统库，而系统库不是他写得了的 → 403（原因点的是「物料：维护」）
    await expect(payload.create({ collection: 'materials', data: { materialCode: `${marker}-SYS-1`, normalizedName: `${marker}-SYS-1` }, user: owner, overrideAccess: false })).rejects.toMatchObject({
      status: 403,
      message: expect.stringContaining('物料：维护'),
    })
    await expect(
      payload.create({ collection: 'materials', data: { materialCode: `${marker}-SYS-2`, normalizedName: `${marker}-SYS-2`, library: SYSTEM_MATERIAL_LIBRARY_ID }, user: owner, overrideAccess: false }),
    ).rejects.toMatchObject(forbidden)
    // 改自己库里的物料可以
    await payload.update({ collection: 'materials', id: materialId, data: { category: '改过的类别' }, user: owner, overrideAccess: false })

    // 数据范围是「全部」、只有「物料库：自建维护」的角色：能往自己的库里手工建料（不看「物料：维护」），别人的私有库照样读不到
    const wide = await payload.create({
      collection: 'roles',
      data: { name: `范围全部的自建库 ${marker}`, code: `${marker}-wide`, permissions: ['libraries.own'], dataScope: 'all', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    roleIds.push(String(wide.id))
    const wideUser = await payload.create({
      collection: 'users',
      data: { email: `${marker}-wide@autobom.test`, password: PASSWORD, role: wide.id, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(wideUser.id))
    const wideAccount = await doc(String(wideUser.id))
    const wideLibrary = await createLibrary(payload, { user: wideAccount, name: `范围全部的库 ${marker}` })
    libraryIds.push(String(wideLibrary.id))
    const handMade = await payload.create({ collection: 'materials', data: { materialCode: `${marker}-WIDE-1`, normalizedName: `${marker}-WIDE-1`, library: wideLibrary.id }, user: wideAccount, overrideAccess: false })
    expect(String(handMade.id)).not.toBe('')
    expect((await listUsableLibraries(payload, wideAccount)).map((library) => String(library.id))).toContain(libraryId)

    // 物料不能在库之间移动（连系统调用也不行）：要放到另一个库里，在那个库里新建
    const second = await createLibrary(payload, { user: owner, name: `第二个库 ${marker}` })
    libraryIds.push(String(second.id))
    await expect(payload.update({ collection: 'materials', id: materialId, data: { library: second.id }, user: owner, overrideAccess: false })).rejects.toMatchObject({ status: 400 })
    await expect(payload.update({ collection: 'materials', id: materialId, data: { library: second.id }, overrideAccess: true })).rejects.toMatchObject({ status: 400 })
    expect((await materialRows(libraryId)).map((row) => row.id)).toEqual([materialId])
  })

  it('往私有库导入：保留工作簿自己的编码，修订号加一，任务记着库；别的账号看不到这个任务', async () => {
    const first = await importInto(libraryId)
    expect(first.stats).toMatchObject({ committed: 2, total: 2, invalid: 0, sha256: workbookHash, materialLibraryId: libraryId, codeMode: 'own' })

    // 编码是工作簿里的原编码，不换成 AB 编号，legacy_code 不写
    const imported = (await materialRows(libraryId)).filter((row) => /-C[12]$/.test(row.material_code))
    expect(imported.map((row) => [row.material_code, row.legacy_code, row.manufacturer_pn])).toEqual([
      [`${marker}-C1`, null, sharedPN],
      [`${marker}-C2`, null, `LIBPN2${stamp}`],
    ])
    privateMaterialId = imported[0]?.id ?? ''
    expect(privateMaterialId).not.toBe('')

    expect(await libraryRow(libraryId)).toMatchObject({ revision: 2, material_count: 3, content_hash: workbookHash, last_import_job_id: first.jobId })
    const job = await payload.findByID({ collection: 'import-jobs', id: first.jobId, depth: 0, overrideAccess: true })
    expect(job).toMatchObject({ status: 'completed', library: libraryId })
    expect(job.finalStats).toMatchObject({ materialLibraryId: libraryId, codeMode: 'own' })
    // 暂存记录也带着库
    const staged = await pool.query<{ library_id: string }>('SELECT library_id FROM staging_material_records WHERE import_job_id = $1::uuid', [first.jobId])
    expect(staged.rows.map((row) => row.library_id)).toEqual([libraryId, libraryId])
    // 任务只有建立人看得到：另一个普通用户列不出它
    const jobsVisibleToOther = await payload.find({ collection: 'import-jobs', where: { id: { equals: first.jobId } }, depth: 0, user: other, overrideAccess: false }).catch(() => null)
    expect(jobsVisibleToOther ? jobsVisibleToOther.totalDocs : 0).toBe(0)

    // 同一份文件再导一次：按编码更新，不多出物料；修订号再加一
    const second = await importInto(libraryId)
    expect(second.stats).toMatchObject({ committed: 2, materialLibraryId: libraryId, codeMode: 'own' })
    expect((await materialRows(libraryId)).filter((row) => /-C[12]$/.test(row.material_code))).toHaveLength(2)
    expect(await libraryRow(libraryId)).toMatchObject({ revision: 3, material_count: 3, last_import_job_id: second.jobId })
    // 系统库里没有这些物料：私有库的编码与系统库的 AB 编号互不相干
    expect((await materialRows(SYSTEM_MATERIAL_LIBRARY_ID)).filter((row) => row.material_code.includes(marker))).toEqual([])
  })

  it('一次匹配只在一个库里找，运行与 BOM 记下用的是哪个库的第几版', async () => {
    // 系统库里一只 PN 相同的物料（系统调用新建，默认落进系统库）
    const systemMaterial = await payload.create({ collection: 'materials', data: { materialCode: `ABLIB${Date.now()}`, normalizedName: sharedPN, manufacturerPN: sharedPN }, overrideAccess: true })
    systemMaterialId = String(systemMaterial.id)
    expect(String((await payload.findByID({ collection: 'materials', id: systemMaterialId, depth: 0, overrideAccess: true })).library)).toBe(SYSTEM_MATERIAL_LIBRARY_ID)

    // 对着私有库跑：候选是私有库里的那一只，运行记着这个库与它当时的修订号，BOM 也记下这次用的库
    const privateBom = await seedBom('private')
    const privateRun = await runDoc((await runMatchingForBomFile(payload, { bomFileId: privateBom, customerId, triggeredBy: String(owner.id), materialLibraryId: libraryId })).matchingRunId)
    expect(privateRun.candidateMaterialId).toBe(privateMaterialId)
    expect(String(privateRun.run.materialLibrary)).toBe(libraryId)
    expect((privateRun.run.stats as { materialLibrary?: unknown }).materialLibrary).toEqual({ id: libraryId, name: `我的物料 ${marker}`, kind: 'private', revision: 3 })
    expect(String((await payload.findByID({ collection: 'bom-files', id: privateBom, depth: 0, overrideAccess: true })).materialLibrary)).toBe(libraryId)
    // 不指定库再跑一次：沿用 BOM 上记的库（重跑的做法），候选还是私有库里的那一只
    expect((await runDoc((await runMatchingForBomFile(payload, { bomFileId: privateBom, customerId, triggeredBy: String(owner.id) })).matchingRunId)).candidateMaterialId).toBe(privateMaterialId)

    // 没选过库的 BOM：系统库，候选是系统库里的那一只
    const systemBom = await seedBom('system')
    const systemRun = await runDoc((await runMatchingForBomFile(payload, { bomFileId: systemBom, customerId, triggeredBy: String(owner.id) })).matchingRunId)
    expect(systemRun.candidateMaterialId).toBe(systemMaterialId)
    expect(String(systemRun.run.materialLibrary)).toBe(SYSTEM_MATERIAL_LIBRARY_ID)
    expect((systemRun.run.stats as { materialLibrary?: { kind?: string } }).materialLibrary?.kind).toBe('system')
    expect(String((await payload.findByID({ collection: 'bom-files', id: systemBom, depth: 0, overrideAccess: true })).materialLibrary ?? '')).toBe('')
  })

  it('库里的物料被匹配候选引用时不能删；系统库不能删；没被引用的库能删；同名与数量上限', async () => {
    await expect(deleteLibrary(payload, { user: owner, id: libraryId })).rejects.toMatchObject({ status: 422, message: LIBRARY_IN_USE })
    expect((await materialRows(libraryId)).length).toBeGreaterThanOrEqual(2)

    await expect(deleteLibrary(payload, { user: admin, id: SYSTEM_MATERIAL_LIBRARY_ID })).rejects.toMatchObject({ status: 422, message: LIBRARY_SYSTEM_DELETE })
    // 普通用户连系统库的归属核对都过不了：按「无权使用」回
    await expect(deleteLibrary(payload, { user: owner, id: SYSTEM_MATERIAL_LIBRARY_ID })).rejects.toMatchObject({ status: 403 })

    // 同名（同一个人）：服务与访问控制两条路都拦
    await expect(createLibrary(payload, { user: owner, name: `我的物料 ${marker}` })).rejects.toMatchObject({ status: 422, message: LIBRARY_NAME_DUPLICATE })
    await expect(payload.create({ collection: 'material-libraries', data: { name: `我的物料 ${marker}` } as never, user: owner, overrideAccess: false })).rejects.toMatchObject({ status: 422, message: LIBRARY_NAME_DUPLICATE })
    // 另一个人叫同一个名字不受影响
    const namesake = await createLibrary(payload, { user: other, name: `我的物料 ${marker}` })
    libraryIds.push(String(namesake.id))

    // 数量上限：每个账号 20 个
    expect(await ownLibraryCount()).toBe(3)
    for (let index = await ownLibraryCount(); index < MAX_LIBRARIES_PER_USER; index += 1) {
      libraryIds.push(String((await createLibrary(payload, { user: owner, name: `备用 ${index} ${marker}` })).id))
    }
    await expect(createLibrary(payload, { user: owner, name: `超出的 ${marker}` })).rejects.toMatchObject({ status: 422, message: LIBRARY_LIMIT_REACHED })

    // 没被引用的库删得掉（第二个库是空的）；删掉一个之后又能建
    const second = (await listUsableLibraries(payload, owner)).find((library) => library.name === `第二个库 ${marker}`)
    expect(second).toBeTruthy()
    expect(await deleteLibrary(payload, { user: owner, id: String(second?.id) })).toMatchObject({ name: `第二个库 ${marker}`, materials: 0 })
    expect(await libraryRow(String(second?.id))).toBeUndefined()
    const again = await createLibrary(payload, { user: owner, name: `超出的 ${marker}` })
    libraryIds.push(String(again.id))

    // 改名：建立人自己改得动，同名照样拦；改完列表按新名字显示
    await expect(renameLibrary(payload, { user: owner, id: String(again.id), name: `我的物料 ${marker}` })).rejects.toMatchObject({ status: 422, message: LIBRARY_NAME_DUPLICATE })
    expect(await renameLibrary(payload, { user: owner, id: String(again.id), name: `超出的库 ${marker}`, description: '改过说明' })).toMatchObject({ name: `超出的库 ${marker}`, description: '改过说明' })
    expect((await listUsableLibraries(payload, owner)).map((library) => library.name)).toContain(`超出的库 ${marker}`)
  })
  it('调用方指名一只物料的入口只认他用得了的库：手工绑定、使用记录、收藏、变更申请', async () => {
    // 两个普通用户都有这个客户的范围（能复核这份 BOM）。另一个人拿着建立人私有库里的物料 ID 与编码来指名：
    // 这些入口取物料时越过访问控制，按库判过之后对他来说等于不存在；建立人对自己库里的物料照常做得成
    for (const account of [owner, other]) {
      await payload.update({ collection: 'users', id: account.id, data: { accessibleCustomers: [customerId] } as never, overrideAccess: true })
    }
    owner = await doc(String(owner.id))
    other = await doc(String(other.id))
    const privateCode = `${marker}-C1`

    // 使用记录与收藏按访问控制取物料
    expect(await findReadableMaterial(payload, privateMaterialId, other)).toBeNull()
    expect(String((await findReadableMaterial(payload, privateMaterialId, owner))?.id)).toBe(privateMaterialId)
    await expect(setMaterialFavorite(payload, { user: other, materialId: privateMaterialId, favorite: true })).rejects.toThrow(FAVORITE_MATERIAL_MISSING)
    await expect(setMaterialFavorite(payload, { user: owner, materialId: privateMaterialId, favorite: true })).resolves.toEqual({ favorited: true })
    // 读不到的收藏不进清单：直接造一条另一个人指向这只物料的收藏（收藏时读得到、之后读不到的情形），清单里没有它
    await payload.create({ collection: 'material-favorites', data: { user: other.id, material: privateMaterialId }, overrideAccess: true, context: { favoriteInternalWrite: true } })
    expect((await listFavorites(payload, { user: other })).docs).toHaveLength(0)
    expect((await listFavorites(payload, { user: owner })).docs.map((row) => String(row.material.id))).toEqual([privateMaterialId])

    // 手工绑定：按 ID、按编码都指名不到别人库里的物料；系统库的物料按编码绑得上，建立人绑自己库里的物料也绑得上
    const bomFileId = await seedBom('bind')
    const rowId = (await pool.query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = $1::uuid', [bomFileId])).rows[0]?.id ?? ''
    expect(rowId).not.toBe('')
    // 这份 BOM 最近一次运行（手工绑定记在哪一次运行名下）
    const bindRun = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFileId, customer: customerId, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    runIds.push(String(bindRun.id))
    await expect(decideRow(payload, { rowId, user: other, decision: { action: 'manual_bind', materialId: privateMaterialId } })).rejects.toMatchObject({ status: 404, message: '物料不存在。' })
    await expect(decideRow(payload, { rowId, user: other, decision: { action: 'manual_bind', materialCode: privateCode } })).rejects.toMatchObject({ status: 404 })
    const systemCode = String((await findReadableMaterial(payload, systemMaterialId, other))?.materialCode ?? '')
    await expect(decideRow(payload, { rowId, user: other, decision: { action: 'manual_bind', materialCode: systemCode } })).resolves.toMatchObject({ rowStatus: 'confirmed' })
    await expect(decideRow(payload, { rowId, user: owner, decision: { action: 'manual_bind', materialId: privateMaterialId } })).resolves.toMatchObject({ rowStatus: 'confirmed' })

    // 变更申请只针对系统库：修改、合并（重复物料在私有库里）都提不出来；私有库里的编码不占系统库的编码
    const reason = 'int：按库隔开'
    await expect(
      createMaterialChangeRequest(payload, { requestType: 'update', targetMaterialId: privateMaterialId, proposedChanges: { normalizedName: `改名 ${marker}` }, reason, user: other }),
    ).rejects.toMatchObject({ status: 404, message: '目标物料不存在。' })
    await expect(
      createMaterialChangeRequest(payload, { requestType: 'merge', targetMaterialId: systemMaterialId, duplicateMaterialId: privateMaterialId, proposedChanges: {}, reason, user: other }),
    ).rejects.toMatchObject({ status: 404, message: '待合并的重复物料不存在。' })
    const created = await createMaterialChangeRequest(payload, { requestType: 'create', proposedChanges: { materialCode: privateCode, normalizedName: `新建 ${marker}` }, reason, user: other })
    expect(created.status).toBe('pending')
    // 绕过提交直接造一条指着私有库物料的待审批申请：审批时再拦一次，申请留在待审批
    const smuggled = await payload.create({
      collection: 'material-change-requests',
      data: { requestType: 'update', targetMaterial: privateMaterialId, proposedChanges: { normalizedName: `改名 ${marker}` }, reason, status: 'pending', requestedBy: owner.id },
      overrideAccess: true,
    })
    await expect(decideMaterialChangeRequest(payload, { id: String(smuggled.id), action: 'approve', user: admin })).rejects.toMatchObject({ status: 404, message: '目标物料不存在。' })
    expect((await payload.findByID({ collection: 'material-change-requests', id: smuggled.id, depth: 0, overrideAccess: true })).status).toBe('pending')
  })
})
