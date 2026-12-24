// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { Job } from 'bullmq'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import type { StoredFile, User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { deleteObject, putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { type AdminImportJobData, previewMaterialImport, processMaterialImport } from '@/modules/conversion'
import {
  EXPORT_HEADERS,
  LIBRARY_MEMBER_LIMIT,
  LIBRARY_MEMBER_MISSING,
  LIBRARY_MEMBER_OWNER,
  LIBRARY_NOT_ACCESSIBLE,
  LIBRARY_REVISION_CURRENT,
  LIBRARY_REVISION_MISSING,
  LIBRARY_SYSTEM_SHARE,
  SYSTEM_MATERIAL_LIBRARY_ID,
  createLibrary,
  deleteLibrary,
  exportLibraryWorkbook,
  listLibraryMembers,
  listLibraryRevisions,
  listLibraryViews,
  listUsableLibraries,
  removeLibraryMember,
  renameLibrary,
  resolveMaterialLibrary,
  restoreLibraryRevision,
  setLibraryMember,
} from '@/modules/materials'
import { roleId } from '../helpers/roles'

// 物料库的成员共享、修订历史与回滚、导入预览、导出（清单第 207 节，真实数据库）：
// 建立人把私有库按 viewer / importer / manager 共享给其他账号，各自能用它做什么；导入成功记一条修订（差异摘要），
// 回滚写成新的修订并把物料数据恢复成目标版（多出来的物料没被引用就删掉）；预览不写库；导出的工作簿列与导入一致。
// 用例造的数据按 ID 清；工作簿现场生成，编码带本用例的标记
type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

