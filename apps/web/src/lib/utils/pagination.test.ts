import { describe, expect, it } from 'vitest'

import { buildPageHref, pageWindow, parsePagination } from './pagination'

describe('pagination parsing', () => {
  it('parses page and limit with bounds', () => {
    expect(parsePagination({})).toEqual({ page: 1, limit: 20, offset: 0 })
    expect(parsePagination({ page: '3', limit: '50' })).toEqual({ page: 3, limit: 50, offset: 100 })
    expect(parsePagination({ page: '0', limit: '999' })).toEqual({ page: 1, limit: 100, offset: 0 })
    expect(parsePagination({ page: 'abc' })).toEqual({ page: 1, limit: 20, offset: 0 })
  })
})

describe('pagination href building', () => {
  it('preserves filter params and replaces page', () => {
    expect(buildPageHref({ jobType: 'bom_import', status: 'failed', page: '1' }, 2)).toBe('?jobType=bom_import&status=failed&page=2')
    expect(buildPageHref({ q: '  ' }, 1)).toBe('?page=1')
  })
})

describe('page window', () => {
  it('dedupes and clamps window pages', () => {
    expect(pageWindow(1, 1)).toEqual([1])
    expect(pageWindow(3, 9)).toEqual([1, 2, 3, 4, 8, 9])
    expect(pageWindow(5, 5)).toEqual([1, 2, 4, 5])
  })
})
