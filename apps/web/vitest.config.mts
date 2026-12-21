import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'

// 完整测试集：源码单元测试、导入器夹具回归，以及需要数据库（配置了 S3 时还需要对象存储）的集成测试。
// 集成测试假定表结构已经存在：先 pnpm migrate，或启动过 dev server。
// 不依赖数据库的子集见 vitest.fast.config.mts
export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    // 每个集成测试文件都会起一个 Payload 实例（自带连接池），默认按核数开 worker：核多的机器上（24 核同时开二十多个）
    // 超过 PostgreSQL 默认的 100 个连接（sorry, too many clients already），大批集成用例连锁失败。上限固定 4 个
    // （云端 CI 的运行器本来就是 4 核），与核数无关
    maxWorkers: 4,
    // 含真实数据库、对象存储、PBKDF2 与覆盖率插桩的集成套件，负载高时单条常超 5 秒；
    // 纯单元测试子集（vitest.fast.config.mts）保持 5 秒默认
    testTimeout: 30_000,
    include: ['tests/int/**/*.int.spec.ts', '../../packages/core/src/**/*.test.ts', '../../packages/importers/src/**/*.test.ts', 'src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/.next/**', '**/dist/**'],
    coverage: {
      // 只统计业务逻辑：各业务域模块（src/modules）里的匹配、导入、规则等，平台基础能力（src/lib），以及领域核心与导入器包。
      // 页面与组件由端到端用例覆盖，迁移与生成文件没有可断言的逻辑，都不计入
      include: ['src/modules/**/*.{ts,tsx}', 'src/lib/**/*.{ts,tsx}', '../../packages/core/src/**/*.ts', '../../packages/importers/src/**/*.ts'],
      reporter: ['text-summary', 'lcov'],
    },
  },
})
