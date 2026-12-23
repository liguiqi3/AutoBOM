import { describe, expect, it, vi } from 'vitest'

import { MaterialFavorites } from '../collections/MaterialFavorites'
import { findFavorite, listFavorites, setMaterialFavorite } from './favorites'

// 物料收藏（资料这一轮）能单测的部分：幂等与切换的判断、物料有效性、归属。集合访问控制、唯一索引与页面是集成与端到端的事
// 这里用一个最小的 Payload 替身：按需实现 find / findByID / create / delete

type Doc = Record<string, unknown>

const makePayload = (options: { material?: Doc | null; existing?: Doc | null } = {}) => {
  const created: Doc[] = []
  const deleted: string[] = []
  const payload = {
    find: vi.fn(async ({ collection, where }: { collection: string; where?: { and?: Array<Record<string, unknown>> } }) => {
      if (collection === 'materials') {
        return { docs: options.material ? [options.material] : [], totalDocs: options.material ? 1 : 0 }
      }
      // material-favorites 的查询：按 and 里的 user/material 条件找已有那条
      const materialCond = where?.and?.find((clause) => 'material' in clause) as { material?: { equals?: string } } | undefined
      const target = materialCond?.material?.equals
      if (options.existing && (!target || target === options.existing.material)) {
        return { docs: [options.existing], totalDocs: 1 }
      }
      return { docs: [], totalDocs: 0 }
    }),
    findByID: vi.fn(async () => options.material ?? null),
    create: vi.fn(async ({ data }: { data: Doc }) => {
      const doc = { id: 'new-1', createdAt: '2026-12-19T00:00:00.000Z', ...data }
      created.push(doc)
      return doc
    }),
    delete: vi.fn(async ({ id }: { id: string }) => {
      deleted.push(id)
      return true
    }),
  }
  return { payload, created, deleted }
}

const MATERIAL = { id: 'mat-1', materialCode: 'AB000000001', isActive: true }
// 登录人（收藏的归属人；物料按他的访问控制取）
const USER = { id: 'u-1' }

