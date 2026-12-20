import type { CollectionConfig, Where } from 'payload'

import { accessibleCustomerIds, can, seesEverything, type Actor } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 焊接板（清单第 194 节，BOM焊接）：谁能看与对比记录（compare-sessions）同一条规则——
// 有「BOM焊接：查看」权限点的人按数据范围看：范围「全部」的都看得到；按客户的看得到自己客户名下的；
// 没有客户归属的板子只有建立人自己看得到（范围「全部」的例外）。服务里按单条判断用 canSeeBoard，
// 集合的读取访问用 boardRecordAccess，两处是同一条规则
export type BoardRecordRef = { customer?: unknown; createdBy?: unknown }

const relationId = (value: unknown): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

export const canSeeBoard = (user: Actor, record: BoardRecordRef): boolean => {
  if (!user || !can(user, 'solder.read')) return false
  if (seesEverything(user)) return true
  const customerId = relationId(record.customer)
  if (customerId && accessibleCustomerIds(user).includes(customerId)) return true
  return user.id !== undefined && relationId(record.createdBy) === String(user.id)
}

export const boardRecordAccess = ({ req }: { req: { user?: Actor } }): Where | boolean => {
  const user = req.user
  if (!user || !can(user, 'solder.read')) return false
  if (seesEverything(user)) return true
  const clauses: Where[] = []
  if (user.id !== undefined) clauses.push({ createdBy: { equals: user.id } })
  const customers = accessibleCustomerIds(user)
  if (customers.length > 0) clauses.push({ customer: { in: customers } })
  if (clauses.length === 0) return false
  return clauses.length === 1 ? clauses[0] : { or: clauses }
}

// 焊接板：一份贴装坐标（可顶底各一份）加可选的 BOM 表与板框，或一个 ibom 导出网页，拼成一份可交互的
// 焊接辅助视图。pcbdata 不进数据库行——原始文件与归一化后的 pcbdata JSON 都进对象存储（stored-files 登记），
// 记录里只留指针与统计；列表与详情接口不回 pcbdata。写入经 modules/solder/services/boards.ts，
// REST 与后台表单只读（创建与删除也经服务：那里做权限点与归属判断）
export const SolderBoards: CollectionConfig = {
  slug: 'solder-boards',
  labels: N('焊接板', 'Solder board', 'Solder boards'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'title',
    group: L('转化', 'Conversion'),
    listSearchableFields: ['title'],
    defaultColumns: ['title', 'source', 'componentCount', 'topCount', 'bottomCount', 'customer', 'createdBy', 'createdAt'],
  },
  access: {
    read: boardRecordAccess,
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'title', label: L('标题', 'Title'), type: 'text', required: true },
    {
      name: 'source',
      label: L('来源', 'Source'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('贴装坐标 + BOM 表', 'Pick and place + BOM'), value: 'pick-place+bom' },
        { label: L('贴装坐标', 'Pick and place'), value: 'pick-place' },
        { label: L('ibom 导出网页', 'ibom export page'), value: 'ibom' },
      ],
    },
    { name: 'customer', label: L('客户', 'Customer'), type: 'relationship', relationTo: 'customers', index: true },
    { name: 'componentCount', label: L('元件数', 'Components'), type: 'number', defaultValue: 0 },
    { name: 'topCount', label: L('顶面元件数', 'Top side'), type: 'number', defaultValue: 0 },
    { name: 'bottomCount', label: L('底面元件数', 'Bottom side'), type: 'number', defaultValue: 0 },
    { name: 'groupCount', label: L('分组数', 'Groups'), type: 'number', defaultValue: 0 },
    { name: 'bboxMinX', label: L('板框左缘', 'Outline left'), type: 'number', required: true },
    { name: 'bboxMinY', label: L('板框下缘', 'Outline bottom'), type: 'number', required: true },
    { name: 'bboxMaxX', label: L('板框右缘', 'Outline right'), type: 'number', required: true },
    { name: 'bboxMaxY', label: L('板框上缘', 'Outline top'), type: 'number', required: true },
    // pcbdata JSON 的指针（对象存储经 stored-files 登记）
    { name: 'pcbdataFile', label: L('pcbdata 文件', 'pcbdata file'), type: 'relationship', relationTo: 'stored-files' },
    // 原始上传文件（贴装坐标、BOM 表、板框、ibom 网页）的指针：可追溯口径——能从记录回到当时的文件
    { name: 'inputFiles', label: L('原始文件', 'Input files'), type: 'relationship', relationTo: 'stored-files', hasMany: true },
    // pcbdata 结构版本（packages/importers 的 PCBDATA_FORMAT_VERSION）：口径升级时读取方按它判断
    { name: 'formatVersion', label: L('数据格式版本', 'Data format version'), type: 'number', defaultValue: 1 },
    { name: 'warnings', label: L('解析提示', 'Parse warnings'), type: 'json' },
    { name: 'createdBy', label: L('建立人', 'Created by'), type: 'relationship', relationTo: 'users', required: true, index: true },
  ],
}
