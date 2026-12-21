import { getT } from '@/i18n/server'

// 首页「BOM焊接」专节的示意图：用 HTML/CSS 与一段内联 SVG 拼出的焊接工作台窗口——
// 左边是按「值 + 封装」分组的 BOM 行（一行已勾「已焊」、一行正选中），右边是板框与几只封装的示意，
// 选中那组的几只元器件一起高亮。行、进度与板名取演示板（ExampleWorks_ControlBoard_R03，seed:demo 建的虚构板子）
// 的口径：格子里只写值、封装与位号这类通用数据，不写某一种语言的说明，也不写真实厂商料号——官网是对外的。
type Row = {
  value: string
  fp: string
  refs: string
  qty: number
  state: 'done' | 'active' | 'idle'
}

const rows: Row[] = [
  { value: '10kΩ', fp: 'R0603', refs: 'R1 R9 R17', qty: 3, state: 'done' },
  { value: '100nF', fp: 'C0402', refs: 'C1 C5 C9 C13', qty: 4, state: 'idle' },
  { value: '1kΩ', fp: 'R0603', refs: 'R2 R10 R18', qty: 3, state: 'active' },
  { value: '4.7kΩ', fp: 'R0603', refs: 'R3 R11', qty: 2, state: 'idle' },
  { value: '10µH', fp: 'L0805', refs: 'L1 L2', qty: 2, state: 'idle' },
]

// 板子示意图：圆角矩形板框加一批封装占位，1kΩ 那一组的 R2 / R10 / R18 高亮（与左表选中行对应）。
// 坐标直接按视图框写（示意，不按演示板的真实坐标）；两脚器件画成小圆角矩形，四只 IC 画成大一点的矩形
const boardParts: Array<{ x: number; y: number; w: number; h: number; hot?: boolean }> = [
  // 顶面阻容：四行，其中三只是选中的 1kΩ（R2、R10、R18）
  { x: 44, y: 52, w: 14, h: 8 },
  { x: 82, y: 52, w: 14, h: 8, hot: true },
  { x: 120, y: 52, w: 14, h: 8 },
  { x: 158, y: 52, w: 14, h: 8 },
  { x: 196, y: 52, w: 14, h: 8 },
  { x: 234, y: 52, w: 14, h: 8 },
  { x: 272, y: 52, w: 14, h: 8 },
  { x: 310, y: 52, w: 14, h: 8 },
  { x: 44, y: 108, w: 14, h: 8 },
  { x: 82, y: 108, w: 14, h: 8, hot: true },
  { x: 120, y: 108, w: 14, h: 8 },
  { x: 158, y: 108, w: 14, h: 8, hot: true },
  { x: 196, y: 108, w: 14, h: 8 },
  { x: 234, y: 108, w: 14, h: 8 },
  { x: 272, y: 108, w: 14, h: 8 },
  { x: 310, y: 108, w: 14, h: 8 },
  { x: 44, y: 164, w: 14, h: 8 },
  { x: 82, y: 164, w: 14, h: 8 },
  { x: 120, y: 164, w: 14, h: 8 },
  { x: 158, y: 164, w: 14, h: 8 },
  { x: 196, y: 164, w: 14, h: 8 },
  { x: 234, y: 164, w: 14, h: 8 },
  { x: 272, y: 164, w: 14, h: 8 },
  { x: 310, y: 164, w: 14, h: 8 },
  { x: 44, y: 220, w: 14, h: 8 },
  { x: 82, y: 220, w: 14, h: 8 },
  { x: 120, y: 220, w: 14, h: 8 },
  { x: 158, y: 220, w: 14, h: 8 },
  // 几只大件的示意：电感、两块 SOIC、连接器
  { x: 196, y: 216, w: 22, h: 14 },
  { x: 236, y: 214, w: 30, h: 18 },
  { x: 282, y: 214, w: 30, h: 18 },
  { x: 322, y: 212, w: 16, h: 22 },
]

export const SolderMock = async () => {
  const { t } = await getT()
  return (
    <div aria-hidden="true" className="hero-visual soldermock">
      <div className="mock-window">
        <div className="mock-bar">
          <span className="mock-dots">
            <span />
            <span />
            <span />
          </span>
          <span>{t('site.solder.mock.title')}</span>
          <span className="mock-tag">{t('site.solder.mock.tag')}</span>
        </div>
        <div className="soldermock-body">
          <table className="soldermock-table">
            <thead>
              <tr>
                <th className="soldermock-check" />
                <th>{t('site.solder.col.value')}</th>
                <th>{t('site.solder.col.fp')}</th>
                <th>{t('site.solder.col.refs')}</th>
                <th className="soldermock-num">{t('site.solder.col.qty')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr className={row.state === 'active' ? 'is-active' : row.state === 'done' ? 'is-done' : ''} key={row.refs} data-state={row.state}>
                  <td className="soldermock-check">
                    {/* 已焊行的勾选框：示意用的图形，不是真的输入框 */}
                    <span className="soldermock-box">{row.state === 'done' ? '✓' : ''}</span>
                  </td>
                  <td className="soldermock-value">{row.value}</td>
                  <td className="mono">{row.fp}</td>
                  <td className="mono">{row.refs}</td>
                  <td className="soldermock-num mono-num">{row.qty}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="soldermock-board">
            <svg viewBox="0 0 380 280" role="presentation">
              {/* 板框：圆角矩形 */}
              <rect className="soldermock-outline" height="252" rx="18" width="352" x="14" y="14" />
              {boardParts.map((part, index) => (
                <rect className={part.hot ? 'soldermock-part is-hot' : 'soldermock-part'} height={part.h} key={index} rx="2" width={part.w} x={part.x} y={part.y} />
              ))}
            </svg>
            <div className="soldermock-progress">
              <span className="soldermock-progress-label">{t('site.solder.mock.progress')}</span>
              <span className="soldermock-progress-bar">
                <span style={{ width: '63%' }} />
              </span>
              <span className="mono-num">46 / 73</span>
            </div>
          </div>
        </div>
      </div>
      <div className="diffmock-keys">
        {t('site.solder.kbd')
          .split('　')
          .filter(Boolean)
          .map((part) => (
            <kbd key={part}>{part}</kbd>
          ))}
      </div>
    </div>
  )
}
