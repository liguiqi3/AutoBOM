import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

// 发布前仿真的逐行差异（清单第 139 节）：列两个版本结果不一样的行——基线有命中而草稿没有（丢失命中）、
// 首选的物料换了（首选变化）、原来没有命中现在有了（新增命中）、首选没换但分数变了（分值变化）。
// 第 140 节起还有第五类：拿真值表核对、对不上的行（真值表对得上这一行的位号，而任一边的首选与真值表说的对不上），
// 这类行多一格「真值表」记着命中的真值记录说了什么，两边各自在哪一点上对不上写在「基线」「草稿」两格里。
// 由 Worker 整批写入，不开放修改；每份仿真记录每一类最多留最严重的一批（见 services/simulations 的上限），各类的准确行数在记录上。
// 行号是一个链接：打开 BOM 详情并定位到这一行
export const RuleSimulationRows: CollectionConfig = {
  slug: 'rule-simulation-rows',
  labels: N('仿真逐行差异', 'Simulation row diff', 'Simulation row diffs'),
  defaultSort: 'rowNo',
  admin: {
    useAsTitle: 'refdes',
    group: L('规则', 'Rules'),
    defaultColumns: ['simulation', 'bomFile', 'rowNo', 'refdes', 'kind', 'truth', 'baseline', 'candidate'],
  },
  access: {
    create: () => false,
    read: allow('rules.publish'),
    update: () => false,
    delete: allow('rules.publish'),
  },
  fields: [
    { name: 'simulation', label: L('仿真记录', 'Simulation run'), type: 'relationship', relationTo: 'rule-simulations', required: true, index: true },
    { name: 'bomFile', label: L('BOM 文件', 'BOM file'), type: 'relationship', relationTo: 'bom-files', index: true },
    // 行本身的 ID：从这一行点回 BOM 详情时定位用。行之后被删了也不影响这条差异
    { name: 'bomRowId', label: L('BOM 行 ID', 'BOM row ID'), type: 'text', admin: { hidden: true } },
    {
      name: 'rowNo',
      label: L('行号', 'Row'),
      type: 'number',
      required: true,
      admin: { components: { Cell: '/components/admin/SimulationRowCell#SimulationRowCell' } },
    },
    { name: 'refdes', label: L('位号', 'Refdes'), type: 'text' },
    { name: 'description', label: L('描述', 'Description'), type: 'textarea' },
    {
      name: 'kind',
      label: L('差异类型', 'Difference kind'),
      type: 'select',
      required: true,
      options: [
        { label: L('丢失命中', 'Lost hit'), value: 'lost' },
        { label: L('首选变化', 'Top pick changed'), value: 'changed' },
        { label: L('新增命中', 'Gained hit'), value: 'gained' },
        { label: L('分值变化', 'Score change'), value: 'score_changed' },
        { label: L('与真值表对不上', 'Truth-table mismatch'), value: 'truth_mismatch' },
      ],
      index: true,
    },
    { name: 'scoreDelta', label: L('分值变化', 'Score change'), type: 'number' },
    // 两个版本下这一行的首选：物料、分数、来源、置信，没有命中时是未匹配原因；
    // 与真值表对不上的行里，另外记着这一边在哪一点上对不上（truthKind）与是不是核对不了（truthUncertain）
    {
      name: 'baseline',
      label: L('基线', 'Baseline'),
      type: 'json',
      admin: { components: { Cell: '/components/admin/SimulationSideCell#SimulationSideCell' } },
    },
    {
      name: 'candidate',
      label: L('草稿', 'Draft'),
      type: 'json',
      admin: { components: { Cell: '/components/admin/SimulationSideCell#SimulationSideCell' } },
    },
    // 与真值表对不上的行命中的真值记录说了什么（类别、期望物料）；差异行上是空的
    {
      name: 'truth',
      label: L('真值表', 'Truth table'),
      type: 'json',
      admin: { components: { Cell: '/components/admin/SimulationTruthCell#SimulationTruthCell' } },
    },
  ],
}
