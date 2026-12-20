'use client'

import { useEffect } from 'react'

// 官网页头按「这一行实际放不放得下」分档，不看窗口宽度：同样的窗口宽度，系统字体更宽的机器上（Linux 没有 Segoe UI 与苹方，
// 文字落到 DejaVu Sans 一类的字体上，宽一到三成）同一行就放不下。量的是页头这一行在每一档下需要的宽度与版心里能放的宽度，
// 结果写在 .site-header 的 data-fit 上，排法在 styles/site/header.css：
//   full     导航、语言、主题按钮、登录与注册都在一行（主题按钮上的文字照样式表的规则：1280px 以下只留图标）
//   nolabel  full 放不下：主题按钮只留图标
//   compact  还是放不下：导航收进右上角的菜单，登录按钮收起（与 980px 以下的排法相同）
// 980px 以下导航本来就不显示，写 auto。脚本执行之前（以及禁用脚本时）没有这个属性，样式表的兜底是账号区在页头里自己折行。
export const SiteHeaderFit = () => {
  useEffect(() => {
    const header = document.querySelector<HTMLElement>('.site-header')
    const inner = header?.querySelector<HTMLElement>('.site-header-inner')
    if (!header || !inner) return
    const levels = ['full', 'nolabel', 'compact'] as const
    const narrow = window.matchMedia('(max-width: 980px)')
    const items = Array.from(inner.children).filter((el): el is HTMLElement => getComputedStyle(el).display !== 'none')
    let frame = 0

    // 一块按内容需要的宽度：被挤窄的块里文字会折行，量出来的不是它需要的宽度，所以先让它按内容放开再量
    const naturalWidth = (el: HTMLElement) => {
      const previous = el.style.width
      el.style.width = 'max-content'
      const width = el.getBoundingClientRect().width
      el.style.width = previous
      return width
    }

    const update = () => {
      frame = 0
      if (narrow.matches) {
        header.dataset.fit = 'auto'
        return
      }
      const style = getComputedStyle(inner)
      const available = inner.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
      const gap = Number.parseFloat(style.columnGap) || 0
      for (const level of levels) {
        header.dataset.fit = level
        if (level === 'compact') return
        const need = items.reduce((sum, el) => sum + naturalWidth(el), 0) + gap * Math.max(items.length - 1, 0)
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
    for (const el of items) observer.observe(el)
    return () => {
      window.removeEventListener('resize', schedule)
      observer.disconnect()
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [])

  return null
}
