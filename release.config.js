// semantic-release 配置：只对 main 分支生效，由 .github/workflows/ci.yml 的 release 任务在全部检查通过后调用。
// 版本号完全由合并进 main 的提交信息决定（Conventional Commits）：
//   fix / perf → 修订号，feat → 次版本，BREAKING CHANGE / 类型后加 ! → 主版本，其它类型不发布。
// 标签沿用仓库已有的 v<版本号> 格式。提交信息规范见 apps/docs/docs/contribute/commits-releases.md 与 docs/文档规范.md

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// 更新日志一律用中文。预设（conventional-changelog-angular）的转换函数把提交类型映射成英文小节名
// （Features、Bug Fixes…），脚注里的小节叫 BREAKING CHANGES；这里接着它跑，只把小节名换成中文，
// 其余（短哈希、提交链接、议题引用、排序）都沿用预设的做法。预设包是发布插件的间接依赖，从 semantic-release 的位置逐级解析。
const SECTION_TITLES = {
  Features: '新功能',
  'Bug Fixes': '缺陷修复',
  'Performance Improvements': '性能改进',
  Reverts: '回滚',
  Documentation: '文档',
  Styles: '代码风格',
  'Code Refactoring': '代码重构',
  Tests: '测试',
  'Build System': '构建系统',
  'Continuous Integration': '持续集成',
}
const requireFromRoot = createRequire(import.meta.url)
const requireFromRelease = createRequire(requireFromRoot.resolve('semantic-release'))
const requireFromGenerator = createRequire(requireFromRelease.resolve('@semantic-release/release-notes-generator'))
const angularPreset = await import(pathToFileURL(requireFromGenerator.resolve('conventional-changelog-angular')).href)
const presetTransform = (await angularPreset.default()).writer.transform

/** @type {import('semantic-release').GlobalConfig} */
export default {
  branches: ['main'],
  plugins: [
    '@semantic-release/commit-analyzer',
    [
      '@semantic-release/release-notes-generator',
      {
        // 自动生成的发布说明与更新日志带上提交正文：来龙去脉写在正文里（中文），只列标题的话一个版本只有两三行。
        // 默认模板只输出标题这一行
        writerOpts: {
          transform: (commit, context) => {
            const next = presetTransform(commit, context)
            if (!next) return next
            return {
              ...next,
              type: SECTION_TITLES[next.type] ?? next.type,
              notes: next.notes.map((note) => ({ ...note, title: '不兼容变更' })),
            }
          },
          commitPartial: [
            '* {{#if scope}}**{{scope}}:** {{/if}}{{#if subject}}{{{subject}}}{{else}}{{header}}{{/if}}',
            '',
            '{{#if body}}{{{body}}}',
            '',
            '{{/if}}',
          ].join('\n'),
        },
      },
    ],
    // 更新日志：自动生成的版本条目追加在 docs/releases/CHANGELOG.md 顶部，手写的中文发布说明保留在下方
    ['@semantic-release/changelog', { changelogFile: 'docs/releases/CHANGELOG.md' }],
    // 把新版本号写进各工作区包的 package.json（应用侧栏显示的版本取自 apps/web/package.json）
    ['@semantic-release/exec', { prepareCmd: 'node scripts/release/sync-version.js ${nextRelease.version}' }],
    [
      '@semantic-release/git',
      {
        assets: ['package.json', 'apps/web/package.json', 'docs/releases/CHANGELOG.md'],
        // [skip ci]：发布提交不需要再触发一轮流水线
        message: 'chore(release): v${nextRelease.version} [skip ci]',
      },
    ],
    '@semantic-release/github',
  ],
}