describe('收藏 / 取消的幂等（setMaterialFavorite）', () => {
  it('没有收藏时 favorite: true 建一条；重复收藏（再发一次 true）不再新建', async () => {
    const first = makePayload({ material: MATERIAL })
    await expect(setMaterialFavorite(first.payload as never, { user: USER, materialId: 'mat-1', favorite: true })).resolves.toEqual({ favorited: true })
    expect(first.created).toHaveLength(1)

    const second = makePayload({ material: MATERIAL, existing: { id: 'fav-1', user: 'u-1', material: 'mat-1' } })
    await expect(setMaterialFavorite(second.payload as never, { user: USER, materialId: 'mat-1', favorite: true })).resolves.toEqual({ favorited: true })
    expect(second.created).toHaveLength(0)
    expect(second.deleted).toHaveLength(0)
  })

  it('没收藏时取消是幂等成功（不做删除）；已收藏时 favorite: false 删掉那条', async () => {
    const nothing = makePayload({ material: MATERIAL })
    await expect(setMaterialFavorite(nothing.payload as never, { user: USER, materialId: 'mat-1', favorite: false })).resolves.toEqual({ favorited: false })
    expect(nothing.deleted).toHaveLength(0)

    const existing = makePayload({ material: MATERIAL, existing: { id: 'fav-1', user: 'u-1', material: 'mat-1' } })
    await expect(setMaterialFavorite(existing.payload as never, { user: USER, materialId: 'mat-1', favorite: false })).resolves.toEqual({ favorited: false })
    expect(existing.deleted).toEqual(['fav-1'])
  })

  it('不给 favorite 就按现状切换：没收藏变收藏、已收藏变取消', async () => {
    const fresh = makePayload({ material: MATERIAL })
    await expect(setMaterialFavorite(fresh.payload as never, { user: USER, materialId: 'mat-1' })).resolves.toEqual({ favorited: true })

    const had = makePayload({ material: MATERIAL, existing: { id: 'fav-1', user: 'u-1', material: 'mat-1' } })
    await expect(setMaterialFavorite(had.payload as never, { user: USER, materialId: 'mat-1' })).resolves.toEqual({ favorited: false })
    expect(had.deleted).toEqual(['fav-1'])
  })

  it('物料不存在或已下架（isActive = false）拒绝收藏，可读原因、不建记录', async () => {
    const missing = makePayload({ material: null })
    await expect(setMaterialFavorite(missing.payload as never, { user: USER, materialId: 'x' })).rejects.toThrow('物料不存在或已下架，不能收藏。')
    expect(missing.created).toHaveLength(0)

    const delisted = makePayload({ material: { ...MATERIAL, isActive: false } })
    await expect(setMaterialFavorite(delisted.payload as never, { user: USER, materialId: 'mat-1' })).rejects.toThrow('物料不存在或已下架，不能收藏。')
    expect(delisted.created).toHaveLength(0)
  })

  it('并发收藏撞唯一约束时按「已收藏」成功返回：重查确认记录在，不当 500 抛出', async () => {
    // 第一次查没有、create 撞 user_material_idx、重查到了——另一个请求先建好了同一条
    let favoriteLookups = 0
    const concurrent = {
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'materials') return { docs: [MATERIAL], totalDocs: 1 }
        favoriteLookups += 1
        return favoriteLookups >= 2
          ? { docs: [{ id: 'fav-9', user: 'u-1', material: 'mat-1' }], totalDocs: 1 }
          : { docs: [], totalDocs: 0 }
      }),
      findByID: vi.fn(async () => MATERIAL),
      create: vi.fn(async () => {
        throw Object.assign(new Error('duplicate key value violates unique constraint "user_material_idx"'), { code: '23505' })
      }),
      delete: vi.fn(),
    }
    await expect(setMaterialFavorite(concurrent as never, { user: USER, materialId: 'mat-1' })).resolves.toEqual({ favorited: true })
    expect(favoriteLookups).toBe(2)
  })

  it('create 因别的错失败、重查也没有记录时照常抛出，不吞错', async () => {
    const broken = {
      find: vi.fn(async ({ collection }: { collection: string }) =>
        collection === 'materials' ? { docs: [MATERIAL], totalDocs: 1 } : { docs: [], totalDocs: 0 },
      ),
      findByID: vi.fn(async () => MATERIAL),
      create: vi.fn(async () => {
        throw new Error('连接已断开')
      }),
      delete: vi.fn(),
    }
    await expect(setMaterialFavorite(broken as never, { user: USER, materialId: 'mat-1' })).rejects.toThrow('连接已断开')
  })

  it('findFavorite 按 (user, material) 找；listFavorites 只列出还读得到物料的收藏并按收藏时间给字段', async () => {
    const payload = makePayload({ existing: { id: 'fav-1', user: 'u-1', material: 'mat-1' } })
    await expect(findFavorite(payload.payload as never, { userId: 'u-1', materialId: 'mat-1' })).resolves.toMatchObject({ id: 'fav-1' })
    await expect(findFavorite(payload.payload as never, { userId: 'u-1', materialId: 'other' })).resolves.toBeNull()

    const listing = makePayload({
      existing: null,
    })
    // listFavorites 分两步：收藏记录越过访问控制取（只有本人的，集合的读访问是关着的）、depth 0；
    // 再按访问控制（带登录人、overrideAccess: false）取这一页的物料。替身不分权限：mat-2 当作读不到
    const calls: Array<{ collection: string; depth: number; overrideAccess?: boolean; user?: unknown }> = []
    listing.payload.find = vi.fn(async (args: { collection: string; depth?: number; overrideAccess?: boolean; user?: unknown }) => {
      calls.push({ collection: args.collection, depth: args.depth ?? 0, overrideAccess: args.overrideAccess, user: args.user })
      if (args.collection === 'material-favorites') {
        return {
          docs: [
            { id: 'fav-1', user: 'u-1', material: 'mat-1', createdAt: '2026-12-19T00:00:00.000Z' },
            { id: 'fav-2', user: 'u-1', material: 'mat-2', createdAt: '2026-12-18T00:00:00.000Z' },
          ],
          totalDocs: 2,
          page: 1,
          totalPages: 1,
        }
      }
      return { docs: [{ id: 'mat-1', materialCode: 'AB000000001', normalizedName: '电阻', manufacturer: '示例厂', manufacturerPN: 'R-1' }], totalDocs: 1 }
    })
    const page = await listFavorites(listing.payload as never, { user: USER })
    // 读不到物料的那一条不展示：页面只展示拿得到物料信息的收藏（清单第 205 节：物料库按账号隔开）
    expect(page.docs).toHaveLength(1)
    expect(page.docs[0]).toMatchObject({ id: 'fav-1', favoritedAt: '2026-12-19T00:00:00.000Z', material: { id: 'mat-1', materialCode: 'AB000000001' } })
    expect(page.totalDocs).toBe(2)
    // 物料是按访问控制取的：带着登录人、不越过权限
    expect(calls).toEqual([
      { collection: 'material-favorites', depth: 0, overrideAccess: true, user: undefined },
      { collection: 'materials', depth: 0, overrideAccess: false, user: USER },
    ])
  })

  it('收藏时物料按访问控制取：别人库里的料读不到，按「不存在或已下架」拒绝', async () => {
    const calls: unknown[] = []
    const guarded = {
      find: vi.fn(async () => ({ docs: [], totalDocs: 0 })),
      findByID: vi.fn(async (args: { user?: unknown; overrideAccess?: boolean }) => {
        calls.push(args)
        // 按访问控制取：替身回 null，等于这个人读不到这只物料
        return null
      }),
      create: vi.fn(),
      delete: vi.fn(),
    }
    await expect(setMaterialFavorite(guarded as never, { user: USER, materialId: 'mat-x', favorite: true })).rejects.toThrow('物料不存在或已下架，不能收藏。')
    expect(guarded.create).not.toHaveBeenCalled()
    expect(calls).toEqual([expect.objectContaining({ id: 'mat-x', user: USER, overrideAccess: false })])
  })
})

describe('收藏集合的写入钩子（requireUser）', () => {
  const hook = (MaterialFavorites.hooks?.beforeChange as Array<(...args: never[]) => unknown>)[0]!

  it('外部写入（REST / 后台）必须有登录人：没有 req.user 回 401；有则把归属人改成自己', () => {
    expect(() => hook({ data: { user: 'someone', material: 'mat-1' }, req: { context: {}, user: null } } as never)).toThrow('请先登录后再收藏物料。')
    const out = hook({ data: { user: 'someone', material: 'mat-1' }, req: { context: {}, user: { id: 'u-9' } } } as never) as Record<string, unknown>
    expect(out.user).toBe('u-9')
  })

  it('应用服务经 Local API 写入（没有 req.user）带 favoriteInternalWrite 标记放行，归属人取服务传来的本人 ID', () => {
    const ok = hook({
      data: { user: 'u-1', material: 'mat-1' },
      req: { context: { favoriteInternalWrite: true }, user: null },
    } as never) as Record<string, unknown>
    expect(ok).toMatchObject({ user: 'u-1', material: 'mat-1' })
    // 带了标记却没有归属人（或归属人不是字符串）仍拒：不放行没有主人的收藏
    expect(() => hook({ data: { material: 'mat-1' }, req: { context: { favoriteInternalWrite: true }, user: null } } as never)).toThrow('请先登录后再收藏物料。')
  })
})
