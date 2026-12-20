import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTypescript from 'eslint-config-next/typescript'

const eslintConfig = [
  ...nextVitals,
  ...nextTypescript,
  {
    rules: {
      '@typescript-eslint/ban-ts-comment': 'warn',
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          vars: 'all',
          args: 'after-used',
          ignoreRestSiblings: false,
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^(_|ignore)',
        },
      ],
    },
  },
  {
    ignores: [
      '.next/**',
      'node_modules/**',
      // 文档站（apps/docs）的构建产物：压缩过的第三方脚本，不属于本包的源码
      'public/docs/**',
      // 原样入库的上游代码（InteractiveHtmlBom v2.12.0 及随行组件）：一个字节不改，
      // 逐文件 SHA-256 由 vendorIbom.test.ts 钉住，lint 规则对它们不适用
      'public/vendor/**',
      // 测试产物：覆盖率报告与端到端的报告、失败现场
      'coverage/**',
      'playwright-report/**',
      'test-results/**',
      'src/payload-types.ts',
      'src/payload-generated-schema.ts',
      'src/app/(payload)/admin/importMap.js',
    ],
  },
]

export default eslintConfig
