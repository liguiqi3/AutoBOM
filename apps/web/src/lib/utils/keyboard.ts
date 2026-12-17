// 全局快捷键与焦点：三个对比页（DiffSplitTable 里的 useDiffKeys）与复核台共用

// 输入框里不算「打字」的几种：勾选、单选、文件、按钮、滑块
const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])

// 焦点在能打字的控件里时不响应快捷键（输入框、文本域、下拉框、可编辑区域）。
// 勾选框、单选、文件、按钮这类输入框上按键不是打字，照常响应——点过勾选框之后焦点留在它上面，↑↓ 还要能走
export const isTypingTarget = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null
  // 焦点只会落在元素上：文字节点、空目标不算
  if (!element || element.nodeType !== 1) return false
  const tag = element.tagName
  // jsdom 没有 isContentEditable，所以再看一眼属性本身
  if (tag === 'TEXTAREA' || tag === 'SELECT' || element.isContentEditable || element.getAttribute('contenteditable') === 'true') return true
  return tag === 'INPUT' && !NON_TEXT_INPUTS.has((element as HTMLInputElement).type)
}

// 焦点在按钮、链接、勾选框、单选上时，空格与回车是「点它」：快捷键不抢，交给浏览器
export const isActivatable = (target: EventTarget | null): boolean => {
  const element = target as HTMLElement | null
  if (!element || element.nodeType !== 1) return false
  return element.closest('button, a, summary, input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], input[type="reset"]') !== null
}
