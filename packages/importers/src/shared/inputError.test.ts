import { describe, expect, it } from 'vitest'

import { inputError } from './inputError'

// 输入本身有问题时抛的错误要带 422：应用的路由（handleRouteError）据此把原因回给调用方，
// 没有 status 的错误会被当成意外错误、只回通用文案（2026-12-07 起）
describe('inputError', () => {
  it('是 Error，带着 422', () => {
    const error = inputError('文件里没有工作表。')
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ message: '文件里没有工作表。', status: 422 })
  })
})
