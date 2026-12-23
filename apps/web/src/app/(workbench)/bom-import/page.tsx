import Link from 'next/link'

import { PageTitle } from '@/components/AppShell'
import { ResizableTable } from '@/components/ResizableTable'
import { StatusBadge } from '@/components/StatusBadge'
import { can } from '@/lib/access/policy'
import { getT } from '@/i18n/server'
import { importJobRoute } from '@/lib/adminRoutes'
import { requireAuthenticatedUser } from '@/lib/auth/currentUser'
import { getPayloadClient } from '@/lib/payload'
import { readSystemSettings } from '@/lib/settings'
import { bomSampleNote, listBomSamples } from '@/lib/samples/bomSamples'
import { formatDateTime } from '@/lib/utils/datetime'
import { defaultLibraryIdFor, listUsableLibraries } from '@/modules/materials'
import { BomImportForm } from './BomImportForm'

export const dynamic = 'force-dynamic'

export default async function BomImportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const user = await requireAuthenticatedUser()
  const { locale, t } = await getT()
  const payload = await getPayloadClient()
  // 所有查询都按当前用户的访问控制过滤（Local API 默认绕过访问控制，必须显式关闭）：
  // 普通用户只看到自己客户范围内的客户、项目与自己触发的 BOM 转化任务
  const [customers, jobs, profiles, conversionProfiles, matchingProfiles, exportTemplates, projects] = await Promise.all([
    payload
      .find({ collection: 'customers', user, overrideAccess: false, where: { status: { equals: 'active' } }, limit: 100 })
      .catch(() => ({ docs: [] })),
    payload
      .find({
        collection: 'import-jobs',
        user,
        overrideAccess: false,
        where: { jobType: { equals: 'bom_import' } },
        sort: '-createdAt',
        limit: 8,
      })
      .catch(() => ({ docs: [] })),
    // 导入配置（P1-03）：普通用户无读权限时为空，由 Worker 自动套用客户默认配置
    payload
      .find({ collection: 'bom-import-profiles', user, overrideAccess: false, sort: 'profileName', limit: 100, depth: 1 })
      .catch(() => ({ docs: [] })),
    // 转化方案的三个环节（v0.20.0）：都按访问控制取，取不到就是空
    payload.find({ collection: 'conversion-profiles', user, overrideAccess: false, sort: ['-isDefault', 'name'], limit: 100, depth: 1 }).catch(() => ({ docs: [] })),
    payload.find({ collection: 'matching-profiles', user, overrideAccess: false, where: { status: { equals: 'active' } }, limit: 100, depth: 0 }).catch(() => ({ docs: [] })),
    payload.find({ collection: 'bom-export-templates', user, overrideAccess: false, where: { status: { equals: 'active' } }, limit: 100, depth: 0 }).catch(() => ({ docs: [] })),
    // 进行中的项目（v0.23.0）：用于上传时归属到正式项目
    payload.find({ collection: 'projects', user, overrideAccess: false, where: { status: { equals: 'active' } }, sort: 'name', limit: 200, depth: 0 }).catch(() => ({ docs: [] })),
  ])

  // 自动沿用受系统设置开关控制（关闭时上传页不再提供这个选项）
  const autoCarryOverEnabled = (await readSystemSettings(payload)).enableAutoCarryOver

  // 物料库（清单第 205 节）：这个人用得了的库；有自己的私有库时默认选最近改动的那个，否则是系统库。
  // 只有系统库（或一个都取不到）时选单不出现，上传不带库，接口按系统库处理
  const materialLibraries = (await listUsableLibraries(payload, user).catch(() => [])).map((library) => ({
    id: String(library.id),
    name: String(library.name || ''),
    kind: library.kind === 'system' ? ('system' as const) : ('private' as const),
  }))

  // 「用示例文件试一试」：示例目录里有工作簿才有清单（默认是仓库里的虚构示例包 samples/bom，随公开仓库提供；自己的样本用
  // AUTOBOM_SAMPLE_BOM_DIR 指过去），与接口 /api/bom/samples 取自同一处；
  // 取不到清单时按没有示例处理，上传页不出这一块。示例的说明是数据（中文与英文各一条），按界面语言挑一条
  const samples = can(user, 'bom.import')
    ? (await listBomSamples().catch(() => [])).map((sample) => ({
        id: sample.id,
        file: sample.file,
        relPath: sample.relPath,
        group: sample.group,
        size: sample.size,
        recommended: sample.recommended,
        note: bomSampleNote(sample, locale),
        customer: sample.customer,
      }))
    : []

  // 文档里的关系字段在 depth 下可能是对象也可能是 ID；这里只取 ID
  type WithRelations = Record<string, unknown> & { id: string }
  const relationId = (value: unknown) => (value && typeof value === 'object' && 'id' in value ? String(value.id) : String(value || ''))
  const text = (value: unknown) => String(value ?? '')
  const customerOf = (doc: WithRelations) => relationId(doc.customer)
  const profilesOf = <T,>(docs: unknown[], map: (doc: WithRelations) => T): T[] => (docs as WithRelations[]).map(map)

  return (
    <>
      <PageTitle title={t('page.bomImport.title')} description={t('page.bomImport.desc')} />
      <BomImportForm
        customers={customers.docs.map((item: any) => ({ id: item.id, name: item.name }))}
        profiles={profiles.docs.map((item: any) => ({
          id: item.id,
          name: item.profileName,
          customerId: typeof item.customer === 'object' && item.customer ? String(item.customer.id) : String(item.customer || ''),
          isDefault: Boolean(item.isDefault),
          // 结构化导入规格（v0.18.0）：上传前预览按所选配置解析；旧写法的配置没有 spec，预览时按自动建议
          spec: item.spec && typeof item.spec === 'object' ? (item.spec as Record<string, unknown>) : null,
        }))}
        canManageProfiles={can(user, 'rules.write')}
        canAutoCarryOver={can(user, 'bom.review') && autoCarryOverEnabled}
        conversionProfiles={profilesOf(conversionProfiles.docs, (item) => ({
          id: String(item.id),
          name: text(item.name),
          customerId: customerOf(item),
          isDefault: Boolean(item.isDefault),
          importProfileId: relationId(item.importProfile),
          matchingProfileId: relationId(item.matchingProfile),
          exportTemplateId: relationId(item.exportTemplate),
        }))}
        matchingProfiles={profilesOf(matchingProfiles.docs, (item) => ({
          id: String(item.id),
          name: text(item.name),
          customerId: customerOf(item),
          isDefault: Boolean(item.isDefault),
        }))}
        exportTemplates={profilesOf(exportTemplates.docs, (item) => ({
          id: String(item.id),
          name: text(item.name),
          customerId: customerOf(item),
          isDefault: Boolean(item.isDefault),
        }))}
        projects={profilesOf(projects.docs, (item) => ({
          id: String(item.id),
          name: text(item.name),
          code: text(item.code),
          customerId: customerOf(item),
        }))}
        initialCustomerId={typeof params.customerId === 'string' ? params.customerId : ''}
        initialProjectId={typeof params.projectId === 'string' ? params.projectId : ''}
        samples={samples}
        materialLibraries={materialLibraries}
        defaultMaterialLibraryId={defaultLibraryIdFor(materialLibraries)}
        canManageLibraries={can(user, 'libraries.own')}
      />
      <section className="panel">
        <h3>{t('import.recentJobs')}</h3>
        <ResizableTable storageKey="bom-import.jobs">
          <table>
            <thead>
              <tr>
                <th>{t('field.jobId')}</th>
                <th>{t('field.status')}</th>
                <th>{t('field.retry')}</th>
                <th>{t('field.updatedAt')}</th>
                <th>{t('field.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {jobs.docs.map((job: any) => (
                <tr key={job.id}>
                  <td className="mono" title={job.id}>
                    <Link href={importJobRoute(job.id)}>{job.id.slice(0, 8)}…</Link>
                  </td>
                  <td><StatusBadge value={job.status} /></td>
                  <td>{job.retryCount || 0}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(job.updatedAt, locale)}</td>
                  <td>
                    <Link href={importJobRoute(job.id)}>{t('field.detail')}</Link>
                  </td>
                </tr>
              ))}
              {jobs.docs.length === 0 && (
                <tr>
                  <td colSpan={5}>{t('import.noJobs')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </ResizableTable>
      </section>
    </>
  )
}
