import { notFound } from 'next/navigation'

import { can, seesEverything } from '@/lib/access/policy'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getT } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { getExportTemplate } from '@/modules/bom'

import { ExportTemplateEditor } from '../ExportTemplateEditor'

export const dynamic = 'force-dynamic'

export default async function EditExportTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAuthenticatedUser()
  const { t } = await getT()
  if (!can(user, 'bom.read')) {
    return (
      <div className="panel">
        <h1>{t('et.title')}</h1>
        <p className="muted">{t('et.readOnlyHint')}</p>
      </div>
    )
  }

  const { id } = await params
  const payload = await getPayloadClient()
  const template = await getExportTemplate(payload, id, user).catch(() => null)
  if (!template) notFound()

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

  return (
    <ExportTemplateEditor
      boms={boms}
      canWrite={can(user, 'rules.write')}
      canWriteGlobal={can(user, 'rules.write') && seesEverything(user)}
      customers={customers}
      initialValue={{
        name: template.name,
        code: template.code,
        customerId: template.customerId || null,
        description: template.description,
        isDefault: template.isDefault,
        status: template.status,
        fileNamePattern: template.fileNamePattern,
        includeLegacySheet: template.includeLegacySheet,
        includeReviewSheet: template.includeReviewSheet,
        sheets: template.sheets,
      }}
      mode="edit"
      templateId={template.id}
    />
  )
}
