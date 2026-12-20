import { describe, expect, it } from 'vitest'

import { storedFileViewOf, type ApiFileBomReference, type ApiFileSessionReference } from './apiFileLibrary'

// 文件库开放接口的视图拼装（清单第 194 节）：kind 与引用状态都从调用者看得见的引用算出来，纯函数直接单测

const file = (patch: Partial<Parameters<typeof storedFileViewOf>[0]> = {}) => ({
  id: 'f-1',
  filename: 'stored-bom.xlsx',
  originalFilename: '原始 BOM.xlsx',
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  size: 1024,
  sha256: 'a'.repeat(64),
  createdAt: '2026-12-19T08:00:00.000Z',
  ...patch,
})

const bomRef = (patch: Partial<ApiFileBomReference> = {}): ApiFileBomReference => ({
  id: 'bom-1',
  versionLabel: '主板 V1',
  customerId: 'c-1',
  customerName: '示例客户',
  ...patch,
})

const sessionRef = (patch: Partial<ApiFileSessionReference> = {}): ApiFileSessionReference => ({
  id: 's-1',
  title: 'a.xlsx ↔ b.xlsx',
  side: 'left',
  kind: 'files',
  status: 'open',
  ...patch,
})

describe('文件库清单的视图', () => {
  it('有 BOM 引用的是 bom：客户与客户名取第一份引用它的 BOM，状态是 referenced', () => {
    const view = storedFileViewOf(file(), { boms: [bomRef(), bomRef({ id: 'bom-2', customerId: 'c-2' })], compareSessions: [sessionRef()] }, false)
    expect(view.kind).toBe('bom')
    expect(view.status).toBe('referenced')
    expect(view.customerId).toBe('c-1')
    expect(view.customerName).toBe('示例客户')
    expect(view.references.boms).toHaveLength(2)
    expect(view.references.compareSessions).toHaveLength(1)
  })

  it('只有对比记录引用的是 compare：客户为空（两个上传文件的记录不挂客户）', () => {
    const view = storedFileViewOf(file(), { boms: [], compareSessions: [sessionRef({ side: 'right' })] }, true)
    expect(view.kind).toBe('compare')
    expect(view.status).toBe('referenced')
    expect(view.customerId).toBe('')
    expect(view.customerName).toBe('')
    expect(view.references.compareSessions[0]).toMatchObject({ id: 's-1', side: 'right' })
  })

  it('没有引用的是自己上传的原始 BOM 文件：kind 是 bom、状态是 unreferenced（删除接口放行）', () => {
    const view = storedFileViewOf(file(), { boms: [], compareSessions: [] }, true)
    expect(view.kind).toBe('bom')
    expect(view.status).toBe('unreferenced')
    expect(view.uploadedBySelf).toBe(true)
  })

  it('文件名优先用原始文件名；MIME 没登记时按 application/octet-stream 回', () => {
    // 登记了原始文件名时用它，不用存储文件名
    expect(storedFileViewOf(file(), { boms: [], compareSessions: [] }, false).filename).toBe('原始 BOM.xlsx')
    // 没有原始文件名时退回存储文件名
    const view = storedFileViewOf(file({ mimeType: null, originalFilename: '' }), { boms: [], compareSessions: [] }, false)
    expect(view.filename).toBe('stored-bom.xlsx')
    expect(view.mimeType).toBe('application/octet-stream')
    expect(view.size).toBe(1024)
    expect(view.sha256).toBe('a'.repeat(64))
    expect(view.uploadedAt).toBe('2026-12-19T08:00:00.000Z')
  })
})
