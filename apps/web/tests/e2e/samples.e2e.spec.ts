import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { getPayload } from 'payload'
import Redis from 'ioredis'

import config from '../../src/payload.config.js'
import { bomSamplesDir, listBomSamples, type BomSample } from '../../src/lib/samples/bomSamples'
import { login } from '../helpers/login'
import { removeImportedByJob } from '../helpers/removeImportedByJob'
import { seedTestUser } from '../helpers/seedUser'

const serverURL = 'http://localhost:3000'

// 用哪两份示例、行数是多少，都从示例清单里读，不在这里写死文件名（默认的示例目录是仓库里的虚构示例包 samples/bom；
// 示例目录里没有置顶的示例时整组跳过：示例目录被 AUTOBOM_SAMPLE_BOM_DIR 指到了别处、那边没有清单）
type Chosen = {
  // 推荐示例里行数最少的一份（仓库的示例包里是不预置的那一份，48 行）：导入加匹配在端到端的时间里跑得完
  main: BomSample
  // 置顶示例里清单写了归属客户的一份（只用来看「选了示例客户自动切过去」，不提交）
  withCustomer: BomSample
  // withCustomer 的归属客户在库里的 ID（库里没有同名客户时由这里建一个）
  withCustomerId: string
  // 提交导入用的客户：这里自己建的一个没有导入配置的客户
  submitCustomerId: string
}
let chosen: Chosen | null = null
// 这个剧本把一份真实的示例导进开发库：任务一建成就记下 ID，收尾时按它把这一次导进来的东西删掉（见 afterAll）
let seededJobId = ''
// 这里建出来的客户，收尾时按 ID 删掉；库里原有的客户不动
const createdCustomerIds: string[] = []

