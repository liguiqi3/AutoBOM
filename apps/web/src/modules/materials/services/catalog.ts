import type { Payload, Where } from 'payload'

// 物料目录（清单第 205 节）：匹配引擎与别的业务读物料、参数、别名时经过的查询范围。
// 平台与物料数据之间只留这一个接缝：今天背后是同一座 PostgreSQL，按 library 列过滤；以后账号独立的库、
// 外部的物料数据源接进来时，换这里的实现，匹配引擎与业务代码不动。
//
// 一次匹配只在给定的几个物料库里找：不带范围的查询会把不同账号的料混进候选（同编码的料互相撞、库序决胜失效），
// 所以这里不许空范围，调用方必须说清楚在哪几个库里找
export const MATERIAL_COLLECTIONS: ReadonlySet<string> = new Set(['materials', 'material-parameters', 'material-aliases'])

// 带上库范围之后的查询条件：原来就是「且」的条件的，范围并进同一个清单（参数匹配的查询都是这种形状，
// 读查询条件的用例按这个清单找封装、耐压这些项）；其余形状的包一层「且」。范围是 undefined（不受限）时原样返回
export const withLibraryScope = (where: Where | undefined, clause: Where | undefined): Where | undefined => {
  if (!clause) return where
  if (!where) return clause
  const conjuncts = (where as { and?: unknown }).and
  return Array.isArray(conjuncts) ? { and: [...conjuncts, clause] } : { and: [where, clause] }
}

// 按一组物料库收窄的 payload：三个物料集合上的每一次查询都带上「物料库在……之内」，其余集合原样转发。
// 返回值的类型与传入的相同，调用方的代码不用改——匹配引擎把原来传 payload 的地方换成它
export const scopedToLibraries = <T extends object>(payload: T, libraryIds: readonly string[]): T => {
  if (libraryIds.length === 0) throw new Error('物料目录的查询范围不能是空的：至少要有一个物料库。')
  const clause: Where = { library: { in: [...libraryIds] } }
  return new Proxy(payload, {
    get(target, property) {
      if (property === 'find') {
        return (args: { collection?: unknown; where?: Where }) => {
          const scoped = typeof args.collection === 'string' && MATERIAL_COLLECTIONS.has(args.collection)
          if (!scoped) return (target as unknown as Payload).find(args as never)
          return (target as unknown as Payload).find({ ...args, where: withLibraryScope(args.where, clause) } as never)
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
