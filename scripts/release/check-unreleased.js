import { execFileSync } from 'node:child_process'

// 发布流水线的前置检查：列出上个版本以来「不会触发发布」的提交并给出提醒。
// 带 feat / fix 类型的提交缺失时，semantic-release 不会发版，而这通常是因为提交信息忘了写类型前缀——
// 与其让一次包含修复的合并悄悄不发版，不如在流水线里明确提示。只提醒，不阻断。
// 用法：node scripts/release/check-unreleased.js

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const tag = git('tag', '--list', 'v[0-9]*', '--sort=-v:refname', '--merged', 'HEAD').split('\n')[0]
if (!tag) {
  console.log('没有找到已有的版本标签，首个版本的发布不受影响。')
  process.exit(0)
}

const commits = git('log', '--format=%H%x1f%s', `${tag}..HEAD`)
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [hash, ...subject] = line.split('\x1f')
    return { hash, subject: subject.join('\x1f') }
  })

// 会触发发布的提交类型（与 semantic-release 的默认规则一致）
const releasable = /^(feat|fix|perf)(\([^)]*\))?!?:\s/
const hotfix = commits.filter((commit) => releasable.test(commit.subject))
const other = commits.filter((commit) => !releasable.test(commit.subject))

console.log(`上个版本：${tag}（${git('describe', '--tags', '--abbrev=0').includes(tag) ? '最新' : '非最新'}）`)
console.log(`此后的提交：${commits.length} 条，其中会触发发布的 ${hotfix.length} 条。`)

if (commits.length > 0 && hotfix.length === 0) {
  // 合并提交与版本号提交本来就不该触发发布，排除后再看剩下的
  const suspicious = other.filter((commit) => !/^chore\(release\):/.test(commit.subject))
  if (suspicious.length > 0) {
    const list = suspicious.map((commit) => `  ${commit.hash.slice(0, 8)} ${commit.subject}`).join('\n')
    console.log(
      `::warning::上个版本以来没有任何带 feat / fix / perf 类型的提交，本次不会发布新版本。如果其中有功能或修复，请确认提交信息符合 Conventional Commits：\n${list}`,
    )
  }
}
