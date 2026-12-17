import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'
import { assertRuleVersionEditable } from '@/modules/matching'

import { ruleInDraftVersion } from '../services/ruleLock'

import { L, N } from '@/lib/payload/labels'

export const ClassificationRules: CollectionConfig = {
  slug: 'classification-rules',
  labels: N('分类规则', 'Classification rule', 'Classification Rules'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['ruleVersion', 'name', 'enabled', 'priority', 'updatedAt'],
    listSearchableFields: ['name'],
    useAsTitle: 'name',
    group: L('规则', 'Rules'),
  },
  access: {
    create: allow('rules.write'),
    read: allow('rules.read'),
    // 只有草稿版本里的规则可改可删：已发布、已归档的版本在后台直接显示为只读
    update: ruleInDraftVersion('classification-rules'),
    delete: ruleInDraftVersion('classification-rules'),
  },
  fields: [
    { name: 'ruleVersion', label: L('规则版本', 'Rule version'), type: 'relationship', relationTo: 'rule-versions', required: true, index: true },
    { name: 'name', label: L('规则名称', 'Rule name'), type: 'text', required: true, index: true },
    { name: 'priority', label: L('优先级', 'Priority'), type: 'number', defaultValue: 100, index: true },
    { name: 'conditions', label: L('条件', 'Conditions'), type: 'json', required: true },
    { name: 'outputs', label: L('输出', 'Outputs'), type: 'json', required: true },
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
      const rule = await req.payload.findByID({ collection: 'classification-rules', id: String(id), overrideAccess: true })
      await assertRuleVersionEditable(req.payload, rule.ruleVersion, req)
    }],
    afterChange: [auditAfterChange('rules', 'classification-rules')],
    afterDelete: [auditAfterDelete('rules', 'classification-rules')],
  },
}
