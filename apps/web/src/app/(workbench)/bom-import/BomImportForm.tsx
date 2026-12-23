'use client'

import Link from 'next/link'
import { useState } from 'react'
import { isSupportedWorkbookExtension, workbookAccept, workbookExtensionLabel } from '@autobom/importers/shared/workbook-support'

import { ResizableTable } from '@/components/ResizableTable'
import { labelColon, listSeparator } from '@/i18n/format'
import { useLocale, useT } from '@/i18n/I18nProvider'
import { importJobRoute } from '@/lib/adminRoutes'
import type { BomPreviewResult } from '@/modules/bom/client'

const maxUploadBytes = 50 * 1024 * 1024

// 不足 1 MB 的按 KB 显示（示例文件只有几 KB，写成「0.006 MB」不好读）
const formatSize = (size: number) => {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`
  return `${(size / 1024 / 1024).toFixed(size > 1024 * 1024 ? 1 : 3)} MB`
}

// 「用示例文件试一试」的清单（页面从 lib/samples/bomSamples 取）：这个部署没有示例目录时是空数组，不出这一块。
// customer 是清单里写的归属客户名，只有置顶的几份有
export type BomSampleOption = { id: string; file: string; relPath: string; group: string; size: number; recommended: boolean; note: string | null; customer?: string | null }

export const BomImportForm = ({
  customers,
  profiles = [],
  conversionProfiles = [],
  matchingProfiles = [],
  exportTemplates = [],
  projects = [],
  canManageProfiles = false,
  canAutoCarryOver = false,
  initialCustomerId = '',
  initialProjectId = '',
  samples = [],
  materialLibraries = [],
  defaultMaterialLibraryId = '',
  canManageLibraries = false,
}: {
  customers: { id: string; name: string }[]
  profiles?: { id: string; name: string; customerId: string; isDefault: boolean; spec?: Record<string, unknown> | null }[]
  // 转化方案（v0.20.0）：把三个环节组合成一套，上传时一键套用
  conversionProfiles?: {
    id: string
    name: string
    customerId: string
    isDefault: boolean
    importProfileId: string
    matchingProfileId: string
    exportTemplateId: string
  }[]
  matchingProfiles?: { id: string; name: string; customerId: string; isDefault: boolean }[]
  exportTemplates?: { id: string; name: string; customerId: string; isDefault: boolean }[]
  // 归属项目（v0.23.0）：按所选客户过滤，选定后自动同步项目名称
  projects?: { id: string; name: string; code: string; customerId: string }[]
  canManageProfiles?: boolean
  // 有「人工确认」权限点、且系统设置没有关闭自动沿用时，才看得到「换版自动沿用」勾选（沿用是替人写结论）
  canAutoCarryOver?: boolean
  // 物料库（清单第 205 节）：这个人用得了的库（系统库加自己的私有库），与默认选中的那一个。
  // 选单里只有系统库时不出这一项；能自建库的账号在提示里给「我的物料库」的入口
  materialLibraries?: { id: string; name: string; kind: 'system' | 'private' }[]
  defaultMaterialLibraryId?: string
  canManageLibraries?: boolean
  // 从项目详情页进来时预选客户与项目
  initialCustomerId?: string
  initialProjectId?: string
  samples?: BomSampleOption[]
}) => {
  const t = useT()
  const locale = useLocale()
  const [message, setMessage] = useState('')
  const [link, setLink] = useState<{ href: string; label: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  // 「用示例文件试一试」：点「选用」时把示例取回来放进 selectedFile，之后预览与提交都用它，和手工选的文件没有区别。
  // 浏览器的文件框不能由脚本赋值，所以提交前再把它放进表单数据（见 onSubmit）
  const [sampleId, setSampleId] = useState('')
  const [sampleBusy, setSampleBusy] = useState(false)
  const [sampleError, setSampleError] = useState('')
  const [samplePicked, setSamplePicked] = useState<BomSampleOption | null>(null)
  const recommendedSamples = samples.filter((sample) => sample.recommended)
  const otherSamples = samples.filter((sample) => !sample.recommended)
  // 其余示例按所在目录分组，下拉里一组一项
  const otherGroups = [...new Set(otherSamples.map((sample) => sample.group))]
  const sampleById = (id: string) => samples.find((sample) => sample.id === id) ?? null
  const sampleHref = (id: string) => `/api/bom/samples/${encodeURIComponent(id)}/file`
  // 选了示例之后客户被切到了谁的名字（切了才显示一句说明，见 import.samples.customerSwitched）
  const [sampleCustomer, setSampleCustomer] = useState('')
  const [customerId, setCustomerId] = useState(initialCustomerId)
  // 上传前预览解析（v0.18.0）：按所选配置（或自动建议）看这份文件会怎么被读成行
  const [importProfileId, setImportProfileId] = useState('')
  const [arrangement, setArrangement] = useState('列')
  const [preview, setPreview] = useState<BomPreviewResult | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState('')
  // 转化方案（v0.20.0）：选了方案后三个单项自动填上；用户仍可单独改（显式给的值优先于方案里的）
  const [conversionProfileId, setConversionProfileId] = useState('')
  const [materialLibraryId, setMaterialLibraryId] = useState(defaultMaterialLibraryId)
  const [matchingProfileId, setMatchingProfileId] = useState('')
  const [exportTemplateId, setExportTemplateId] = useState('')
  const [projectId, setProjectId] = useState(initialProjectId)

  const customerProfiles = profiles.filter((profile) => profile.customerId === customerId)
  const selectedProfile = customerProfiles.find((profile) => profile.id === importProfileId) ?? null
  const customerConversionProfiles = conversionProfiles.filter((profile) => profile.customerId === customerId)
  const customerMatchingProfiles = matchingProfiles.filter((profile) => profile.customerId === customerId || !profile.customerId)
  const customerExportTemplates = exportTemplates.filter((template) => template.customerId === customerId || !template.customerId)
  const customerProjects = projects.filter((project) => project.customerId === customerId)

  // 一键套用：三项都填上方案里的值；留空的环节清空（= 该环节按默认解析）
  const applyConversionProfile = (id: string) => {
    setConversionProfileId(id)
    const profile = customerConversionProfiles.find((item) => item.id === id)
    setImportProfileId(profile?.importProfileId ?? '')
    setMatchingProfileId(profile?.matchingProfileId ?? '')
    setExportTemplateId(profile?.exportTemplateId ?? '')
  }

  const changeCustomer = (next: string) => {
    setCustomerId(next)
    // 换了客户，原客户的项目不再适用
    if (projectId && !projects.some((project) => project.id === projectId && project.customerId === next)) setProjectId('')
  }

  // 「选用」要做一次请求：不是钩子，名字也就不叫 use…（放在 changeCustomer 后面：选完示例要切客户）
  const loadSample = async () => {
    const sample = sampleById(sampleId)
    if (!sample) return
    setSampleBusy(true)
    setSampleError('')
    try {
      const response = await fetch(sampleHref(sample.id))
      // 正文只能读一次：先读成 Blob，失败时再从它里面解析出原因
      const blob = await response.blob()
      if (!response.ok) {
        let reason = ''
        try {
          reason = String((JSON.parse(await blob.text()) as { message?: string }).message || '')
        } catch {
          reason = ''
        }
        throw new Error(reason || `HTTP ${response.status}`)
      }
      setSelectedFile(new File([blob], sample.file, { type: blob.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      setSamplePicked(sample)
      // 置顶的示例在清单里写明了归属客户：账号看得到这个客户（名称对得上）时把客户切过去——这份文件按它的格式解析，
      // 也该导到它名下；对不上就不动，由使用者自己选。切过去之后仍然可以改
      const ownerName = sample.customer?.trim().toLowerCase()
      const owner = ownerName ? customers.find((customer) => customer.name.trim().toLowerCase() === ownerName) : undefined
      if (owner) changeCustomer(owner.id)
      setSampleCustomer(owner?.name ?? '')
    } catch (error) {
      setSampleError(error instanceof Error && error.message ? error.message : String(error))
    } finally {
      setSampleBusy(false)
    }
  }

  const runPreview = async () => {
    if (!selectedFile) {
      setPreviewError(t('import.previewNeedFile'))
      return
    }
    setPreviewBusy(true)
    setPreviewError('')
    try {
      const form = new FormData()
      form.set('file', selectedFile)
      form.set('arrangement', arrangement)
      if (customerId) form.set('customerId', customerId)
      // 选了带规格的配置就按它解析；没选、或配置只有旧写法时不传规格，预览按自动建议解析
      if (selectedProfile?.spec && Object.keys(selectedProfile.spec).length > 0) form.set('spec', JSON.stringify(selectedProfile.spec))
      const response = await fetch('/api/bom/import/preview', { method: 'POST', body: form })
      const result = (await response.json().catch(() => ({}))) as { preview?: BomPreviewResult; message?: string }
      if (!response.ok || !result.preview) throw new Error(result.message || `HTTP ${response.status}`)
      setPreview(result.preview)
    } catch (error) {
      setPreviewError(error instanceof Error ? error.message : t('ed.previewFailed'))
    } finally {
      setPreviewBusy(false)
    }
  }

  return (
    <form
      className="panel form-grid"
      onSubmit={async (event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        // 选了示例文件时用它（文件框里没有它），否则用文件框里选的
        const file = samplePicked && selectedFile ? selectedFile : form.get('file')
        if (!(file instanceof File)) {
          setMessage(t('import.pickFile'))
          setLink(null)
          return
        }
        if (!isSupportedWorkbookExtension(file.name)) {
          setMessage(`${t('import.onlyType').replace('{types}', workbookExtensionLabel)}`)
          setLink(null)
          return
        }
        if (file.size <= 0) {
          setMessage(t('import.emptyFile'))
          setLink(null)
          return
        }
        if (file.size > maxUploadBytes) {
          setMessage(`${t('import.tooLarge').replace('{size}', formatSize(maxUploadBytes))}`)
          setLink(null)
          return
        }

        setLoading(true)
        setMessage('')
        setLink(null)
        // 复核截止时间：datetime-local 给的是浏览器本地时间，接口要带时区的 ISO 时间，在这里换成 UTC
        const dueLocal = String(form.get('reviewDueAt') || '')
        if (dueLocal) form.set('reviewDueAt', new Date(dueLocal).toISOString())
        else form.delete('reviewDueAt')
        // 转化方案（v0.20.0）：方案 ID 与三个单项一起提交；空串不传（= 该环节按默认解析）
        const optional = (key: string, value: string) => (value ? form.set(key, value) : form.delete(key))
        optional('conversionProfileId', conversionProfileId)
        // 物料库：选了哪个就对着哪个匹配（接口核对用得了）；选单没出现时不传，接口按系统库处理
        optional('materialLibraryId', materialLibraryId)
        optional('matchingProfileId', matchingProfileId)
        optional('exportTemplateId', exportTemplateId)
        optional('projectId', projectId)
        // 示例文件不在表单控件里：提交前放进去，接口收到的与手工上传没有区别
        if (samplePicked && selectedFile) form.set('file', selectedFile)
        const response = await fetch('/api/bom/import', {
          method: 'POST',
          body: form,
        })
        const result = await response.json()
        setLoading(false)
        if (response.ok && result.duplicate) {
          setMessage(t('import.duplicate'))
          setLink({ href: `/bom/${result.bomFileId}`, label: t('import.viewExisting') })
          return
        }
        if (response.ok) {
          setMessage(t('import.created'))
          setLink({ href: importJobRoute(result.importJobId), label: t('import.viewJob') })
          return
        }
        setMessage(result.message || t('import.failed'))
      }}
    >
      <div className="field">
        <label htmlFor="customerId">{t('import.customer')}</label>
        <select
          disabled={customers.length === 0 || loading}
          id="customerId"
          name="customerId"
          onChange={(event) => changeCustomer(event.target.value)}
          required
          value={customerId}
        >
          <option value="">{t('import.pickCustomer')}</option>
          {customers.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="file">{t('import.file')}</label>
        {/* 原生文件框上的文字跟着浏览器语言走、不跟界面语言（中文界面里是英文的 Choose File）：
            把它盖在一个走词典的按钮下面。点击、键盘焦点与「必填」校验仍然落在原生文件框上 */}
        <span className="file-pick">
          <input
            accept={workbookAccept}
            className="file-pick-input"
            disabled={loading}
            id="file"
            name="file"
            // 自己选了文件就不再算「用示例」
            onChange={(event) => {
              setSelectedFile(event.target.files?.[0] || null)
              setSamplePicked(null)
            }}
            // 选了示例文件时文件框可以空着
            required={!samplePicked}
            type="file"
          />
          <span className="button">{selectedFile ? t('import.file.replace') : t('import.file.pick')}</span>
          {selectedFile && (
            <span className="muted">
              {selectedFile.name} · {formatSize(selectedFile.size)}
            </span>
          )}
        </span>
      </div>
      {/* 用示例文件试一试：从仓库自带的测试 BOM 里选一份，走与手工上传完全一样的导入流程 */}
      {samples.length > 0 && (
        <div className="field" data-testid="import-samples" style={{ gridColumn: '1 / -1' }}>
          <label htmlFor="sampleId">{t('import.samples.title')}</label>
          <div className="sample-picker">
            <select data-testid="sample-select" disabled={loading || sampleBusy} id="sampleId" onChange={(event) => setSampleId(event.target.value)} value={sampleId}>
              <option value="">{t('import.samples.pick')}</option>
              {recommendedSamples.length > 0 && (
                <optgroup label={t('import.samples.recommended')}>
                  {recommendedSamples.map((sample) => (
                    <option key={sample.id} value={sample.id}>
                      {sample.file}
                    </option>
                  ))}
                </optgroup>
              )}
              {otherGroups.map((group) => (
                <optgroup key={group} label={group || t('import.samples.others')}>
                  {otherSamples
                    .filter((sample) => sample.group === group)
                    .map((sample) => (
                      <option key={sample.id} value={sample.id}>
                        {sample.group ? sample.relPath.slice(sample.group.length + 1) : sample.file}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
            <button className="button sm" data-testid="sample-use-btn" disabled={loading || sampleBusy || !sampleId} onClick={() => void loadSample()} type="button">
              {sampleBusy ? t('import.samples.loading') : t('import.samples.use')}
            </button>
            {sampleId && (
              <a className="button sm" download href={sampleHref(sampleId)}>
                {t('import.samples.download')}
              </a>
            )}
          </div>
          <span className="muted">{t('import.samples.hint')}</span>
          {samplePicked && (
            <p data-testid="sample-selected">
              {t('import.samples.selected').replace('{name}', samplePicked.file)}
              {samplePicked.note ? ` · ${samplePicked.note}` : ''}
              {sampleCustomer ? (
                <>
                  {' '}
                  <span data-testid="sample-customer">{t('import.samples.customerSwitched').replace('{name}', sampleCustomer)}</span>
                </>
              ) : (
                ''
              )}
              {' '}
              <button className="button sm" data-testid="sample-clear-btn" onClick={() => {
                setSamplePicked(null)
                setSampleId('')
                setSelectedFile(null)
              }} type="button">
                {t('import.samples.clear')}
              </button>
            </p>
          )}
          {sampleError && (
            <p className="ap-error" data-testid="sample-error" role="alert">
              {t('import.samples.failed').replace('{reason}', sampleError)}
            </p>
          )}
        </div>
      )}
      <div className="field">
        <label htmlFor="arrangement">{t('import.arrangement')}</label>
        <select defaultValue="列" disabled={loading} id="arrangement" name="arrangement" onChange={(event) => setArrangement(event.target.value)}>
          <option value="列">{t('import.arrangement.col')}</option>
          <option value="行">{t('import.arrangement.row')}</option>
          <option value="列，有合并">{t('import.arrangement.colMerged')}</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="matchMode">{t('import.matchMode')}</label>
        <select defaultValue="性能优先" disabled={loading} id="matchMode" name="matchMode">
          <option value="性能优先">{t('import.matchMode.performance')}</option>
          <option value="MPN优先">{t('import.matchMode.mpn')}</option>
        </select>
      </div>
      {/* 物料库（清单第 205 节）：这一份 BOM 对着哪个物料库匹配。只有系统库可用时不占位置（清单里始终带着系统库，所以看的是有没有私有库） */}
      {materialLibraries.some((library) => library.kind === 'private') && (
        <div className="field">
          <label htmlFor="materialLibraryId">{t('import.materialLibrary')}</label>
          <select
            data-testid="material-library-select"
            disabled={loading}
            id="materialLibraryId"
            name="materialLibraryId"
            onChange={(event) => setMaterialLibraryId(event.target.value)}
            value={materialLibraryId}
          >
            {materialLibraries.map((library) => (
              <option key={library.id} value={library.id}>
                {library.kind === 'system' ? t('lib.systemName') : library.name}
              </option>
            ))}
          </select>
          <span className="muted">
            {t('import.materialLibraryHint')} {canManageLibraries && <Link href="/libraries">{t('lib.linkMyLibraries')}</Link>}
          </span>
        </div>
      )}
      {/* 转化方案（v0.20.0）：一套方案同时决定怎么读、怎么匹配、怎么导出；选了之后下面三项自动填上，仍可单独改 */}
      <div className="field">
        <label htmlFor="conversionProfileId">{t('import.conversionProfile')}</label>
        <select
          data-testid="conversion-profile-select"
          disabled={loading || !customerId}
          id="conversionProfileId"
          name="conversionProfileId"
          onChange={(event) => applyConversionProfile(event.target.value)}
          value={conversionProfileId}
        >
          <option value="">{t('import.conversionProfileAuto')}</option>
          <option value="none">{t('import.conversionProfileNone')}</option>
          {customerConversionProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
              {profile.isDefault ? ` (${t('cp.default')})` : ''}
            </option>
          ))}
        </select>
        <span className="muted">
          {t('import.conversionProfileHint')} {canManageProfiles && <Link href="/conversion-profiles">{t('cp.manage')}</Link>}
        </span>
      </div>
      {/* 两个单项（导出模板在导出时也按客户默认解析；这里显式给就优先）。导入配置那一项沿用原来的下拉 */}
      <div className="field">
        <label htmlFor="matchingProfileId">{t('import.matchingProfile')}</label>
        <select
          data-testid="matching-profile-select"
          disabled={loading || !customerId}
          id="matchingProfileId"
          name="matchingProfileId"
          onChange={(event) => {
            setMatchingProfileId(event.target.value)
            // 手改了单项就不再算「整套方案」
            setConversionProfileId('')
          }}
          value={matchingProfileId}
        >
          <option value="">{t('import.stepAuto')}</option>
          {customerMatchingProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
              {profile.isDefault ? ` (${t('cp.default')})` : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="exportTemplateId">{t('import.exportTemplate')}</label>
        <select
          data-testid="export-template-select"
          disabled={loading || !customerId}
          id="exportTemplateId"
          name="exportTemplateId"
          onChange={(event) => {
            setExportTemplateId(event.target.value)
            setConversionProfileId('')
          }}
          value={exportTemplateId}
        >
          <option value="">{t('import.stepAuto')}</option>
          {customerExportTemplates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}
              {template.isDefault ? ` (${t('cp.default')})` : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="importProfileId">{t('import.profile')}</label>
        <select
          disabled={loading || !customerId}
          id="importProfileId"
          name="importProfileId"
          onChange={(event) => setImportProfileId(event.target.value)}
          value={importProfileId}
        >
          <option value="">{t('import.profileAuto')}</option>
          {customerProfiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
              {profile.isDefault ? t('import.profileDefault') : ''}
            </option>
          ))}
        </select>
        <span className="muted">
          {t('import.profileHint')}
          {canManageProfiles && (
            <>
              {' '}
              <Link href="/import-profiles">{t('import.manageProfiles')}</Link>
            </>
          )}
        </span>
      </div>

      {/* 上传前预览解析：按所选配置（或自动建议）看这份文件会怎么被读成行，不会上传 */}
      <div className="inline-action" style={{ gridColumn: '1 / -1' }}>
        <button className="button sm" data-testid="import-preview-btn" disabled={loading || previewBusy} onClick={() => void runPreview()} type="button">
          {previewBusy ? t('import.parsing') : t('import.preview')}
        </button>
        <span className="muted" style={{ marginLeft: 8 }}>
          {t('import.previewHint')}
        </span>
      </div>
      {previewError && (
        <p className="ap-error" data-testid="import-preview-error" role="alert" style={{ gridColumn: '1 / -1' }}>
          {previewError}
        </p>
      )}
      {preview && (
        <div className="ip-preview-box" data-testid="import-preview-result" style={{ gridColumn: '1 / -1' }}>
          <p className="muted" style={{ fontSize: 13 }}>
            {t('ip.preview.stats')
              .replace('{parsed}', String(preview.totalParsed))
              .replace('{skipped}', String(preview.totalSkipped))
              .replace('{after}', String(preview.totalAfterFilter))}
            {preview.specSource === 'suggested' && <span className="badge info" style={{ marginLeft: 8 }}>{t('ip.preview.usingSuggestions')}</span>}
          </p>
          {preview.skippedRows.length > 0 && (
            <p className="muted" style={{ fontSize: 12 }}>
              {t('ip.preview.skippedTitle')}
              {labelColon(locale)}
              {preview.skippedRows.map((item) => t('ip.preview.row').replace('{n}', String(item.rowNo))).join(listSeparator(locale))}
            </p>
          )}
          <ResizableTable storageKey="bom-import.preview">
            <table>
              <thead>
                <tr>
                  <th>{t('field.rowNo')}</th>
                  <th>{t('field.refdes')}</th>
                  <th>{t('bom.col.customerCode')}</th>
                  <th>{t('field.manufacturerPN')}</th>
                  <th>{t('field.description')}</th>
                  <th>{t('field.qty')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.length === 0 ? (
                  <tr>
                    <td className="muted" colSpan={6} style={{ padding: 14, textAlign: 'center' }}>
                      {t('ip.preview.noSheet')}
                    </td>
                  </tr>
                ) : (
                  preview.rows.slice(0, 10).map((row) => (
                    <tr data-testid="import-preview-row" key={row.rowNo}>
                      <td className="muted">{row.rowNo}</td>
                      <td>{row.refdes || <span className="muted">—</span>}</td>
                      <td>{row.customerPN || <span className="muted">—</span>}</td>
                      <td>{row.manufacturerPN || <span className="muted">—</span>}</td>
                      <td>{row.description || <span className="muted">—</span>}</td>
                      <td>{row.qty ?? <span className="muted">—</span>}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </ResizableTable>
        </div>
      )}
      {/* 复核安排（可选）：匹配完成后 BOM 进入复核队列，带上这些设置可以省掉一步分诊 */}
      <div className="field">
        <label htmlFor="reviewPriority">{t('rq.upload.priority')}</label>
        <select defaultValue="normal" disabled={loading} id="reviewPriority" name="reviewPriority">
          <option value="normal">{t('status.normal')}</option>
          <option value="high">{t('status.high')}</option>
          <option value="urgent">{t('status.urgent')}</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="reviewDueAt">{t('rq.upload.due')}</label>
        <input disabled={loading} id="reviewDueAt" name="reviewDueAt" type="datetime-local" />
        <span className="muted">{t('rq.upload.hint')}</span>
      </div>
      <div className="field">
        <label htmlFor="projectId">{t('import.projectSelect')}</label>
        <select
          data-testid="import-project-select"
          disabled={loading || !customerId}
          id="projectId"
          name="projectId"
          onChange={(event) => setProjectId(event.target.value)}
          value={projectId}
        >
          <option value="">{t('import.projectNone')}</option>
          {customerProjects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name} ({project.code})
            </option>
          ))}
        </select>
        <span className="muted">{t('import.projectHint')}</span>
      </div>
      <div className="field">
        <label htmlFor="projectName">{t('rq.col.project')}</label>
        <input disabled={loading || Boolean(projectId)} id="projectName" maxLength={100} name="projectName" />
      </div>
      {/* 换版自动沿用（阶段 5 N5-02）：归属了项目时，匹配完成后自动沿用该项目上一版 BOM 未变化行的人工结论 */}
      {canAutoCarryOver && (
        <label className="inline-check" data-testid="import-auto-carry" style={{ gridColumn: '1 / -1' }}>
          <input disabled={loading || !projectId} name="autoCarryOver" type="checkbox" />
          <span>{t('import.autoCarryOver')}</span>
        </label>
      )}
      {/* 操作行占满一行（表单的字段按内容定宽排成几列，清单第 188 节）：勾选项、上传按钮、结果提示都在这一行往下排 */}
      <div className="inline-action" style={{ gridColumn: '1 / -1' }}>
        <label className="inline-check">
          <input disabled={loading} name="needGearQuery" type="checkbox" />
          <span>{t('import.gearHint')}</span>
        </label>
        <button className="primary" disabled={customers.length === 0 || loading} type="submit">
          {loading ? t('import.uploading') : t('import.submit')}
        </button>
      </div>
      {customers.length === 0 && (
        <p className="muted" style={{ gridColumn: '1 / -1' }}>
          {t('import.noCustomers')}
        </p>
      )}
      {message && (
        <p className="muted" style={{ gridColumn: '1 / -1' }}>
          {message} {link && <Link href={link.href}>{link.label}</Link>}
        </p>
      )}
    </form>
  )
}
