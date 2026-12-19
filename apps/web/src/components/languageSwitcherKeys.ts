// 语言切换器（自绘 listbox）的键位 → 动作：纯函数，没有 React 与 DOM，方便单测（LanguageSwitcher.tsx 只负责执行）。
// 口径照 WAI-ARIA 的 select-only combobox：
//   收起时：↑ / ↓ / 回车 / 空格 打开菜单，打开后高亮（aria-activedescendant）落在当前语言那一项；
//   展开时：↑ / ↓ 在选项之间移动、到头停住；Home / End 跳到第一 / 最后一项；
//           回车 / 空格 选中高亮的那一项；Esc 收起并把焦点还给触发按钮；Tab 直接离开（收起菜单，不拦焦点）。
export type ListboxKeyState = {
  key: string
  open: boolean
  count: number
  activeIndex: number
}

export type ListboxKeyAction =
  | { type: 'none' }
  | { type: 'open' }
  | { type: 'move'; to: number }
  | { type: 'select'; index: number }
  | { type: 'close' }
  | { type: 'tabAway' }

const clampIndex = (index: number, count: number): number => Math.min(Math.max(index, 0), Math.max(0, count - 1))

export const listboxKeyAction = ({ key, open, count, activeIndex }: ListboxKeyState): ListboxKeyAction => {
  if (!open) {
    // 收起时回车只负责打开：选中必须先展开再确认，不能一步跳到选中
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') return { type: 'open' }
    return { type: 'none' }
  }
  switch (key) {
    case 'ArrowDown':
      return { type: 'move', to: clampIndex(activeIndex + 1, count) }
    case 'ArrowUp':
      return { type: 'move', to: clampIndex(activeIndex - 1, count) }
    case 'Home':
      return { type: 'move', to: 0 }
    case 'End':
      return { type: 'move', to: Math.max(0, count - 1) }
    case 'Enter':
    case ' ':
      // 高亮越界（理论上不会发生）时按夹紧后的位置选中，不选中清单以外的下标
      return { type: 'select', index: clampIndex(activeIndex, count) }
    case 'Escape':
      return { type: 'close' }
    case 'Tab':
      return { type: 'tabAway' }
    default:
      return { type: 'none' }
  }
}
