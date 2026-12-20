import type { Client } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadProcessingFeeListForImport, registerSeenFeeCodes } from './materialFees'

// materialFees 是导入与回填共用的接缝，契约是「不抛错」：底下接的是加工费规则库的真查询
// （loadPublishedProcessingFeeList / registerFeeCodes），无论怎么抛，调用方拿到的都是 null / 静默返回。
// 兜底做在接缝函数自己的 try / catch 里，CLI、Worker 与回填三处调用都不带 .catch——所以这里替身经
// 对外入口的第二个参数注入，让抛错分支真正走到（直接在替身连接上拦表抛错走不到真查询，是死路）。

const client = {} as Pick<Client, 'query'>

afterEach(() => {
  vi.restoreAllMocks()
})

describe('materialFees 接缝的不抛错契约', () => {
  it('数据库不可用时回 null：导入与回填按 no-rule 拆', async () => {
    await expect(loadProcessingFeeListForImport(client)).resolves.toBeNull()
    await expect(registerSeenFeeCodes(client, ['SMT-0603'])).resolves.toBeUndefined()
  })

  it('底层实现抛错时兜住：记一条日志、回 null，导入照常按 no-rule 走', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const boom = async () => {
      throw new Error('relation "processing_fee_lists" does not exist')
    }
    await expect(loadProcessingFeeListForImport(client, boom)).resolves.toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('processing fee list')
    expect(String(warn.mock.calls[0]?.[0])).toContain('processing_fee_lists')
  })

  it('登记见过的代码失败同样兜住：只记日志、不抛，导入照常提交', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const boom = async () => {
      throw new Error('relation "processing_fee_codes" does not exist')
    }
    await expect(registerSeenFeeCodes(client, ['SMT-0603'], boom)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('registering the seen processing fee codes')
  })
})
