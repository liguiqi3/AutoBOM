'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import { useT } from '@/i18n/I18nProvider'
import type { ConversionProfileView } from '@/modules/conversion/client'

export type ConversionOption = { id: string; name: string; customerId: string }

// 转化方案编辑器（v0.20.0）：名称、客户、三个环节各一个下拉（只列该客户可用的 + 全局的）、默认。
// 三个环节都可选：留空 = 该环节按默认解析
export const ConversionProfileEditor = ({
  mode,
  profileId,
  initial,
  customers,
  importProfiles,
  matchingProfiles,
  exportTemplates,
}: {
  mode: 'create' | 'edit'
  profileId?: string
  initial: { name: string; customerId: string; description: string; isDefault: boolean; importProfileId: string; matchingProfileId: string; exportTemplateId: string }
  customers: { id: string; name: string }[]
  importProfiles: ConversionOption[]
  matchingProfiles: ConversionOption[]
  exportTemplates: ConversionOption[]
}) => {
  const router = useRouter()
  const t = useT()
  const [name, setName] = useState(initial.name)
  const [customerId, setCustomerId] = useState(initial.customerId)
  const [description, setDescription] = useState(initial.description)
  const [isDefault, setIsDefault] = useState(initial.isDefault)
  const [importProfileId, setImportProfileId] = useState(initial.importProfileId)
  const [matchingProfileId, setMatchingProfileId] = useState(initial.matchingProfileId)
  const [exportTemplateId, setExportTemplateId] = useState(initial.exportTemplateId)
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [saveError, setSaveError] = useState('')

  // 该客户可用的：导入配置必须属于该客户；匹配方案 / 导出模板属于该客户或为全局
  const ownOnly = (list: ConversionOption[]) => list.filter((item) => item.customerId === customerId)
  const ownOrGlobal = (list: ConversionOption[]) => list.filter((item) => item.customerId === customerId || !item.customerId)

  const handleSave = async () => {
    setSaving(true)
    setSaveError('')
    setSaveMessage('')
    try {
      const url = mode === 'create' ? '/api/conversion-profiles' : `/api/conversion-profiles/${profileId}`
      const res = await fetch(url, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, customerId, description, isDefault, importProfileId: importProfileId || null, matchingProfileId: matchingProfileId || null, exportTemplateId: exportTemplateId || null }),
      })
      const data = (await res.json().catch(() => ({}))) as { profile?: ConversionProfileView; message?: string }
      if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`)
      setSaveMessage(t('cp.saved'))
      if (mode === 'create' && data.profile?.id) router.push(`/conversion-profiles/${data.profile.id}`)
      router.refresh()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('ed.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const select = (key: string, label: string, value: string, onChange: (value: string) => void, options: ConversionOption[]) => (
    <div className="field" key={key}>
      <label htmlFor={`cp-${key}`}>{label}</label>
      <select data-testid={`cp-${key}`} disabled={!customerId} id={`cp-${key}`} onChange={(event) => onChange(event.target.value)} value={value}>
        <option value="">{t('cp.fallback')}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
            {!option.customerId ? ` (${t('mp.scopeGlobal')})` : ''}
          </option>
        ))}
      </select>
    </div>
  )

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <Link className="muted" href="/conversion-profiles" style={{ fontSize: 13 }}>
            {t('cp.back')}
          </Link>
          <h1 style={{ marginTop: 4 }}>{name.trim() || t('cp.new')}</h1>
        </div>
        <button className="button primary" data-testid="cp-save" disabled={saving || !customerId} onClick={() => void handleSave()} type="button">
          {saving ? t('cp.saving') : t('cp.save')}
        </button>
      </div>
      {saveMessage && (
        <div className="panel" data-testid="cp-save-ok" style={{ borderLeft: '3px solid var(--ok)', padding: '10px 14px' }}>
          {saveMessage}
        </div>
      )}
      {saveError && (
        <div className="panel" role="alert" style={{ borderLeft: '3px solid var(--danger)', color: 'var(--danger)', padding: '10px 14px' }}>
          {saveError}
        </div>
      )}

      <section className="panel">
        <h3>{t('cp.section.basic')}</h3>
        <div className="et-basic-grid">
          <div className="field">
            <label htmlFor="cp-name">{t('cp.col.name')} *</label>
            <input data-testid="cp-name" id="cp-name" maxLength={80} onChange={(e) => setName(e.target.value)} value={name} />
          </div>
          <div className="field">
            <label htmlFor="cp-customer">{t('cp.col.customer')} *</label>
            <select
              data-testid="cp-customer"
              id="cp-customer"
              onChange={(e) => {
                setCustomerId(e.target.value)
                // 换客户后原来选的环节可能不再属于新客户：清掉
                setImportProfileId('')
                setMatchingProfileId('')
                setExportTemplateId('')
              }}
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
          <div className="field" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="cp-desc">{t('ed.purpose')}</label>
            <input id="cp-desc" maxLength={500} onChange={(e) => setDescription(e.target.value)} value={description} />
          </div>
        </div>
        <label className="et-check" style={{ marginTop: 10 }}>
          <input checked={isDefault} data-testid="cp-default" onChange={(e) => setIsDefault(e.target.checked)} type="checkbox" />
          {t('cp.defaultLabel')}
        </label>
      </section>

      <section className="panel">
        <h3>{t('cp.section.chain')}</h3>
        <div className="et-basic-grid" style={{ marginTop: 8 }}>
          {select('importProfile', t('cp.field.importProfile'), importProfileId, setImportProfileId, ownOnly(importProfiles))}
          {select('matchingProfile', t('cp.field.matchingProfile'), matchingProfileId, setMatchingProfileId, ownOrGlobal(matchingProfiles))}
          {select('exportTemplate', t('cp.field.exportTemplate'), exportTemplateId, setExportTemplateId, ownOrGlobal(exportTemplates))}
        </div>
        <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
          {t('cp.subtitle')}
        </p>
      </section>
    </div>
  )
}
