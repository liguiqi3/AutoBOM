import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 物料库的修订历史（清单第 207 节）：每成功导入一次、每回滚一次各记一条——修订号、来源文件与哈希、那一版的完整快照与
// 相对上一版的差异摘要（新增 / 修改 / 无变化 / 移出）。快照只在服务里读写（services/libraryRevisions.ts），不对外返回；
// 回滚是拿目标修订的快照写成新的一个修订（不删历史）。后台里只用来查看
export const MaterialLibraryRevisions: CollectionConfig = {
  slug: 'material-library-revisions',
  labels: N('物料库修订', 'Material library revision', 'Material library revisions'),
  defaultSort: '-revision',
  admin: {
    useAsTitle: 'revision',
    group: L('主数据', 'Master data'),
    defaultColumns: ['library', 'revision', 'kind', 'sourceFilename', 'createdBy', 'createdAt'],
  },
  indexes: [{ fields: ['library', 'revision'], unique: true }],
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'library', label: L('物料库', 'Material library'), type: 'relationship', relationTo: 'material-libraries', required: true, index: true },
    { name: 'revision', label: L('修订号', 'Revision'), type: 'number', required: true, index: true },
    {
      name: 'kind',
      label: L('来源', 'Kind'),
      type: 'select',
      required: true,
      defaultValue: 'import',
      options: [
        { label: L('导入', 'Import'), value: 'import' },
        { label: L('回滚', 'Restore'), value: 'restore' },
      ],
    },
    { name: 'restoredFrom', label: L('回滚到', 'Restored from'), type: 'number' },
    { name: 'importJob', label: L('导入任务', 'Import job'), type: 'relationship', relationTo: 'import-jobs' },
    { name: 'sourceHash', label: L('文件哈希', 'File hash'), type: 'text' },
    { name: 'sourceFilename', label: L('文件名', 'File name'), type: 'text' },
    { name: 'summary', label: L('差异摘要', 'Diff summary'), type: 'json' },
    { name: 'snapshot', label: L('快照', 'Snapshot'), type: 'json', admin: { hidden: true } },
    { name: 'createdBy', label: L('操作人', 'Created by'), type: 'relationship', relationTo: 'users', index: true },
  ],
}