describe('物料库共享、修订与回滚', () => {
  const stamp = Date.now().toString(36).toUpperCase()
  const marker = `int-share-${stamp.toLowerCase()}`
  const pool = getDbPool()
  let payload: Payload
  let owner: Account
  let viewer: Account
  let importer: Account
  let manager: Account
  let outsider: Account
  let admin: Account
  let libraryId = ''
  const libraryIds: string[] = []
  const userIds: string[] = []
  const jobIds: string[] = []
  const storedObjectKeys: string[] = []
  let dir = ''
  let v1 = ''
  let v2 = ''
  let v3 = ''
  let revision2 = 0
  let revision3 = 0

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  const account = async (role: string) => {
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-${userIds.length + 1}@autobom.test`, password: PASSWORD, role, status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(user.id))
    return doc(String(user.id))
  }

  const writeWorkbook = async (file: string, rows: Array<[string, string, string, string, string, string?, string?]>) => {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('Materials')
    sheet.addRow(['MaterialCode', 'Name', 'ManufacturerPN', 'Package', 'Category', 'Resistance', 'Capacitance'])
    for (const row of rows) sheet.addRow(row)
    await book.xlsx.writeFile(file)
  }

  const importInto = async (library: string, file: string, by: Account) => {
    const filename = `${marker}-${path.basename(file)}-${Date.now()}.xlsx`
    const stored = await putObject({ type: 'materials', originalFilename: filename, buffer: await readFile(file), contentType: XLSX })
    storedObjectKeys.push(`${stored.bucket}/${stored.storageKey}`)
    const storedFile = (await ensureStoredFileRecord(payload, {
      storageKey: stored.storageKey,
      filename: stored.filename,
      originalFilename: filename,
      mimeType: XLSX,
      size: stored.size,
      sha256: stored.sha256,
      bucket: stored.bucket,
      uploadedBy: String(by.id),
      sourceType: 'materials',
    })) as StoredFile
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'material_import', sourceFile: storedFile.id, sourceHash: stored.sha256, status: 'queued', retryCount: 0, triggeredBy: by.id, library },
      overrideAccess: true,
    })
    jobIds.push(String(job.id))
    await processMaterialImport({
      data: { importJobId: String(job.id), storedFileId: storedFile.id, triggeredBy: String(by.id), libraryId: library },
      attemptsMade: 0,
    } as unknown as Job<AdminImportJobData>)
    return { jobId: String(job.id), sha256: stored.sha256 }
  }

  const materialsOf = async (library: string) =>
    (
      await pool.query<{ material_code: string; normalized_name: string; default_package: string | null; is_active: boolean }>(
        'SELECT material_code, normalized_name, default_package, is_active FROM materials WHERE library_id = $1::uuid ORDER BY material_code',
        [library],
      )
    ).rows

  const parameterOf = async (library: string, code: string) =>
    (
      await pool.query<{ resistance: string | null; capacitance: string | null; package: string | null }>(
        `SELECT p.resistance, p.capacitance, p.package FROM material_parameters p JOIN materials m ON m.id = p.material_id
          WHERE m.library_id = $1::uuid AND m.material_code = $2 ORDER BY p.id LIMIT 1`,
        [library, code],
      )
    ).rows[0]

  const revisionRow = async (library: string) =>
    (
      await pool.query<{ revision: number; material_count: number }>(
        'SELECT revision::int AS revision, material_count::int AS material_count FROM material_libraries WHERE id = $1::uuid',
        [library],
      )
    ).rows[0]

  beforeAll(async () => {
    payload = await getPayload({ config })
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-library-sharing-'))
    const codeA = `${marker}-A`
    const codeB = `${marker}-B`
    const codeC = `${marker}-C`
    v1 = path.join(dir, 'v1.xlsx')
    v2 = path.join(dir, 'v2.xlsx')
    v3 = path.join(dir, 'v3.xlsx')
    await writeWorkbook(v1, [
      [codeA, 'Resistor 10k 1%', `PN-${stamp}-A`, '0603', 'Resistor', '10kΩ'],
      [codeB, 'Capacitor 100nF 50V', `PN-${stamp}-B`, '0603', 'Capacitor', '', '100nF'],
    ])
    await writeWorkbook(v2, [
      [codeA, 'Resistor 10k 1% 0805', `PN-${stamp}-A2`, '0805', 'Resistor', '10kΩ'],
      [codeB, 'Capacitor 100nF 50V', `PN-${stamp}-B`, '0603', 'Capacitor', '', '100nF'],
      [codeC, 'Inductor 10uH', `PN-${stamp}-C`, '0805', 'Inductor'],
    ])
    await writeWorkbook(v3, [
      [codeA, 'Resistor 10k 1%', `PN-${stamp}-A`, '0603', 'Resistor', '10kΩ'],
      [codeB, 'Capacitor 100nF 50V', `PN-${stamp}-B`, '0603', 'Capacitor', '', '100nF'],
      [codeC, 'Inductor 10uH 2A', `PN-${stamp}-C2`, '0805', 'Inductor'],
    ])
    const userRole = await roleId(payload, 'user')
    owner = await account(userRole)
    viewer = await account(userRole)
    importer = await account(userRole)
    manager = await account(userRole)
    outsider = await account(userRole)
    admin = await account(await roleId(payload, 'admin'))
    const created = await createLibrary(payload, { user: owner, name: `共享用例 ${marker}`, description: 'int' })
    libraryId = String(created.id)
    libraryIds.push(libraryId)
  })

  afterAll(async () => {
    const materialIds = (
      await pool.query<{ id: string }>('SELECT id FROM materials WHERE library_id = ANY($1::uuid[])', [libraryIds])
    ).rows.map((row) => row.id)
    const targets = [...libraryIds, ...jobIds, ...userIds, ...materialIds].filter(Boolean)
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
    await pool.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobIds])
    await pool.query('DELETE FROM stored_files WHERE original_filename LIKE $1', [`${marker}%`])
    await pool.query('DELETE FROM material_favorites WHERE material_id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM material_parameters WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM material_aliases WHERE library_id = ANY($1::uuid[]) OR material_id = ANY($2::uuid[])', [libraryIds, materialIds])
    await pool.query('DELETE FROM material_library_members WHERE library_id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM material_library_revisions WHERE library_id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
    await pool.query('DELETE FROM material_libraries WHERE id = ANY($1::uuid[])', [libraryIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    for (const key of storedObjectKeys) {
      const separator = key.indexOf('/')
      await deleteObject(key.slice(0, separator), key.slice(separator + 1)).catch(() => undefined)
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  })

  it('成员共享：三种角色的权限、系统库不共享、建立人不能加为成员、移出即失效', async () => {
    // 未共享前：别人看不到、用不了
    expect((await listUsableLibraries(payload, outsider)).map((library) => String(library.id))).toEqual([SYSTEM_MATERIAL_LIBRARY_ID])
    await expect(resolveMaterialLibrary(payload, { user: outsider, libraryId })).rejects.toMatchObject({ status: 403, message: LIBRARY_NOT_ACCESSIBLE })

    // 系统库不能共享；建立人不用加为成员；角色只认三种；找不到账号
    await expect(setLibraryMember(payload, { user: owner, libraryId: SYSTEM_MATERIAL_LIBRARY_ID, userId: String(viewer.id), role: 'viewer' })).rejects.toMatchObject({
      status: 422,
      message: LIBRARY_SYSTEM_SHARE,
    })
    await expect(setLibraryMember(payload, { user: owner, libraryId, userId: String(owner.id), role: 'viewer' })).rejects.toMatchObject({
      status: 422,
      message: LIBRARY_MEMBER_OWNER,
    })
    await expect(setLibraryMember(payload, { user: owner, libraryId, userId: String(viewer.id), role: 'boss' })).rejects.toMatchObject({ status: 422 })
    await expect(setLibraryMember(payload, { user: owner, libraryId, email: `${marker}-nobody@autobom.test`, role: 'viewer' })).rejects.toMatchObject({ status: 422 })

    // 建立人按邮箱加成员（大小写不敏感）
    const addedViewer = await setLibraryMember(payload, { user: owner, libraryId, email: viewer.email.toUpperCase(), role: 'viewer' })
    expect(addedViewer).toMatchObject({ userId: String(viewer.id), email: viewer.email, role: 'viewer' })
    await setLibraryMember(payload, { user: owner, libraryId, userId: String(importer.id), role: 'importer' })
    await setLibraryMember(payload, { user: owner, libraryId, userId: String(manager.id), role: 'manager' })
    const members = await listLibraryMembers(payload, { user: owner, libraryId })
    expect(members.map((member) => [member.userId, member.role])).toEqual([
      [String(viewer.id), 'viewer'],
      [String(importer.id), 'importer'],
      [String(manager.id), 'manager'],
    ])
    // 能读这个库的成员也看得到成员清单
    expect((await listLibraryMembers(payload, { user: viewer, libraryId })).length).toBe(3)

    // 视图：共享来的库标着 sharedWithMe 与角色，能读、不能导入 / 改名 / 删除 / 管理成员 / 回滚
    const viewerView = (await listLibraryViews(payload, viewer)).find((view) => view.id === libraryId)
    expect(viewerView).toMatchObject({ role: 'viewer', sharedWithMe: true, canImport: false, canManage: false, canDelete: false, canManageMembers: false, canRestore: false })
    expect(viewerView?.ownerLabel).toBe(owner.email)
    const importView = (await listLibraryViews(payload, importer)).find((view) => view.id === libraryId)
    expect(importView).toMatchObject({ role: 'importer', sharedWithMe: true, canImport: true, canManage: false, canDelete: false, canManageMembers: false, canRestore: true })
    const managerView = (await listLibraryViews(payload, manager)).find((view) => view.id === libraryId)
    expect(managerView).toMatchObject({ role: 'manager', sharedWithMe: true, canImport: true, canManage: true, canDelete: false, canManageMembers: true, canRestore: true })
    const ownerView = (await listLibraryViews(payload, owner)).find((view) => view.id === libraryId)
    expect(ownerView).toMatchObject({ role: 'owner', sharedWithMe: false, canImport: true, canManage: true, canDelete: true, canManageMembers: true, canRestore: true })
    // 数据范围是「全部」的管理员看得到这个库（维护者）
    expect((await listLibraryViews(payload, admin)).find((view) => view.id === libraryId)?.role).toBe('maintainer')
    // 读得到库：能按 ID 取、使用它
    expect(String((await resolveMaterialLibrary(payload, { user: viewer, libraryId })).id)).toBe(libraryId)
    // 成员列表之外：viewer 不能管成员；manager 可以加成员，但不能删库
    await expect(setLibraryMember(payload, { user: viewer, libraryId, userId: String(outsider.id), role: 'viewer' })).rejects.toMatchObject({ status: 403 })
    await expect(deleteLibrary(payload, { user: manager, id: libraryId })).rejects.toMatchObject({ status: 403, message: LIBRARY_NOT_ACCESSIBLE })
    const renamed = await renameLibrary(payload, { user: manager, id: libraryId, description: '管理者改的说明' })
    expect(renamed.description).toBe('管理者改的说明')
    // manager 可以加成员、改角色、移出
    await setLibraryMember(payload, { user: manager, libraryId, userId: String(manager.id), role: 'importer' })
    expect((await listLibraryMembers(payload, { user: owner, libraryId })).find((member) => member.userId === String(manager.id))?.role).toBe('importer')
    await setLibraryMember(payload, { user: owner, libraryId, userId: String(manager.id), role: 'manager' })
    // 移出：不是成员的账号回 422；移出后立即不能再读、不能再匹配
    await expect(removeLibraryMember(payload, { user: owner, libraryId, userId: String(outsider.id) })).rejects.toMatchObject({
      status: 422,
      message: LIBRARY_MEMBER_MISSING,
    })
    await removeLibraryMember(payload, { user: owner, libraryId, userId: String(viewer.id) })
    expect((await listUsableLibraries(payload, viewer)).map((library) => String(library.id))).toEqual([SYSTEM_MATERIAL_LIBRARY_ID])
    await expect(resolveMaterialLibrary(payload, { user: viewer, libraryId })).rejects.toMatchObject({ status: 403, message: LIBRARY_NOT_ACCESSIBLE })
    // 重新加回来给后面的用例用
    await setLibraryMember(payload, { user: owner, libraryId, userId: String(viewer.id), role: 'viewer' })
    // 成员上限：50 个
    const limitLibrary = await createLibrary(payload, { user: owner, name: `上限用例 ${marker}`, description: '' })
    const limitId = String(limitLibrary.id)
    libraryIds.push(limitId)
    for (let index = 0; index < 50; index += 1) {
      const user = await account(await roleId(payload, 'user'))
      await pool.query(
        'INSERT INTO material_library_members (id, library_id, user_id, role, created_at, updated_at) VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::enum_material_library_members_role, now(), now())',
        [limitId, user.id, 'viewer'],
      )
    }
    const extra = await account(await roleId(payload, 'user'))
    await expect(setLibraryMember(payload, { user: owner, libraryId: limitId, userId: String(extra.id), role: 'viewer' })).rejects.toMatchObject({
      status: 422,
      message: LIBRARY_MEMBER_LIMIT,
    })
  }, 60_000)

  it('导入记修订、回滚写成新修订并恢复物料、预览与导出', async () => {
    // 第一次导入：修订号 1 → 2，记下这一版（新增 2 只）
    const first = await importInto(libraryId, v1, owner)
    revision2 = (await revisionRow(libraryId))?.revision ?? 0
    expect(revision2).toBe(2)
    let revisions = await listLibraryRevisions(payload, { user: owner, libraryId })
    expect(revisions.map((item) => item.revision)).toEqual([2])
    expect(revisions[0]).toMatchObject({ revision: 2, kind: 'import', restoredFrom: null, sourceHash: first.sha256, createdByLabel: owner.username || owner.email })
    expect(revisions[0]?.summary).toMatchObject({ total: 2, added: 2, changed: 0, unchanged: 0, removed: 0 })
    expect(revisions[0]?.summary?.changes.added.sort()).toEqual([`${marker}-A`, `${marker}-B`])
    // 共享来的成员也能看修订历史
    expect((await listLibraryRevisions(payload, { user: viewer, libraryId })).length).toBe(1)

    // 第二次导入：A 改了名称、料号与封装，B 没变，C 新增；没被引用的旧物料保留（导入不删）
    await importInto(libraryId, v2, owner)
    revision3 = (await revisionRow(libraryId))?.revision ?? 0
    expect(revision3).toBe(3)
    revisions = await listLibraryRevisions(payload, { user: owner, libraryId })
    expect(revisions.map((item) => item.revision)).toEqual([3, 2])
    const third = revisions[0]!
    expect(third.summary).toMatchObject({ total: 3, added: 1, changed: 1, unchanged: 1, removed: 0 })
    expect(third.summary?.changes.added).toEqual([`${marker}-C`])
    expect(third.summary?.changes.changed.map((item) => item.code)).toEqual([`${marker}-A`])
    expect(third.summary?.changes.changed[0]?.fields).toEqual(expect.arrayContaining(['defaultPackage', 'manufacturerPN', 'normalizedName']))
    expect((await materialsOf(libraryId)).map((row) => row.material_code)).toEqual([`${marker}-A`, `${marker}-B`, `${marker}-C`])
    expect((await materialsOf(libraryId)).find((row) => row.material_code === `${marker}-A`)?.default_package).toBe('0805')
    expect((await parameterOf(libraryId, `${marker}-A`))?.resistance).toContain('10k')
    const parameterBefore = await parameterOf(libraryId, `${marker}-A`)

    // 预览：把 v3 对着当前的库比（A 回到第 2 版的旧值，C 的料号与名称会变，B 不变），不写库
    const preview = await previewMaterialImport(payload, { user: owner, libraryId, file: new File([new Uint8Array(await readFile(v3))], 'v3.xlsx', { type: XLSX }) })
    expect(preview).toMatchObject({ total: 3, valid: 3, added: 0, changed: 2, unchanged: 1 })
    expect(preview.changes.changed.map((item) => item.code)).toEqual([`${marker}-A`, `${marker}-C`])
    // viewer 不能预览（没有导入权限）；importer 可以
    await expect(
      previewMaterialImport(payload, { user: viewer, libraryId, file: new File([new Uint8Array(await readFile(v3))], 'v3.xlsx', { type: XLSX }) }),
    ).rejects.toMatchObject({ status: 403 })
    expect((await previewMaterialImport(payload, { user: importer, libraryId, file: new File([new Uint8Array(await readFile(v3))], 'v3.xlsx', { type: XLSX }) })).changed).toBe(2)

    // 导出：列与导入用的物料表一致；读得到库的成员也能导出
    const exported = await exportLibraryWorkbook(payload, { user: viewer, libraryId })
    expect(exported.filename).toContain('-r3.xlsx')
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(exported.buffer as unknown as ArrayBuffer)
    const sheet = book.worksheets[0]!
    expect((sheet.getRow(1).values as unknown[]).slice(1)).toEqual([...EXPORT_HEADERS])
    const exportedCodes = [2, 3, 4].map((rowNo) => String(sheet.getRow(rowNo).getCell(1).value ?? ''))
    expect(exportedCodes).toEqual([`${marker}-A`, `${marker}-B`, `${marker}-C`])
    await expect(exportLibraryWorkbook(payload, { user: outsider, libraryId })).rejects.toMatchObject({ status: 403, message: LIBRARY_NOT_ACCESSIBLE })

    // 回滚：viewer 不行；已经是当前修订、没有的修订都不行
    await expect(restoreLibraryRevision(payload, { user: viewer, libraryId, revision: 2 })).rejects.toMatchObject({ status: 403 })
    await expect(restoreLibraryRevision(payload, { user: owner, libraryId, revision: 3 })).rejects.toMatchObject({
      status: 422,
      message: LIBRARY_REVISION_CURRENT,
    })
    await expect(restoreLibraryRevision(payload, { user: owner, libraryId, revision: 99 })).rejects.toMatchObject({
      status: 422,
      message: LIBRARY_REVISION_MISSING,
    })
    // owner 回滚到第 2 版：写成第 4 版（kind=restore），A 恢复成 0603，C 没被引用所以删掉
    const restored = await restoreLibraryRevision(payload, { user: owner, libraryId, revision: 2 })
    expect(restored).toMatchObject({ revision: 4, restoredFrom: 2 })
    expect(restored.summary).toMatchObject({ total: 2, added: 0, changed: 1, unchanged: 1, removed: 1, deactivated: 0 })
    expect(restored.summary.changes.removed).toEqual([`${marker}-C`])
    expect(restored.summary.changes.changed.map((item) => item.code)).toEqual([`${marker}-A`])
    expect((await revisionRow(libraryId))?.revision).toBe(4)
    expect((await revisionRow(libraryId))?.material_count).toBe(2)
    const afterRestore = await materialsOf(libraryId)
    expect(afterRestore.map((row) => row.material_code)).toEqual([`${marker}-A`, `${marker}-B`])
    expect(afterRestore.find((row) => row.material_code === `${marker}-A`)?.default_package).toBe('0603')
    expect(afterRestore.find((row) => row.material_code === `${marker}-A`)?.normalized_name).toBe('Resistor 10k 1%')
    expect(await parameterOf(libraryId, `${marker}-A`)).toEqual({ ...parameterBefore, package: '0603' })
    expect((await parameterOf(libraryId, `${marker}-B`))?.capacitance).toContain('100nF')
    revisions = await listLibraryRevisions(payload, { user: owner, libraryId })
    expect(revisions.map((item) => [item.revision, item.kind, item.restoredFrom])).toEqual([
      [4, 'restore', 2],
      [3, 'import', null],
      [2, 'import', null],
    ])
    // importer / manager 也能回滚（回到第 3 版，再回第 2 版）
    const back = await restoreLibraryRevision(payload, { user: importer, libraryId, revision: 3 })
    expect(back).toMatchObject({ revision: 5, restoredFrom: 3 })
    expect((await materialsOf(libraryId)).find((row) => row.material_code === `${marker}-C`)?.is_active).toBe(true)
    const backAgain = await restoreLibraryRevision(payload, { user: manager, libraryId, revision: 4 })
    expect(backAgain).toMatchObject({ revision: 6, restoredFrom: 4 })
    expect((await materialsOf(libraryId)).map((row) => row.material_code)).toEqual([`${marker}-A`, `${marker}-B`])
  }, 90_000)
})
