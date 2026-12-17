import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'
import { assertRuleVersionEditable } from '@/modules/matching'

import { ruleInDraftVersion } from '../services/ruleLock'

import { L, N } from '@/lib/payload/labels'

export const PackageRules: CollectionConfig = {
  slug: 'package-rules',
  labels: N('封装规则', 'Package rule', 'Package Rules'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['ruleVersion', 'normalizedPackage', 'enabled', 'priority', 'updatedAt'],
    listSearchableFields: ['normalizedPackage'],
    useAsTitle: 'normalizedPackage',
    group: L('规则', 'Rules'),
  },
  access: {
    create: allow('rules.write'),
    read: allow('rules.read'),
    // 只有草稿版本里的规则可改可删：已发布、已归档的版本在后台直接显示为只读
    update: ruleInDraftVersion('package-rules'),
    delete: ruleInDraftVersion('package-rules'),
  },
  fields: [
    { name: 'ruleVersion', label: L('规则版本', 'Rule version'), type: 'relationship', relationTo: 'rule-versions', required: true, index: true },
    { name: 'normalizedPackage', label: L('标准封装', 'Standard package'), type: 'text', required: true, index: true },
    {
      name: 'aliases',
      label: L('别名', 'Aliases'),
      type: 'array',
      // 数组字段的「添加 X」按钮用的是单复数标签；不显式给出时 Payload 会按字段名 aliases 推出英文的 Alias
      labels: { singular: L('别名', 'Alias'), plural: L('别名', 'Aliases') },
      fields: [{ name: 'value', label: L('别名', 'Alias'), type: 'text', required: true }],
    },
    { name: 'dimensions', label: L('尺寸信息', 'Dimensions'), type: 'json' },
    { name: 'priority', label: L('优先级', 'Priority'), type: 'number', defaultValue: 100, index: true },
    {
      name: 'enabled',
      label: L('启用', 'Enabled'),
      type: 'checkbox',
      defaultValue: true,
      index: true,
      admin: { components: { Cell: '/components/admin/ToggleCell#EnabledToggleCell' } },
    },
  ],
  hooks: {
    beforeChange: [async ({ data, originalDoc, req }) => {
      if (originalDoc?.ruleVersion) await assertRuleVersionEditable(req.payload, originalDoc.ruleVersion, req)
      await assertRuleVersionEditable(req.payload, data.ruleVersion || originalDoc?.ruleVersion, req)
      return data
    }],
    beforeDelete: [async ({ id, req }) => {
      const rule = await req.payload.findByID({ collection: 'package-rules', id: String(id), overrideAccess: true })
      await assertRuleVersionEditable(req.payload, rule.ruleVersion, req)
    }],
    afterChange: [auditAfterChange('rules', 'package-rules')],
    afterDelete: [auditAfterDelete('rules', 'package-rules')],
  },
}