// 上传页「用示例文件试一试」：选一份示例 → 取回来放进上传流程 → 任务完成 → BOM 的行数与示例一致。
// 导入、去重、审计与手工上传是同一条路，所以这里只多验证「示例的那一段」：清单、取文件、提交的是示例的字节。
// 需要 Postgres + Redis + worker 进程；Redis 不可达时整组跳过
test.describe('示例 BOM：上传页用示例文件试一试', () => {
  test.beforeAll(async () => {
    const redis = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:16379', {
      lazyConnect: true,
      connectTimeout: 2000,
      maxRetriesPerRequest: 0,
    })
    const ok = await redis.connect().then(() => redis.ping()).catch(() => false)
    try {
      await redis.disconnect()
    } catch {
      // 断开失败可忽略
    }
    test.skip(!ok, 'Redis 不可达：导入要走队列（worker 进程）')

    const recommended = (await listBomSamples()).filter((sample) => sample.recommended)
    test.skip(recommended.length === 0, '示例目录里没有置顶的示例')
    const rowsOf = (sample: BomSample) => sample.rows ?? Number.MAX_SAFE_INTEGER
    const main = [...recommended].sort((left, right) => rowsOf(left) - rowsOf(right) || left.size - right.size)[0]!
    const withCustomer = recommended.find((sample) => sample.customer && sample.relPath !== main.relPath) ?? recommended.find((sample) => sample.customer)
    // test.skip 不会让类型收窄，跳过之后再把「选到了」说清楚
    const withCustomerName = withCustomer?.customer
    test.skip(!withCustomerName, '置顶的示例里没有带归属客户的示例')
    if (!withCustomer || !withCustomerName) throw new Error('没有选到带归属客户的示例')

    await seedTestUser()
    const payload = await getPayload({ config })
    // 客户编码必填且唯一，直接用客户名称当编码（与 pnpm seed:e2e 相同）
    const ensureCustomer = async (name: string) => {
      const found = await payload.find({ collection: 'customers', where: { name: { equals: name } }, limit: 1, depth: 0, overrideAccess: true })
      if (found.docs[0]) return String(found.docs[0].id)
      const created = await payload.create({ collection: 'customers', data: { name, code: name, status: 'active' } as never, overrideAccess: true })
      createdCustomerIds.push(String(created.id))
      return String(created.id)
    }
    chosen = {
      main,
      withCustomer,
      withCustomerId: await ensureCustomer(String(withCustomer.customer)),
      submitCustomerId: await ensureCustomer(`e2e-samples-${Date.now().toString(36)}`),
    }
  })

  test.afterAll(async () => {
    // 哈希相同的 BOM 会被判成重复：不清掉，下一次就导不进同一个客户
    const importJobId = seededJobId
    if (!importJobId && createdCustomerIds.length === 0) return
    const payload = await getPayload({ config })
    if (importJobId) await removeImportedByJob(payload, importJobId)
    for (const id of createdCustomerIds) {
      await payload.delete({ collection: 'customers', id, overrideAccess: true }).catch((error: unknown) => {
        // 删不掉不掩盖导入那一段的结论，但要说出来：库里会留下这个用例建的客户
        console.warn(`[samples.e2e] 删不掉本用例建的客户 ${id}：${error instanceof Error ? error.message : String(error)}`)
      })
    }
    createdCustomerIds.length = 0
  })

  test('没有公开试用账号的部署里 /demo 是 404，顶栏没有「在线演示」', async ({ page }) => {
    const response = await page.goto(`${serverURL}/demo`)
    expect(response?.status()).toBe(404)
    await page.goto(serverURL)
    await expect(page.getByRole('link', { name: '在线演示' })).toHaveCount(0)
  })

  test('选一份示例 → 上传 → 任务完成 → BOM 的行数与示例一致；「换回自己的文件」之后文件框又是必填', async ({ page }) => {
    const picked = chosen
    if (!picked?.withCustomer.customer) throw new Error('没有选到示例：示例目录里要有置顶的示例，其中一份带归属客户')
    const { main, withCustomer, withCustomerId, submitCustomerId } = picked
    await login({ page, serverURL, user: { email: 'dev@autobom.local', password: 'TestPassword123!' } })
    await page.goto(`${serverURL}/bom-import`)

    // 1) 清单：置顶的一组在最前，示例文件那一块在页面上（仓库的示例包四份都置顶，没有第二组）
    const block = page.getByTestId('import-samples')
    await expect(block).toBeVisible()
    const groups = await page.getByTestId('sample-select').locator('optgroup').evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptGroupElement).label))
    expect(groups[0]).toBe('推荐示例')

    // 1b) 置顶的示例在清单里写明了归属客户：选了那一份，客户自动切到它的归属客户，页面写明换了客户
    //     （清单里写的是客户名，库里有叫这个名字的客户才切；没有的由 beforeAll 建好）
    expect(withCustomer.customer, '这一份示例的清单里要写归属客户').toBeTruthy()
    expect(await page.locator('#customerId').inputValue()).toBe('')
    await page.getByTestId('sample-select').selectOption({ label: withCustomer.file })
    await page.getByTestId('sample-use-btn').click()
    await expect(page.getByTestId('sample-customer')).toContainText(String(withCustomer.customer))
    await expect(page.locator('#customerId')).toHaveValue(withCustomerId)

    // 2) 选用：取回来之后页面写明选的是哪一份，文件框不再必填。
    //    这一份的归属客户：库里有叫这个名字的客户就切过去，没有就保持不动、也不出「换了客户」的说明
    await page.getByTestId('sample-select').selectOption({ label: main.file })
    await page.getByTestId('sample-use-btn').click()
    await expect(page.getByTestId('sample-selected')).toContainText(main.file)
    const mainCustomer = main.customer
      ? await getPayload({ config }).then((payload) =>
          payload.find({ collection: 'customers', where: { name: { equals: main.customer! } }, limit: 1, depth: 0, overrideAccess: true }),
        )
      : null
    if (mainCustomer?.docs[0]) {
      await expect(page.locator('#customerId')).toHaveValue(String(mainCustomer.docs[0].id))
      await expect(page.getByTestId('sample-customer')).toContainText(String(main.customer))
    } else {
      await expect(page.getByTestId('sample-customer')).toHaveCount(0)
      await expect(page.locator('#customerId')).toHaveValue(withCustomerId)
    }
    expect(await page.locator('#file').evaluate((node) => (node as HTMLInputElement).required)).toBe(false)
    // 「下载这份示例」给的就是同一份文件：真实点击链接，接住浏览器收到的下载，与磁盘上的文件比哈希
    const sampleBytes = readFileSync(path.join(bomSamplesDir(), ...main.relPath.split('/')))
    const downloaded = page.waitForEvent('download')
    await page.getByRole('link', { name: '下载这份示例' }).click()
    const stream = await (await downloaded).createReadStream()
    if (!stream) throw new Error('没有拿到下载的内容')
    const hash = createHash('sha256')
    for await (const chunk of stream) hash.update(chunk)
    expect(hash.digest('hex')).toBe(createHash('sha256').update(sampleBytes).digest('hex'))

    // 3) 换回自己的文件：提示消失，文件框恢复必填
    await page.getByTestId('sample-clear-btn').click()
    await expect(page.getByTestId('sample-selected')).toHaveCount(0)
    expect(await page.locator('#file').evaluate((node) => (node as HTMLInputElement).required)).toBe(true)

    // 4) 再选回来并提交：走的是正常上传（客户用这里自己建的那个，没有导入配置，不会滤掉示例的表头）
    await page.getByTestId('sample-select').selectOption({ label: main.file })
    await page.getByTestId('sample-use-btn').click()
    await expect(page.getByTestId('sample-selected')).toBeVisible()
    await page.selectOption('#customerId', submitCustomerId)
    await page.click('button[type="submit"]')
    await expect(page.getByText('任务已创建并进入 BOM 转化队列。')).toBeVisible({ timeout: 60_000 })
    const detailHref = await page.getByRole('link', { name: '查看任务详情' }).getAttribute('href')
    seededJobId = String(detailHref).split('/').pop()!

    // 5) 等任务完成：源文件的哈希与磁盘上的示例一致，BOM 的行数与清单里写的一致
    const payload = await getPayload({ config })
    let job: Record<string, unknown> | null = null
    for (let attempt = 0; attempt < 90; attempt += 1) {
      job = (await payload.findByID({ collection: 'import-jobs', id: seededJobId, depth: 0, overrideAccess: true }).catch(() => null)) as Record<string, unknown> | null
      if (job?.status === 'completed' || job?.status === 'failed') break
      await page.waitForTimeout(2000)
    }
    expect(job?.status, `导入任务：${JSON.stringify(job?.errorDetails ?? '')}`).toBe('completed')
    expect(job?.sourceHash).toBe(createHash('sha256').update(sampleBytes).digest('hex'))
    const sourceFile = await payload.findByID({ collection: 'stored-files', id: String(job?.sourceFile), depth: 0, overrideAccess: true })
    expect(sourceFile.originalFilename).toBe(main.file)
    const bomFileId = String((job?.finalStats as Record<string, unknown> | undefined)?.bomFile ?? '')
    expect(bomFileId).not.toBe('')
    const importedRows = (await payload.count({ collection: 'bom-rows', where: { bomFile: { equals: bomFileId } } })).totalDocs
    // 清单里写了行数的（置顶的示例都核实过能导入）：行数一致；没写的只要求导进来了
    if (main.rows !== null) expect(importedRows).toBe(main.rows)
    else expect(importedRows).toBeGreaterThan(0)
    const audit = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ action: { equals: 'upload_bom' } }, { targetId: { equals: seededJobId } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(audit.totalDocs).toBe(1)
  })
})
