// 提交信息规范（Conventional Commits）。提交信息决定版本号（见 release.config.js），所以这不是建议而是要求。
// 会在两处执行：本地 git commit-msg 钩子（husky）与持续集成里的 commitlint 任务
// 语言：类型前缀（feat、fix…）与 BREAKING CHANGE: 这个标记保持英文，工具靠它们识别；标题与正文用中文
// （项目的文档一律用中文，自动生成的更新日志也是）。规范见 apps/docs/docs/contribute/commits-releases.md

/** @type {import('@commitlint/types').UserConfig} */
const config = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // 标题不受大小写规则约束（标题是中文；历史上用英文祈使句时也允许任意大小写）
    'subject-case': [0],
    // 标题最长 100 个字符；正文不限制行宽（中文正文没有可靠的断行位置）
    'header-max-length': [2, 'always', 100],
    'body-max-line-length': [0],
    // 正文与标题之间必须留空行
    'body-leading-blank': [2, 'always'],
  },
}

export default config
