import { can, seesEverything } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT, type T } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { EXPORT_TEMPLATE_PRESETS, presetTemplate, type ExportTemplateInput } from '@/modules/bom'

import { ExportTemplateEditor } from '../ExportTemplateEditor'

export const dynamic = 'force-dynamic'

// 空白模板的起点内容按界面语言给（模板名、工作表名、默认表头与默认值）：
// 它们是用户接下来要改的起点，不是存下来的固定数据；与编辑器里「新增工作表」给的三列一致
const blankTemplate = (t: T): ExportTemplateInput => ({
  name: t('et.blank.name'),
  code: '',
  customerId: null,
  description: '',
  isDefault: false,
  status: 'active',
  fileNamePattern: '{bomName}_{template}_{date}',
  includeLegacySheet: false,
  includeReviewSheet: true,
  sheets: [
    {
      id: 'main',
      name: t('et.blank.sheetName'),
      rowMode: 'one_per_row',
      excludeStatuses: ['ignored'],
      sortBy: 'rowNo',
      freezeHeader: true,
      autoFilter: true,
      zebraStripes: true,
      columns: [
        { id: 'c1', header: t('field.rowNo'), source: 'row.rowNo', width: 8, align: 'center' },
        { id: 'c2', header: t('field.refdes'), source: 'row.refdes', width: 20 },
        { id: 'c3', header: t('field.qty'), source: 'row.qty', width: 10, align: 'right' },
        { id: 'c4', header: t('field.materialCode'), source: 'resolved.materialCode', defaultValue: t('et.blank.pendingValue'), width: 18 },
        { id: 'c5', header: t('field.materialName'), source: 'resolved.materialName', fallback: 'row.description', width: 28 },
        { id: 'c6', header: t('et.blank.headerManufacturerPN'), source: 'resolved.manufacturerPN', fallback: 'row.manufacturerPN', width: 24 },
      ],
    },
  ],
})

export default async function NewExportTemplatePage({ searchParams }: { searchParams: Promise<{ preset?: string }> }) {
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  if (!can(user, 'rules.write')) {
    return (
      <div className="panel">
        <h1>{t('et.title')}</h1>
        <p className="muted">{t('et.readOnlyHint')}</p>
      </div>
    )
  }

  const params = await searchParams
  const preset = EXPORT_TEMPLATE_PRESETS.find((item) => item.id === params.preset)
  const payload = await getPayloadClient()
  const [customersRes, bomsRes] = await Promise.all([
    payload.find({ collection: 'customers', user, sort: 'name', limit: 200, depth: 0, overrideAccess: false }),
    payload.find({
      collection: 'bom-files',
      user,
      where: { parseStatus: { equals: 'completed' } },
      sort: '-createdAt',
      limit: 20,
      depth: 1,
      overrideAccess: false,
    }),
  ])

  const customers = customersRes.docs.map((c) => ({ id: String(c.id), name: c.name }))
  const boms = bomsRes.docs.map((b) => ({
    id: String(b.id),
    label: b.versionLabel || String(b.id),
    customerName: b.customer && typeof b.customer === 'object' ? (b.customer as { name?: string }).name || '' : '',
  }))
  const canWriteGlobal = seesEverything(user)

  // 从预置建出来的模板：名称与说明、工作表名、表头、默认值与文件名模板都按界面语言写（presetTemplate，词典 et.preset.* / exp.*）。
  // 建出来之后就是这份模板自己的数据，按需在设计器里改
  const initial: ExportTemplateInput = preset
    ? {
        ...presetTemplate(preset, locale),
        customerId: canWriteGlobal ? null : customers[0]?.id ?? null,
      }
    : { ...blankTemplate(t), customerId: canWriteGlobal ? null : customers[0]?.id ?? null }

  return (
    <ExportTemplateEditor
      boms={boms}
      canWrite={true}
      canWriteGlobal={canWriteGlobal}
      customers={customers}
      initialValue={initial}
      mode="create"
    />
  )
}
