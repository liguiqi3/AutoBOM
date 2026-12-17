import { defineConfig, devices } from '@playwright/test'

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
import 'dotenv/config'

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests/e2e',
  // 整轮跑完后统一处理共用的测试账号（能删就删，删不掉就停用）；各个用例文件只在开头做种子
  globalTeardown: './tests/helpers/globalTeardown.ts',
  // dev 模式（webpack）首次路由编译较慢，放宽单测超时
  timeout: 120_000,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* 用例共享同一种子用户（dev@autobom.local），必须串行执行 */
  workers: 1,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  // 本地只出 HTML 报告；CI 上在日志里逐条输出结果（直接看得到失败原因），并另存 HTML 报告作为附件
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/test-configuration#use-options */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    // baseURL: 'http://localhost:3000',

    /* Collect trace and screenshot when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], channel: 'chromium' },
    },
  ],
  // 本地没起服务时用 dev 模式拉起应用；CI 里流水线已用生产模式启动应用与 Worker，端口被占用时直接复用。
  // 服务由别处启动的场合（CI 的测试作业、本机按镜像方式起的检查）务必设 PLAYWRIGHT_NO_WEBSERVER=1：
  // 服务明明在跑、Playwright 却误判成「没起来」时，它会再拉起一个 `pnpm dev`（落到别的端口），
  // 而开发模式会按集合配置推送表结构，把迁移建、但集合配置里没有的东西删掉（2026-11-27 模糊检索的索引就这么丢过一次）。
  // 设了这个变量就只复用已有服务，服务不在时直接失败
  webServer: process.env.PLAYWRIGHT_NO_WEBSERVER
    ? undefined
    : {
        command: 'pnpm dev',
        reuseExistingServer: true,
        url: 'http://localhost:3000',
      },
})
