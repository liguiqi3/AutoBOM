import { cleanupTestUser } from './seedUser'

/**
 * 整轮端到端跑完后执行一次（Playwright 的 globalTeardown，在全部用例之后）。
 * 各个用例文件只在开头做种子，只有一部分在结尾清理——共用账号最后是留是删，取决于哪个文件最后跑。
 * 这里统一收尾：能删就删；删不掉（账号已有业务记录，按约定保留历史归属）就停用。
 * 一轮跑完之后，库里不能留着一个口令写在仓库里、还处于启用状态的管理员账号
 */
export default async function globalTeardown(): Promise<void> {
  await cleanupTestUser()
}
