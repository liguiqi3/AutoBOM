import { test, expect } from '@playwright/test'
import { getPayload } from 'payload'
import Redis from 'ioredis'

import config from '../../src/payload.config.js'
import { cleanupE2eArtifacts } from '../helpers/cleanupE2eArtifacts'
import { login } from '../helpers/login'
import { seedTestUser } from '../helpers/seedUser'
import { makeFixtureBom } from '../helpers/makeFixtureBom'
import { sameOriginHeaders } from '../helpers/sameOriginHeaders'

const serverURL = 'http://localhost:3000'

// 全链路剧本（PRD §20.3）：上传 BOM → 队列任务完成 → 详情行/候选 → 人工确认 → 异步导出
// 需要 Postgres + Redis + worker 进程；Redis 不可达时整组跳过
test.describe('BOM 全链路（上传→确认→导出）', () => {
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
      // 断开失败可忽略（ioredis 的 disconnect 在部分状态下不返回 Promise）
    }
    test.skip(!ok, 'Redis 不可达：全链路剧本需要队列（worker 进程）')

    // 与 dev server/worker 并发 boot（push 模式 DDL）可能短暂打断连接池，重试兜底
    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await seedTestUser()
        lastError = null
        break
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, 3000))
      }
    }
    if (lastError) throw lastError
  })

  test.afterAll(async () => {
    // 剧本会产生业务记录（人工确认），按产品语义改用禁用而非删除
    const payload = await getPayload({ config })
    const existing = await payload.find({
      collection: 'users',
      where: { email: { equals: 'dev@autobom.local' } },
      limit: 1,
      overrideAccess: true,
    })
    if (existing.docs[0]) {
      await payload
        .update({ collection: 'users', id: existing.docs[0].id, data: { status: 'disabled' }, overrideAccess: true })
        .catch(() => undefined)
    }
    // 剧本造出的 BOM 夹具数据（e2e-bom-*）及其行/候选/确认/运行/任务一并清理，避免开发库被测试数据淹没
    await cleanupE2eArtifacts().catch(() => undefined)
  })

  test('上传→任务完成→详情确认候选→生成导出文件', async ({ page }) => {
    const payload = await getPayload({ config })
    const bomFile = await makeFixtureBom()

    await login({
      page,
      serverURL,
      user: { email: 'dev@autobom.local', password: 'TestPassword123!' },
    })

    // 1) 上传
    await page.goto(`${serverURL}/bom-import`)
    // Everfield 无默认导入配置（Aurora 的默认配置 headerRow=5 会过滤单行表头 fixture）
    await page.selectOption('#customerId', { label: 'Everfield' })
    await page.setInputFiles('#file', bomFile)
    await page.click('button[type="submit"]')
    await expect(page.getByText('任务已创建并进入 BOM 转化队列。')).toBeVisible({ timeout: 60_000 })
    const detailHref = await page.getByRole('link', { name: '查看任务详情' }).getAttribute('href')
    // 任务详情是工作台页面（v0.14.0 起在 /import-jobs/ 下，不再挂在 /admin/ 里）
    expect(detailHref).toMatch(/^\/import-jobs\/.+$/)
    const importJobId = String(detailHref).split('/').pop()!

    // 2) 轮询任务完成（worker 消费 import-queue）
    let job: any = null
    for (let i = 0; i < 60; i += 1) {
      job = await payload.findByID({ collection: 'import-jobs', id: importJobId, overrideAccess: true }).catch(() => null)
      if (job?.status === 'completed') break
      if (job?.status === 'failed') throw new Error(`导入任务失败：${JSON.stringify(job.errorDetails)}`)
      await page.waitForTimeout(2000)
    }
    expect(job?.status).toBe('completed')
    const newBomFileId = String((job.finalStats as any)?.bomFile || '')

    // 3) 详情页：原始行 + 候选确认（v0.5.1 详情重构后按钮文案为「确认」）
    await page.goto(`${serverURL}/bom/${newBomFileId}`)
    await expect(page.getByText('RC0603FR-071KL').first()).toBeVisible()
    // 工具栏文案不得出现模板字符串字面量（历史上按钮文案被当作 JSX 文本渲染出反引号）
    expect(await page.locator('.inline-action').innerText()).not.toContain('`')
    await page.getByRole('tab', { name: '候选料' }).click()
    const confirmButton = page.getByRole('button', { name: '确认', exact: true }).first()
    await expect(confirmButton).toBeVisible({ timeout: 30_000 })
    await confirmButton.click()

    // 4) 人工确认记录落库（追加式），且审计日志记录了操作人（PRD §9.4 人工确认可回溯）
    let reviewCount = 0
    for (let i = 0; i < 30; i += 1) {
      const reviews = await payload.find({
        collection: 'bom-row-reviews',
        where: { matchingRun: { equals: String((job.finalStats as any)?.matchingRun) } },
        limit: 0,
        overrideAccess: true,
      })
      reviewCount = reviews.totalDocs
      if (reviewCount > 0) break
      await page.waitForTimeout(1000)
    }
    expect(reviewCount).toBeGreaterThan(0)

    const review = await payload.find({
      collection: 'bom-row-reviews',
      where: { matchingRun: { equals: String((job.finalStats as any)?.matchingRun) } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const reviewId = String(review.docs[0]?.id || '')
    const actor = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetType: { equals: 'bom-row-reviews' } }, { targetId: { equals: reviewId } }] },
      limit: 5,
      depth: 0,
      overrideAccess: true,
    })
    const reviewerId = String(review.docs[0]?.reviewedBy || '')
    expect(reviewerId).not.toBe('')
    expect(actor.docs.map((log) => String(log.actor))).toContain(reviewerId)

    // 5) 异步导出（export-queue）：请求上下文共享登录态，直接断言受理结果
    const exportResponse = await page.request.post(`${serverURL}/api/bom/${newBomFileId}/export`, { headers: sameOriginHeaders(serverURL) })
    const exportBody = (await exportResponse.json().catch(() => ({}))) as { success?: boolean; message?: string }
    if (!exportResponse.ok() || !exportBody.success) {
      throw new Error(`导出受理失败：HTTP ${exportResponse.status()} ${exportBody.message ?? ''}`)
    }
    let conversionFile = ''
    for (let i = 0; i < 45; i += 1) {
      const runs = await payload.find({
        collection: 'matching-runs',
        where: { bomFile: { equals: newBomFileId } },
        sort: '-createdAt',
        limit: 1,
        overrideAccess: true,
      })
      const stats = (runs.docs[0] as any)?.stats || {}
      if (typeof stats.conversionFile === 'string' && stats.conversionFile) {
        conversionFile = stats.conversionFile
        break
      }
      await page.waitForTimeout(2000)
    }
    expect(conversionFile).not.toBe('')

    // 5b) 导出语言随请求走：不带语言的那次是中文；指定英文的那一次，文件名与运行统计里记的语言都是英文
    let exportedName = ''
    {
      const runs = await payload.find({
        collection: 'matching-runs',
        where: { bomFile: { equals: newBomFileId } },
        sort: '-createdAt',
        limit: 1,
        overrideAccess: true,
      })
      exportedName = String((runs.docs[0] as any)?.stats?.conversionFilename || '')
    }
    expect(exportedName).toMatch(/-BOM转化结果\.xlsx$/)
    const englishExport = await page.request.post(`${serverURL}/api/bom/${newBomFileId}/export`, { headers: sameOriginHeaders(serverURL), data: { locale: 'en' } })
    expect(englishExport.ok()).toBe(true)
    let englishName = ''
    for (let i = 0; i < 45; i += 1) {
      const runs = await payload.find({
        collection: 'matching-runs',
        where: { bomFile: { equals: newBomFileId } },
        sort: '-createdAt',
        limit: 1,
        overrideAccess: true,
      })
      const stats = (runs.docs[0] as any)?.stats || {}
      if (stats.exportLocale === 'en' && typeof stats.conversionFilename === 'string') {
        englishName = stats.conversionFilename
        break
      }
      await page.waitForTimeout(2000)
    }
    expect(englishName).toMatch(/-BOM conversion result\.xlsx$/)

    // 6) 刷新后下载入口可见（v0.5.1 重构后文案为「⬇ 下载转化结果」）
    await page.reload()
    await expect(page.getByRole('link', { name: /下载转化结果/ })).toBeVisible({ timeout: 30_000 })

    // 6b) 行的状态筛选在服务端生效，可直接用链接打开（工作台「去确认」即走此入口）
    await page.goto(`${serverURL}/bom/${newBomFileId}?status=confirmed`)
    await expect(page.locator('tbody tr')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.locator('tbody .status').first()).toHaveText('已确认')
    await page.goto(`${serverURL}/bom/${newBomFileId}?status=rejected`)
    await expect(page.getByText('当前筛选范围内没有 BOM 行。')).toBeVisible({ timeout: 30_000 })

    const firstRunId = String((job.finalStats as any)?.matchingRun)

    // 6a) 手工绑定：行内面板带物料搜索建议，选中建议后绑定
    await page.goto(`${serverURL}/bom/${newBomFileId}`)
    await page.getByRole('tab', { name: /原始行/ }).click()
    await page.getByRole('button', { name: '绑定', exact: true }).first().click()
    const bindPanel = page.locator('.bind-panel')
    await expect(bindPanel).toBeVisible()
    await bindPanel.locator('input').fill('RC0603FR-071KL')
    await bindPanel.locator('.bind-option').first().waitFor({ state: 'visible', timeout: 15_000 })
    await bindPanel.locator('.bind-option').first().click()
    await bindPanel.getByRole('button', { name: '绑定', exact: true }).click()
    await expect(bindPanel).toHaveCount(0, { timeout: 15_000 })
    const boundReviews = await payload.find({
      collection: 'bom-row-reviews',
      where: { and: [{ matchingRun: { equals: firstRunId } }, { action: { equals: 'manual_bind' } }] },
      limit: 0,
      overrideAccess: true,
    })
    expect(boundReviews.totalDocs).toBe(1)

    // 6c) 批量确认首选候选：其余「已匹配未确认」的行一次性确认为各自的第 1 候选
    const bulkResponse = await page.request.post(`${serverURL}/api/bom/${newBomFileId}/review-bulk`, { headers: sameOriginHeaders(serverURL) })
    const bulk = (await bulkResponse.json().catch(() => ({}))) as { success?: boolean; confirmed?: number; message?: string }
    if (!bulkResponse.ok() || !bulk.success) throw new Error(`批量确认失败：HTTP ${bulkResponse.status()} ${bulk.message ?? ''}`)
    expect(bulk.confirmed ?? 0).toBeGreaterThanOrEqual(1)
    let confirmedCount = 0
    for (let i = 0; i < 15; i += 1) {
      confirmedCount = (await payload.count({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: newBomFileId } }, { currentStatus: { equals: 'confirmed' } }] }, overrideAccess: true })).totalDocs
      if (confirmedCount >= 2) break
      await page.waitForTimeout(1000)
    }
    expect(confirmedCount).toBeGreaterThanOrEqual(2)
    const stillMatched = await payload.count({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: newBomFileId } }, { currentStatus: { equals: 'matched' } }] }, overrideAccess: true })
    expect(stillMatched.totalDocs).toBe(0)

    // 7) 重跑匹配：候选结果未变化的行沿用此前的人工确认，不丢失确认结论
    const rerunResponse = await page.request.post(`${serverURL}/api/matching-runs/${firstRunId}/rerun`, { headers: sameOriginHeaders(serverURL) })
    expect(rerunResponse.ok()).toBe(true)
    let rerunId = ''
    for (let i = 0; i < 45; i += 1) {
      const runs = await payload.find({
        collection: 'matching-runs',
        where: { bomFile: { equals: newBomFileId } },
        sort: '-createdAt',
        limit: 1,
        overrideAccess: true,
      })
      const latest = runs.docs[0] as unknown as { id: string; status: string; stats?: { carriedReviews?: number }; errorMessage?: string }
      if (latest?.id !== firstRunId && latest?.status === 'completed') {
        rerunId = latest.id
        expect(latest.stats?.carriedReviews).toBe(confirmedCount)
        break
      }
      if (latest?.id !== firstRunId && latest?.status === 'failed') {
        throw new Error(`重跑匹配失败：${latest.errorMessage}`)
      }
      await page.waitForTimeout(2000)
    }
    expect(rerunId).not.toBe('')
    const carried = await payload.find({ collection: 'bom-row-reviews', where: { matchingRun: { equals: rerunId } }, limit: 0, overrideAccess: true })
    expect(carried.totalDocs).toBe(confirmedCount)
    const confirmedRows = await payload.find({
      collection: 'bom-rows',
      where: { and: [{ bomFile: { equals: newBomFileId } }, { currentStatus: { equals: 'confirmed' } }] },
      limit: 0,
      overrideAccess: true,
    })
    expect(confirmedRows.totalDocs).toBe(confirmedCount)
  })

  // 上传页的文件框换成「按钮 + 文件名」之后，别的剧本都是直接给文件框赋值，没有经过按钮本身；
  // 这一条真实点击按钮，确认点得到文件框、系统会弹出选择框（浏览器用文件选择事件代替）。
  test('上传页的文件按钮点得开系统的文件选择框，选完显示文件名与大小', async ({ page }) => {
    const bomFile = await makeFixtureBom()
    await login({
      page,
      serverURL,
      user: { email: 'dev@autobom.local', password: 'TestPassword123!' },
    })

    await page.goto(`${serverURL}/bom-import`)
    const picker = page.locator('.file-pick')
    await expect(picker).toBeVisible()
    await expect(picker.locator('.button')).toHaveText('选择文件')

    // 按钮上没有任何东西拦截点击时，落在按钮正中的应当是铺在上面的那个透明文件框
    const box = await picker.locator('.button').boundingBox()
    if (!box) throw new Error('找不到上传页的文件按钮')
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, centre)).toBe('file')

    // 选择框的处理器要在点击之前注册，否则点击之后事件已经发完了
    const chooserPromise = page.waitForEvent('filechooser')
    await page.mouse.click(centre.x, centre.y)
    const chooser = await chooserPromise
    expect(chooser.isMultiple()).toBe(false)
    await chooser.setFiles(bomFile)

    await expect(picker.locator('.button')).toHaveText('重新选择')
    await expect(picker.locator('.muted')).toContainText(String(bomFile.split(/[\\/]/).pop()))
    // 不足 1 MB 的按 KB 显示，不写成「0.007 MB」
    await expect(picker.locator('.muted')).toHaveText(/ \d+ KB$/)
  })
})
