import type { CollectionConfig } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'
import { assertRuleVersionEditable } from '@/modules/matching'

import { ruleInDraftVersion } from '../services/ruleLock'
import { applyOperatorRules } from '../services/regex/operatorRules'
import { assertUsablePattern } from '../services/regex/validate'

import { L, N } from '@/lib/payload/labels'

export const RegexPatterns: CollectionConfig = {
  slug: 'regex-patterns',
  labels: N('正则算子库', 'Regex operator', 'Regex Operators'),
  // 各版本的算子混在一起时，最近改过的排前面比按创建时间排有用（存量数据都是同一批导入的）
  defaultSort: '-updatedAt',
  admin: {
    defaultColumns: ['name', 'enabled', 'extractType', 'ruleVersion', 'priority', 'updatedAt'],
    listSearchableFields: ['name', 'pattern'],
    useAsTitle: 'name',
    group: L('规则', 'Rules'),
    // 列表可以按规则版本分组：每个版本一张表（Payload 的实验特性，选过一次会按用户记住）
    groupBy: true,
    components: {
      // 列表上方：按版本筛选、锁定版本的提示与「复制为新草稿」、整版测试台
      beforeList: ['/components/admin/RegexToolbar#RegexToolbar'],
      edit: {
        // 编辑页顶部：所属版本是草稿还是已锁定
        beforeDocumentControls: ['/components/admin/RegexVersionNotice#RegexVersionNotice'],
      },
    },
  },
  access: {
    create: allow('rules.write'),
    read: allow('rules.read'),
    // 只有草稿版本里的算子可改可删：已发布、已归档的版本在后台直接显示为只读
    update: ruleInDraftVersion('regex-patterns'),
    delete: ruleInDraftVersion('regex-patterns'),
  },
  fields: [
    {
      name: 'ruleVersion',
      label: L('规则版本', 'Rule version'),
      type: 'relationship',
      relationTo: 'rule-versions',
      required: true,
      index: true,
      admin: {
        description: L('算子所属的规则版本，创建后不可更改；只有草稿版本里的算子可以修改', 'The rule version this operator belongs to. It cannot be changed after creation, and only operators in a draft version can be edited'),
      },
    },
    { name: 'name', label: L('算子名称', 'Operator name'), type: 'text', required: true, index: true },
    {
      name: 'pattern',
      label: L('正则表达式', 'Regex pattern'),
      type: 'text',
      required: true,
      admin: {
        // 输入框下方内嵌测试台：贴几行样本即时看到命中与提取值
        components: { afterInput: ['/components/admin/RegexTestBench#RegexTestBench'] },
      },
    },
    {
      name: 'flags',
      label: L('Flags', 'Flags'),
      type: 'text',
      defaultValue: 'i',
      admin: {
        description: L('可用 d g i m s u v y 的组合，留空按 i', 'Any combination of d g i m s u v y; defaults to i'),
      },
    },
    {
      name: 'targetField',
      label: L('目标字段', 'Target field'),
      type: 'text',
      required: true,
      // 跟随算子名称，由集合钩子维护，不单独录入
      admin: { hidden: true },
    },
    {
      name: 'extractType',
      label: L('提取类型', 'Extract type'),
      type: 'text',
      required: true,
      // 不属于具体参数的算子就填 regex（通用正则），新建时先给出这个值
      defaultValue: 'regex',
      admin: {
        description: L(
          '提取值归到哪一类参数：容量、电压、阻值等；不属于具体参数的算子填 regex（通用正则）',
          'Which kind of parameter the extracted value belongs to: capacitance, voltage, resistance and so on. Use regex for operators that are not tied to one parameter',
        ),
        components: { Cell: '/components/admin/RegexCells#ExtractTypeCell' },
      },
    },
    {
      name: 'priority',
      label: L('优先级', 'Priority'),
      type: 'number',
      defaultValue: 100,
      index: true,
      admin: {
        description: L('数值大的先尝试', 'Operators with a higher number are tried first'),
      },
    },
    {
      name: 'enabled',
      label: L('启用', 'Enabled'),
      type: 'checkbox',
      defaultValue: true,
      index: true,
      // 列表里是一个可以直接点的开关
      admin: { components: { Cell: '/components/admin/ToggleCell#EnabledToggleCell' } },
    },
  ],
  hooks: {
    // 录入规则：版本不可改、目标字段跟随名称、同版本内同算子同表达式只留一条
    beforeValidate: [applyOperatorRules],
    beforeChange: [
      async ({ data, originalDoc, req, operation, context }) => {
        if (originalDoc?.ruleVersion) await assertRuleVersionEditable(req.payload, originalDoc.ruleVersion, req)
        await assertRuleVersionEditable(req.payload, data.ruleVersion || originalDoc?.ruleVersion, req)
        // 新建或改动了正则本体时做编译与回溯实测；仅切换启用状态、调优先级不受影响。
        // 合并/复制草稿是在复制库里已有的算子，调用方用 context.skipPatternCheck 跳过重复实测
        const patternChanged = operation === 'create' || data.pattern !== undefined || data.flags !== undefined
        if (patternChanged && (context as { skipPatternCheck?: unknown } | undefined)?.skipPatternCheck !== true) {
          await assertUsablePattern({
            name: data.name ?? originalDoc?.name,
            pattern: data.pattern ?? originalDoc?.pattern,
            flags: data.flags ?? originalDoc?.flags,
          })
        }
        return data
      },
    ],
    beforeDelete: [async ({ id, req }) => {
      const rule = await req.payload.findByID({ collection: 'regex-patterns', id: String(id), overrideAccess: true })
      await assertRuleVersionEditable(req.payload, rule.ruleVersion, req)
    }],
    afterChange: [auditAfterChange('rules', 'regex-patterns')],
    afterDelete: [auditAfterDelete('rules', 'regex-patterns')],
  },
}
