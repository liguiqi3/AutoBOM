import { AppIcon } from '@/components/AppIcon'
import { getT } from '@/i18n/server'

// 首屏的产品示意图：用 HTML/CSS 拼出的「复核台」窗口——上面是批量队列，下面是一份 BOM 的行与候选。
// 里面的数据全是编造的示例，不取库内任何真实的客户、物料或人员信息——官网是对外的。
// 物料编号用示例数据包同一套写法（AB + 11 位顺序号，取自示例库里真实有的几只料）
const rows = [
  { code: 'AB00000000290', refdes: 'R101', score: 96, state: 'ok' },
  { code: 'AB00000010044', refdes: 'C204', score: 94, state: 'ok' },
  { code: 'AB00000050012', refdes: 'U42', score: 81, state: 'warn' },
  { code: 'AB00000020010', refdes: 'L7', score: 78, state: 'warn' },
] as const

// 批量队列里的三份文件：第一份已完成、第二份复核中、第三份排队
const queue = ['done', 'active', 'queued'] as const

export const ProductMock = async () => {
  const { t } = await getT()
  return (
    <div aria-hidden="true" className="hero-visual">
      <div className="mock-window">
        <div className="mock-bar">
          <span className="mock-dots">
            <span />
            <span />
            <span />
          </span>
          <span>{t('site.mock.title')}</span>
          <span className="mock-tag">bundle-2026.11</span>
        </div>
        <div className="mock-rulebar">
          <span className="mock-rule-label">
            <AppIcon name="lock" />
            {t('site.mock.rule')}
          </span>
          <span className="mock-rule-text">{t('site.mock.ruleText')}</span>
        </div>
        <div className="mock-queue">
          <span className="mock-queue-title">{t('site.mock.queue')}</span>
          <ul>
            {queue.map((state, index) => (
              <li className={`is-${state}`} key={state}>
                <AppIcon name="file" />
                <span className="mock-queue-name">{t(`site.mock.q${index + 1}`)}</span>
                <span className="mock-queue-state">{t(`site.mock.q${index + 1}.state`)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="mock-kpis">
          <div className="mock-kpi">
            <span>{t('site.mock.rows')}</span>
            <b>362</b>
          </div>
          <div className="mock-kpi accent">
            <span>{t('site.mock.rate')}</span>
            <b>82%</b>
          </div>
          <div className="mock-kpi">
            <span>{t('site.mock.pending')}</span>
            <b>12</b>
          </div>
        </div>
        <table className="mock-table">
          <thead>
            <tr>
              <th>{t('site.mock.refdes')}</th>
              <th>{t('site.mock.candidate')}</th>
              <th>{t('site.mock.score')}</th>
              <th>{t('site.mock.state')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.refdes}>
                <td>
                  <span className="mono">{row.refdes}</span>
                  {/* 描述跟在位号下面：少占一列，手机上整张表才放得下 */}
                  <span className="mock-desc">{t(`site.mock.r${index + 1}`)}</span>
                </td>
                <td className="code mono">{row.code}</td>
                <td>
                  <span className="score">
                    <span className="score-bar">
                      <i style={{ width: `${row.score}%` }} />
                    </span>
                    {row.score}
                  </span>
                </td>
                <td>
                  <span className={`state ${row.state}`}>{t(`site.mock.${row.state}`)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mock-float mock-float-a">
        <span>{t('site.mock.reason')}</span>
        <b>{t('site.mock.reasonText')}</b>
      </div>
      <div className="mock-float mock-float-c">
        <span className="mock-float-icon">
          <AppIcon name="check" />
        </span>
        <div>
          <span>{t('site.mock.batch')}</span>
          <b>{t('site.mock.batchText')}</b>
        </div>
      </div>
    </div>
  )
}
