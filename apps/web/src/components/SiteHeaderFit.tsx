'use client'

import { useEffect } from 'react'

// 官网页头按「这一行实际放不放得下」分档，不看窗口宽度：同样的窗口宽度，系统字体更宽的机器上（Linux 没有 Segoe UI 与苹方，
// 文字落到 DejaVu Sans 一类的字体上，宽一到三成）同一行就放不下。量的是页头这一行在每一档下需要的宽度与版心里能放的宽度，
// 结果写在 .site-header 的 data-fit 上，排法在 styles/site/header.css：
//   full     导航、语言、主题图标、登录与注册都在一行
//   compact  放不下：导航收进右上角的菜单，登录按钮收起（与 980px 以下的排法相同）
// （v2.30.1 之前在两档之间还有一档 nolabel：主题按钮带着文字，先收起文字；改成图标按钮之后没有文字可收，这一档去掉了）
// 980px 以下导航本来就不显示，写 auto。脚本执行之前（以及禁用脚本时）没有这个属性，样式表的兜底是账号区在页头里自己折行。
export const SiteHeaderFit = () => {
  useEffect(() => {
    const header = document.querySelector<HTMLElement>('.site-header')
    const inner = header?.querySelector<HTMLElement>('.site-header-inner')
    if (!header || !inner) return
    const levels = ['full', 'compact'] as const
    const narrow = window.matchMedia('(max-width: 980px)')
    let frame = 0

    // 这一行在某一档下需要的宽度：把这一档下排出来的几块一起放开（不许收缩、按内容定宽）再量。
    // 不能量一块放一块：行本来就放不下的时候，被量的那一块会被弹性布局压窄（账号区的 flex-shrink 是 999），
    // 量到的是压窄之后的宽度，不是它需要的宽度。哪几块排出来也按这一档现查，不在挂载时定下来
    // （开发模式下 React 会把副作用挂两遍，第二遍挂上去时分档已经算过一次，导航正收在菜单里）
    const rowWidth = () => {
      const blocks = Array.from(inner.children).filter((el): el is HTMLElement => getComputedStyle(el).display !== 'none')
      const saved = blocks.map((el) => [el.style.flexShrink, el.style.width] as const)
      for (const el of blocks) {
        el.style.flexShrink = '0'
        el.style.width = 'max-content'
      }
      const style = getComputedStyle(inner)
      const available = inner.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
      const gap = Number.parseFloat(style.columnGap) || 0
      const need = blocks.reduce((sum, el) => sum + el.getBoundingClientRect().width, 0) + gap * Math.max(blocks.length - 1, 0)
      blocks.forEach((el, index) => {
        el.style.flexShrink = saved[index][0]
        el.style.width = saved[index][1]
      })
      return { need, available }
    }

    const update = () => {
      frame = 0
      if (narrow.matches) {
        header.dataset.fit = 'auto'
        return
      }
      for (const level of levels) {
        header.dataset.fit = level
        if (level === 'compact') return
        const { need, available } = rowWidth()
        // 宽度是取整的数：留一像素
        if (need + 1 <= available) return
      }
    }

    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }

    update()
    window.addEventListener('resize', schedule)
    // 字体晚于首屏加载完时文字的宽度会变：加载完再量一次
    document.fonts.ready.then(schedule).catch(() => undefined)
    // 页头里的东西换了宽度（切换语言、登录之后多出头像与铃铛、主题按钮挂载完）时重新量；分档自己引起的宽度变化量出来还是同一档，不会再触发
    const observer = new ResizeObserver(schedule)
    for (const el of inner.children) observer.observe(el)
    return () => {
      window.removeEventListener('resize', schedule)
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])

  return null
}
