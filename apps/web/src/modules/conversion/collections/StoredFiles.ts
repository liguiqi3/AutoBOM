import type { CollectionConfig } from 'payload'

import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'

import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const StoredFiles: CollectionConfig = {
  slug: 'stored-files',
  labels: N('已存文件', 'Stored file', 'Stored Files'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['originalFilename', 'sha256'],
    useAsTitle: 'originalFilename',
    group: L('系统', 'System'),
    defaultColumns: ['originalFilename', 'sourceType', 'sha256', 'size', 'createdAt'],
  },
  access: {
    create: allow('bom.import', 'jobs.import'),
    read: allow('files.read'),
    // 文件随上传与数据导入产生；修改与删除是数据维护
    update: allow('data.maintain'),
    delete: allow('data.maintain'),
  },
  fields: [
    { name: 'filename', label: L('存储文件名', 'Stored filename'), type: 'text', required: true },
    { name: 'originalFilename', label: L('原文件名', 'Original filename'), type: 'text', required: true, index: true },
    { name: 'mimeType', label: L('MIME', 'MIME'), type: 'text' },
    { name: 'size', label: L('大小', 'Size'), type: 'number', required: true },
    { name: 'sha256', label: L('SHA-256', 'SHA-256'), type: 'text', required: true, index: true },
    { name: 'storageKey', label: L('对象存储 Key', 'Storage key'), type: 'text', required: true, unique: true },
    { name: 'bucket', label: L('Bucket', 'Bucket'), type: 'text', required: true },
    { name: 'uploadedBy', label: L('上传人', 'Uploaded by'), type: 'relationship', relationTo: 'users' },
    {
      name: 'sourceType',
      label: L('来源类型', 'Source type'),
      type: 'select',
      required: true,
      defaultValue: 'bom',
      options: [
        { label: L('BOM', 'BOM'), value: 'bom' },
        { label: L('物料库', 'Material library'), value: 'materials' },
        { label: L('真值表', 'Truth table'), value: 'truth' },
        { label: L('规则库', 'Rule library'), value: 'rules' },
        { label: L('导出文件', 'Export file'), value: 'export' },
        { label: L('价格数据', 'Price data'), value: 'prices' },
        // 客户列表导入（v2.35.0）：上传的客户表工作簿
        { label: L('客户列表', 'Customer list'), value: 'customers' },
        // 用户头像（资料这一轮）：每个账号至多一份 384×384 的方形正本，换头像清旧记录；指针在 users.avatarStoredFile
        { label: L('用户头像', 'User avatar'), value: 'avatar' },
      ],
      index: true,
    },
  ],
  hooks: {
    // 两个上传文件的对比记录引用着左右两个文件（清单第 191 节）：记录只追加、不能删，文件也就不能删
    beforeDelete: [requireNoDependents([
      { collection: 'bom-files', field: 'file', label: DEPENDENT_LABELS.bom },
      { collection: 'compare-sessions', field: 'leftFile', label: DEPENDENT_LABELS.compareRecords },
      { collection: 'compare-sessions', field: 'rightFile', label: DEPENDENT_LABELS.compareRecords },
    ])],
  },
}
