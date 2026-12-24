import { getT } from '@/i18n/server'

// 首页「自己的物料库」专节的示意图：用 HTML/CSS 拼出的「我的物料库」窗口——系统物料库与两个自建库，
// 带物料数与修订号。数字与演示数据（pnpm seed:demo 建的两个自建库）一致；不取库内任何真实的客户、物料或人员信息——官网是对外的
const rows = [
  { key: 'system', kindKey: 'lib.kind.system', count: 837, revision: 1 },
  { key: 'l1', kindKey: 'lib.kind.private', count: 12, revision: 2 },
  { key: 'l2', kindKey: 'lib.kind.private', count: 9, revision: 2 },
] as const
const kpis: Array<[key: string, value: string]> = [
  ['k1', '2'],
  ['k2', '21'],
  ['k3', '2'],
]

export const LibraryMock = async () => {
  const { t } = await getT()
  return (
    <div aria-hidden="true" className="hero-visual libmock">
      <div className="mock-window">
        <div className="mock-bar">
          <span className="mock-dots">
            <span />
            <span />
            <span />
          </span>
          <span>{t('page.libraries.title')}</span>
          <span className="mock-tag">{t('site.lib.mock.tag')}</span>
        </div>
        <div className="mock-kpis">
          {kpis.map(([key, value], index) => (
            <div className={`mock-kpi${index === 0 ? ' accent' : ''}`} key={key}>
              <span>{t(`site.lib.mock.${key}`)}</span>
              <b>{value}</b>
            </div>
          ))}
        </div>
        <table className="mock-table">
          <thead>
            <tr>
              <th>{t('lib.col.name')}</th>
              <th>{t('lib.col.kind')}</th>
              <th>{t('lib.col.materials')}</th>
              <th>{t('lib.col.revision')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td>
                  <span>{row.key === 'system' ? t('lib.systemName') : t(`site.lib.mock.${row.key}`)}</span>
                </td>
                <td>{t(row.kindKey)}</td>
                <td className="mono-num">{row.count}</td>
                <td className="mono-num">{row.revision}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
