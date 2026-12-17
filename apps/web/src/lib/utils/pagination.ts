// 列表页通用分页：从 searchParams 解析页码与页大小，生成保留筛选条件的翻页链接
export type PaginationQuery = Record<string, string | string[] | undefined>

export const parsePagination = (params: PaginationQuery, defaultLimit = 20, maxLimit = 100) => {
  const page = Math.max(1, Number(params.page) || 1)
  const limit = Math.min(maxLimit, Math.max(1, Number(params.limit) || defaultLimit))
  return { page, limit, offset: (page - 1) * limit }
}

export const buildPageHref = (params: PaginationQuery, page: number) => {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (key === 'page' || value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) {
      // 空与纯空白值不进入链接（筛选表单留空即忽略）
      if (item && String(item).trim()) search.set(key, item)
    }
  }
  search.set('page', String(page))
  const query = search.toString()
  return query ? `?${query}` : ''
}

export const pageWindow = (page: number, totalPages: number) =>
  [...new Set([1, 2, page - 1, page, page + 1, totalPages - 1, totalPages])]
    .filter((item) => item >= 1 && item <= Math.max(totalPages, 1))
    .sort((left, right) => left - right)
