'use client'

import { useState } from 'react'

import type { Locale } from '@/i18n/config'
import { useLocale, useT } from '@/i18n/I18nProvider'

import { devGuideEn, helpParts, type HelpBlock, type HelpPart } from './helpContent'
import { userGuideDe } from './userGuideDe'
import { userGuideEn } from './userGuideEn'
import { userGuideFr } from './userGuideFr'
import { userGuideJa } from './userGuideJa'
import { userGuideKo } from './userGuideKo'

// 帮助中心浏览器：板块切换（用户指南 / 开发指南）+ 一级章 + 二级节目录与内容。
// 用户指南六种语言各一份：中文版（helpContent）是源头，英文版与它章节 id 一一对应，其余四种按英文版译出、结构与英文版相同
// （helpContent.test.ts 守着）。开发指南目前只有中文与英文两种，其余语言下显示英文版并说明一句
const USER_GUIDES: Record<Locale, HelpPart> = {
  zh: helpParts[0],
  en: userGuideEn,
  ja: userGuideJa,
  fr: userGuideFr,
  de: userGuideDe,
  ko: userGuideKo,
}

export const HelpBrowser = () => {
  const locale = useLocale()
  const t = useT()
  const userGuide = USER_GUIDES[locale]
  const devGuide = locale === 'zh' ? helpParts[1] : devGuideEn
  const effective = [userGuide, devGuide]
  const [activePartId, setActivePartId] = useState(userGuide.id)
  const part = effective.find((item) => item.id === activePartId) || userGuide
  const devGuideInEnglish = part.id === devGuide.id && locale !== 'zh' && locale !== 'en'

  return (
    <>
      <div className="tabs help-part-tabs" role="tablist">
        {effective.map((item) => (
          <button
            aria-selected={item.id === part.id}
            className={`tab ${item.id === part.id ? 'active' : ''}`}
            key={item.id}
            onClick={() => setActivePartId(item.id)}
            role="tab"
            type="button"
          >
            {item.title}
          </button>
        ))}
      </div>
      <p className="muted" style={{ margin: '8px 0 14px' }}>{part.description}</p>
      {devGuideInEnglish && (
        <p className="help-note" data-testid="help-dev-guide-lang" style={{ marginBottom: 14 }}>{t('help.devGuideLang')}</p>
      )}

      <div className="help-layout">
        <nav aria-label={t('help.tocAria')} className="help-toc">
          {part.chapters.map((chapter) => (
            <div key={chapter.id} style={{ marginBottom: 6 }}>
              <a className="help-toc-chapter" href={`#${chapter.id}`}>
                {chapter.title}
              </a>
              {chapter.sections.map((section) => (
                <a className="help-toc-section" href={`#${section.id}`} key={section.id}>
                  {section.title}
                </a>
              ))}
            </div>
          ))}
        </nav>

        <div>
          {part.chapters.map((chapter) => (
            <section className="card help-chapter" id={chapter.id} key={chapter.id}>
              <h2>{chapter.title}</h2>
              {chapter.sections.map((section) => (
                <div className="help-section" id={section.id} key={section.id}>
                  <h3>{section.title}</h3>
                  {section.blocks.map((block, index) => (
                    <HelpBlockView block={block} key={index} />
                  ))}
                </div>
              ))}
            </section>
          ))}
          <p className="muted" style={{ textAlign: 'center', padding: '8px 0 20px' }}>
            {t('help.footer')}
          </p>
        </div>
      </div>
    </>
  )
}

const HelpBlockView = ({ block }: { block: HelpBlock }) => {
  const t = useT()
  switch (block.type) {
    case 'para':
      return <p className="muted" style={{ lineHeight: 1.75, margin: '4px 0' }}>{block.text}</p>
    case 'steps':
      return (
        <ol className="help-steps">
          {block.items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ol>
      )
    case 'list':
      return (
        <ul className="help-steps">
          {block.items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      )
    case 'note':
      return <p className="help-note">{t('help.notePrefix')}{block.text}</p>
    case 'code':
      return (
        <pre className="help-code">
          <code>{block.text}</code>
        </pre>
      )
    case 'table':
      return (
        <div className="table-wrap" style={{ marginTop: 8 }}>
          <table className="help-table">
            <thead>
              <tr>
                {block.head.map((cell, cellIndex) => (
                  <th key={cellIndex}>{cell}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}
