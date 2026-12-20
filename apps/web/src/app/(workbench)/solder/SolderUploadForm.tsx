'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

// 上传焊接板（清单第 194 节）：贴装坐标必传（顶面一份、底面可选，可一次多选），BOM 与板框可选；
// 或者直接传一个 InteractiveHtmlBom 导出的网页。提交到 POST /api/solder/boards，解析是同步的，
// 成功后跳到板子页。失败（认不出的格式、超限、空板）把接口回的文案原样显示出来
export const SolderUploadForm = ({ customers }: { customers: { id: string; name: string }[] }) => {
  const router = useRouter()
  const t = useT()
  const [title, setTitle] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [placements, setPlacements] = useState<File[]>([])
  const [bom, setBom] = useState<File | null>(null)
  const [outline, setOutline] = useState<File | null>(null)
  const [ibomHtml, setIbomHtml] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    if (placements.length === 0 && !ibomHtml) {
      setError(t('solder.upload.needInput'))
      return
    }
    setBusy(true)
    try {
      const formData = new FormData()
      if (title.trim()) formData.set('title', title.trim())
      if (customerId) formData.set('customerId', customerId)
      for (const file of placements) formData.append('placements', file)
      if (bom) formData.set('bom', bom)
      if (outline) formData.set('outline', outline)
      if (ibomHtml) formData.set('ibomHtml', ibomHtml)
      const response = await fetch('/api/solder/boards', { method: 'POST', body: formData })
      const data = (await response.json().catch(() => ({}))) as { id?: string; message?: string }
      if (!response.ok || !data.id) throw new Error(data.message || `HTTP ${response.status}`)
      router.push(`/solder/${data.id}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('solder.upload.failed'))
      setBusy(false)
    }
  }

  const multiFile = (event: React.ChangeEvent<HTMLInputElement>) => setPlacements(Array.from(event.target.files ?? []))

  return (
    <section className="panel" data-testid="solder-upload">
      <h2>{t('solder.upload.title')}</h2>
      <form className="solder-upload-form" onSubmit={submit}>
        <div className="solder-upload-fields">
          <label>
            <span>{t('solder.upload.titleLabel')}</span>
            <input
              data-testid="solder-title-input"
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={t('solder.upload.titlePlaceholder')}
              type="text"
              value={title}
            />
          </label>
          {customers.length > 0 && (
            <label>
              <span>{t('solder.upload.customerLabel')}</span>
              <select onChange={(event) => setCustomerId(event.target.value)} value={customerId}>
                <option value="">{t('solder.upload.customerNone')}</option>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="solder-upload-drop" data-testid="solder-placements-input">
            <span>{t('solder.upload.placementsLabel')}</span>
            <span className="muted">{t('solder.upload.placementsHint')}</span>
            <input multiple onChange={multiFile} type="file" accept=".csv,.txt,.xlsx,.xlsm,text/plain,text/csv" />
            <span className="solder-upload-files muted">
              {placements.length > 0 ? placements.map((file) => file.name).join('、') : t('solder.upload.dropHere')}
            </span>
          </label>
          <label>
            <span>{t('solder.upload.bomLabel')}</span>
            <span className="muted">{t('solder.upload.bomHint')}</span>
            <input data-testid="solder-bom-input" onChange={(event) => setBom(event.target.files?.[0] ?? null)} type="file" accept=".csv,.txt,.xlsx,.xlsm" />
          </label>
          <label>
            <span>{t('solder.upload.outlineLabel')}</span>
            <span className="muted">{t('solder.upload.outlineHint')}</span>
            <input data-testid="solder-outline-input" onChange={(event) => setOutline(event.target.files?.[0] ?? null)} type="file" accept=".dxf" />
          </label>
          <label>
            <span>{t('solder.upload.ibomLabel')}</span>
            <span className="muted">{t('solder.upload.ibomHint')}</span>
            <input data-testid="solder-ibom-input" onChange={(event) => setIbomHtml(event.target.files?.[0] ?? null)} type="file" accept=".html,.htm" />
          </label>
        </div>
        {error && (
          <p className="error" data-testid="solder-upload-error" role="alert">
            {error}
          </p>
        )}
        <div className="inline-actions">
          <button className="button primary" data-testid="solder-upload-submit" disabled={busy} type="submit">
            {busy ? t('solder.upload.uploading') : t('solder.upload.submit')}
          </button>
        </div>
      </form>
    </section>
  )
}
