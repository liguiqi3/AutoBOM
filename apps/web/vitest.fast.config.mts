import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'

// 不依赖数据库与 Redis 的测试：导入器夹具回归与源码里的单元测试。
// verify:fixtures 用它，所以 CI 的质量检查作业可以在没有数据库的情况下最先出结果。
// 需要数据库的集成测试（tests/int）由 test:int 在迁移之后负责，见 vitest.config.mts
export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['../../packages/core/src/**/*.test.ts', '../../packages/importers/src/**/*.test.ts', 'src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/.next/**', '**/dist/**'],
  },
})
