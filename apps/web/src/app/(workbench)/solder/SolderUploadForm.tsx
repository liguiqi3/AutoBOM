'use client'

import { useRouter } from 'next/navigation'
import { useId, useState } from 'react'

import { useT } from '@/i18n/I18nProvider'

// 上传焊接板（清单第 194 节建，第 202 节整理布局）：贴装坐标必传（顶面一份、底面可选，可一次多选），BOM 与板框可选；
// 或者直接传一个 InteractiveHtmlBom 导出的网页。提交到 POST /api/solder/boards，解析是同步的，
// 成功后跳到板子页。失败（认不出的格式、超限、空板）把接口回的文案原样显示出来。
// 布局：每个字段都是「标题、一句说明、控件」三层，说明块固定两行高，同一行的控件落在同一条水平线上；
// 文件选择用走词典的按钮盖在原生文件框上（同 BOM 转化页的 .file-pick），各浏览器一个样子、与输入框同高
export const SolderUploadForm = ({ customers }: { customers: { id: string; name: string }[] }) => {
  const router = useRouter()
  const t = useT()
  const idPrefix = useId()
  const ids = {
    title: `${idPrefix}-title`,
    customer: `${idPrefix}-customer`,
    placements: `${idPrefix}-placements`,
    bom: `${idPrefix}-bom`,
    outline: `${idPrefix}-outline`,
    ibom: `${idPrefix}-ibom`,
  }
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

  // 文件选择的控件：透明的原生文件框铺在整块上面（点击、键盘焦点都落在它上面），下面是一个走词典的按钮与已选文件名
  const filePicker = ({
    accept,
    files,
    id,
    multiple,
    onChange,
    testId,
  }: {
    accept: string
    files: File[]
    id: string
    multiple?: boolean
    onChange: (files: File[]) => void
    testId?: string
  }) => {
    const names = files.map((file) => file.name).join(', ')
    return (
      <span className="file-pick solder-upload-pick">
        <input
          accept={accept}
          className="file-pick-input"
          data-testid={testId}
          id={id}
          multiple={multiple}
          onChange={(event) => onChange(Array.from(event.target.files ?? []))}
          type="file"
        />
        <span className="button">{files.length > 0 ? t('import.file.replace') : t('import.file.pick')}</span>
        {names && (
          <span className="muted solder-upload-files" title={names}>
            {names}
          </span>
        )}
      </span>
    )
  }

  return (
    <section className="panel" data-testid="solder-upload">
      <h2>{t('solder.upload.title')}</h2>
      <form className="solder-upload-form" onSubmit={submit}>
        <div className="solder-upload-fields">
          <div className="field solder-upload-field">
            <label htmlFor={ids.title}>{t('solder.upload.titleLabel')}</label>
            <span className="muted solder-upload-hint">{t('solder.upload.titlePlaceholder')}</span>
            <input
              data-testid="solder-title-input"
              id={ids.title}
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
              type="text"
              value={title}
            />
          </div>
          {customers.length > 0 && (
            <div className="field solder-upload-field">
              <label htmlFor={ids.customer}>{t('solder.upload.customerLabel')}</label>
              <span className="muted solder-upload-hint">{t('solder.upload.customerHint')}</span>
              <select id={ids.customer} onChange={(event) => setCustomerId(event.target.value)} value={customerId}>
                <option value="">{t('solder.upload.customerNone')}</option>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field solder-upload-field" data-testid="solder-placements-input">
            <label htmlFor={ids.placements}>{t('solder.upload.placementsLabel')}</label>
            <span className="muted solder-upload-hint">{t('solder.upload.placementsHint')}</span>
            {filePicker({
              accept: '.csv,.txt,.xlsx,.xlsm,text/plain,text/csv',
              files: placements,
              id: ids.placements,
              multiple: true,
              onChange: (files) => setPlacements(files),
            })}
          </div>
          <div className="field solder-upload-field">
            <label htmlFor={ids.bom}>{t('solder.upload.bomLabel')}</label>
            <span className="muted solder-upload-hint">{t('solder.upload.bomHint')}</span>
            {filePicker({
              accept: '.csv,.txt,.xlsx,.xlsm',
              files: bom ? [bom] : [],
              id: ids.bom,
              onChange: (files) => setBom(files[0] ?? null),
              testId: 'solder-bom-input',
            })}
          </div>
          <div className="field solder-upload-field">
            <label htmlFor={ids.outline}>{t('solder.upload.outlineLabel')}</label>
            <span className="muted solder-upload-hint">{t('solder.upload.outlineHint')}</span>
            {filePicker({
              accept: '.dxf',
              files: outline ? [outline] : [],
              id: ids.outline,
              onChange: (files) => setOutline(files[0] ?? null),
              testId: 'solder-outline-input',
            })}
          </div>
          <div className="field solder-upload-field">
            <label htmlFor={ids.ibom}>{t('solder.upload.ibomLabel')}</label>
            <span className="muted solder-upload-hint">{t('solder.upload.ibomHint')}</span>
            {filePicker({
              accept: '.html,.htm',
              files: ibomHtml ? [ibomHtml] : [],
              id: ids.ibom,
              onChange: (files) => setIbomHtml(files[0] ?? null),
              testId: 'solder-ibom-input',
            })}
          </div>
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
