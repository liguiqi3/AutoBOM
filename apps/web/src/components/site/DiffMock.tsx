import { getT } from '@/i18n/server'

// 首页「BOM 对比」专节的示意图：用 HTML/CSS 拼出的换版对比窗口——上面三个数字，下面新旧两版左右并排的六行差异。
// 行与数字和示例数据包里控制板的第三版 → 第四版一致（虚构的 ExampleWorks），不取库内任何真实的客户、物料或人员信息——官网是对外的。
// 变了的那几个词用 del / ins 标出来，和对比页里的画法一样；格子里只写参数与料号，不写某一种语言的说明
// 一格里的文字：没变的照常显示，变了的那一段夹在中间（旧版用 del、新版用 ins）
type Part = { before?: string; mark?: string; after?: string }
type Side = { refdes?: Part; desc?: Part; qty?: Part }
const text = (before: string, mark = '', after = ''): Part => ({ before, mark, after })

const rows: Array<{ kind: 'changed' | 'refdes_moved' | 'added' | 'removed'; left: Side | null; right: Side | null }> = [
  { kind: 'changed', left: { refdes: text('R5'), desc: text('', '1kΩ', ' ±1% 0603'), qty: text('2') }, right: { refdes: text('R5'), desc: text('', '1.2kΩ', ' ±1% 0603'), qty: text('2') } },
  { kind: 'refdes_moved', left: { refdes: text('', 'R14'), desc: text('2.2kΩ ±1% 0603'), qty: text('1') }, right: { refdes: text('', 'R31'), desc: text('2.2kΩ ±1% 0603'), qty: text('1') } },
  { kind: 'changed', left: { refdes: text('U9'), desc: text('VDI-', '2102S'), qty: text('1') }, right: { refdes: text('U9'), desc: text('VDI-', '8833T'), qty: text('1') } },
  { kind: 'changed', left: { refdes: text('R1'), desc: text('10kΩ ±1% 0603'), qty: text('', '4') }, right: { refdes: text('R1'), desc: text('10kΩ ±1% 0603'), qty: text('', '2') } },
  { kind: 'added', left: null, right: { refdes: text('R29'), desc: text('10kΩ ±1% 0603'), qty: text('2') } },
  { kind: 'removed', left: { refdes: text('R24'), desc: text('15Ω ±5% 0805'), qty: text('1') }, right: null },
]

const cell = (part: Part | undefined, side: 'left' | 'right') =>
  part ? (
    <>
      {part.before}
      {part.mark ? side === 'left' ? <del>{part.mark}</del> : <ins>{part.mark}</ins> : null}
      {part.after}
    </>
  ) : null

export const DiffMock = async () => {
  const { t } = await getT()
  return (
    <div aria-hidden="true" className="hero-visual diffmock">
      <div className="mock-window">
        <div className="mock-bar">
          <span className="mock-dots">
            <span />
            <span />
            <span />
          </span>
          <span>{t('site.cmp.mock.title')}</span>
          <span className="mock-tag">{t('site.cmp.mock.tag')}</span>
        </div>
        <div className="mock-kpis">
          <div className="mock-kpi">
            <span>{t('cmp.kind.unchanged')}</span>
            <b>85</b>
          </div>
          <div className="mock-kpi accent">
            <span>{t('cmp.kind.changed')}</span>
            <b>4</b>
          </div>
          <div className="mock-kpi">
            <span>{t('cmp.kpi.carryable')}</span>
            <b>77</b>
          </div>
        </div>
        <table className="diffmock-table">
          <thead>
            <tr>
              <th colSpan={3}>{t('site.cmp.colOld')}</th>
              <th className="diffmock-sep" />
              <th colSpan={3}>{t('site.cmp.colNew')}</th>
            </tr>
            <tr>
              <th>{t('site.cmp.refdes')}</th>
              <th>{t('site.cmp.desc')}</th>
              <th className="diffmock-num">{t('site.cmp.qty')}</th>
              <th className="diffmock-sep" />
              <th>{t('site.cmp.refdes')}</th>
              <th>{t('site.cmp.desc')}</th>
              <th className="diffmock-num">{t('site.cmp.qty')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr data-kind={row.kind} key={index}>
                <td className="mono">
                  {cell(row.left?.refdes, 'left')}
                  {/* 这一行的归类跟在位号下面：少占一列，窗口才收得进一屏 */}
                  <span className={`diffmock-badge ${row.kind}`}>{t(`cmp.kind.${row.kind}`)}</span>
                </td>
                <td>{cell(row.left?.desc, 'left')}</td>
                <td className="diffmock-num mono-num">{cell(row.left?.qty, 'left')}</td>
                <td className="diffmock-sep">{row.kind === 'added' ? <span className="diffmock-mark add">+</span> : row.kind === 'removed' ? <span className="diffmock-mark del">−</span> : null}</td>
                <td className="mono">{cell(row.right?.refdes, 'right')}</td>
                <td>{cell(row.right?.desc, 'right')}</td>
                <td className="diffmock-num mono-num">{cell(row.right?.qty, 'right')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="diffmock-keys">
        {t('site.cmp.kbd')
          .split('　')
          .filter(Boolean)
          .map((part) => (
            <kbd key={part}>{part}</kbd>
          ))}
      </div>
    </div>
  )
}
