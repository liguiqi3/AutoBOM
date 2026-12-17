import 'dotenv/config'

import { readFile } from 'fs/promises'
import path from 'path'

import { getPayloadClient } from '../src/lib/payload'
import { ensureBuiltInRoles } from '../src/modules/identity'
import { ensureInitialAdmin } from './lib/adminSeed'

// 开发用的种子数据：内置角色、初始管理员、旧客户端名单里的客户。结果里不打印口令（会进终端与流水线的日志）。
// 管理员的口令：没有账号时用 AUTOBOM_ADMIN_PASSWORD（没设时是文档里的默认口令，只在自己的电脑上用）；
// 已有账号时保持原样，除非环境变量里给了新的口令。细节见 lib/adminSeed.ts
// 客户名单是业务数据、不随公开仓库提供：文件不在时只建角色与管理员，并写明没有建客户
const root = path.resolve(process.cwd(), '../..')

const payload = await getPayloadClient()

// 内置的四个角色是预置数据：全新数据库由迁移写入，这里只补缺失的（管理员调整过的不覆盖）
const rolesCreated = await ensureBuiltInRoles(payload)
const admin = await ensureInitialAdmin(payload)

// 只放过「文件不存在」：读不了或内容不是名单，仍然是错，照常报出来
const clientListFile = path.join(root, 'json/Client_Name_Lib.json')
const clientListRaw = await readFile(clientListFile, 'utf8').catch((error: unknown) => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
  throw error
})
const clientList = (clientListRaw === null ? [] : (JSON.parse(clientListRaw) as string[])).filter(
  // 过滤旧客户端下拉框的占位项
  (name) => name.trim() && name !== '--选择客户--' && name !== '新增客户',
)
if (clientListRaw === null) {
  console.error(`[seed:dev] 找不到客户名单 ${clientListFile}（业务数据，不随公开仓库提供）：只建了角色与管理员，没有建客户`)
}
let customersCreated = 0
for (const [index, name] of clientList.entries()) {
  let code = name.replace(/[^\w]+/g, '_').toUpperCase()
  // 纯中文名清洗后不含字母数字，会相互碰撞（此前导致中文客户全部丢失）；退化为确定性序号编码
  if (!/[A-Z0-9]/.test(code)) code = `CUST-${String(index + 1).padStart(3, '0')}`
  const exists = await payload.find({
    collection: 'customers',
    where: { or: [{ code: { equals: code } }, { name: { equals: name } }] },
    limit: 1,
    overrideAccess: true,
  })

  if (exists.docs[0]) continue
  await payload.create({
    collection: 'customers',
    data: { name, code, status: 'active' },
    overrideAccess: true,
  })
  customersCreated += 1
}

console.log(
  JSON.stringify(
    {
      adminEmail: admin.email,
      adminCreated: admin.created,
      // 口令从哪里来（env / default），以及这一次有没有按环境变量重置；不输出口令本身
      adminPasswordSource: admin.passwordSource,
      adminPasswordReset: admin.passwordReset,
      rolesCreated,
      customersCreated,
      // 客户从哪份名单建的；名单文件不在时是 null（这时没有建客户）
      customersSource: clientListRaw === null ? null : 'json/Client_Name_Lib.json',
    },
    null,
    2,
  ),
)
process.exit(0)
