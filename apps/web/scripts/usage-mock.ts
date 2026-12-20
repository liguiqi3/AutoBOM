import 'dotenv/config'

import { getPayloadClient } from '../src/lib/payload'
import { applyUsageMock, syncMaterialUsages } from '../src/modules/materials'

// 物料复用的演示数据（清单第 196 节，需求 R3）：pnpm usage:mock。
// 对演示库（虚构客户 + 示例 BOM，seed:demo 建的数据）当前用到的物料里入选的那一部分（按物料 ID 的散列，约四成），
// 造几次虚构的「别的项目里的复用」（source = mock 的使用日志，项目名与客户都是虚构的、时间在最近两年内、数量按位号数）。
// 可重复运行：按 (material, bomFile, bomRow, source) 去重，已有的不重复写；库里已有、这一轮不再造的撤掉（只动 source = mock 的行）。
// 只针对编号 DEMO- 前缀的演示客户：真实库里跑它一个事件也不会写。先跑一轮同步把现状推导出来，再补 mock
const main = async () => {
  const payload = await getPayloadClient()
  const sync = await syncMaterialUsages(payload)
  console.log(JSON.stringify({ step: 'sync', ...sync }))
  const mock = await applyUsageMock(payload, { now: new Date() })
  console.log(JSON.stringify({ step: 'mock', ...mock }))
}

// Redis 与数据库的连接占着事件循环，跑完自己退出（与 seed:demo 同一写法）
main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
