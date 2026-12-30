#!/usr/bin/env node
// 零依赖的压测脚本：对着一个运行中的 AutoBOM，按「N 个并发用户浏览」与「N 个并发的 BOM 导入」各跑一遍，给出数字与是否通过。
//
//   pnpm loadtest -- --browse 20 --import 20 --duration 120 [--json report.json]
//
// 账号从环境变量读（口令不进命令行参数与报告）：LOADTEST_EMAIL 与 LOADTEST_PASSWORD。
// 账号要有「上传转化」权限点，导入场景用它能看到的所有客户轮流作为归属客户。
//
// 浏览场景：每个虚拟用户登录一次，然后在时长内循环访问一组页面与接口（页面是普通用户在工作台里能打开的那些，
//           外加 BOM 详情、复核台这类要用 ID 的详情页——ID 从各自的列表里取），每次之间随机停顿。
//           页面按整页请求算（等到正文传完），不含静态资源与浏览器水合时的请求，所以它比真人打开页面轻。
// 导入场景：N 份 BOM 同时提交（取示例清单里置顶的几份——它们都核实过能导入；轮流分给各个客户，并在文件末尾
//           附加一段标记，让每一份的哈希都不同——同一份文件、同一个客户只会被受理一次），等全部到达终态。
// 两个场景期间都有一个探针每两秒访问一次 /api/health。
//
// 通过口径（阈值都可以用参数改，报告里记着实际用的是多少）：
//   浏览——没有 5xx；非预期状态码不超过 1%；页面 p95 不超过 3 秒；接口 p95 不超过 2 秒；健康检查全部 200、p95 不超过 1.5 秒。
//   导入——全部受理；全部在超时之内完成，没有失败的任务；上传请求 p95 不超过 10 秒；健康检查同上。
//
// 注意：导入场景会在库里留下 N 份 BOM（报告里列出任务与 BOM 的 ID）。演示库压测之后用备份恢复；
//       不要在有真实数据的库上跑导入场景。默认只允许打本机地址，打别的地址要加 --i-mean-it。
import { readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import { randomUUID } from 'node:crypto'

const HELP = `用法：pnpm loadtest -- [选项]    （或 node apps/web/scripts/loadtest.mjs [选项]）

  --base <url>            应用的地址，默认 http://localhost:3000（或环境变量 LOADTEST_BASE）
  --email <邮箱>          登录账号；默认取环境变量 LOADTEST_EMAIL
  --password-env <名字>   口令所在的环境变量，默认 LOADTEST_PASSWORD
  --browse <人数>         浏览场景的并发用户数，默认 20；0 表示不跑
  --import <份数>         导入场景同时提交的份数，默认 20；0 表示不跑
  --duration <秒>         浏览场景的时长，默认 120
  --think <毫秒>          浏览场景每次请求之间的平均停顿，默认 1000（实际在 50% 到 150% 之间随机）
  --import-timeout <秒>   导入场景等全部完成的时限，默认 600
  --client-ip-prefix <前缀>  给每个虚拟用户一个不同的来源地址（203.0.113.1、203.0.113.2 …）
  --file <路径>           导入场景改用本地文件（可重复；不给就用示例清单里置顶的那几份）
  --no-salt               不在文件末尾附加标记（此时同一份文件、同一个客户只会被受理一次）
  --path <地址>           浏览场景除了默认的页面与接口，再访问这个地址（可重复；以 /api/ 开头的按接口算）
  --json <路径>           把完整报告写成 JSON
  --instances <地址,地址>  轮询的 Web 实例地址（逗号分隔，与本机地址一起轮询）：
                          浏览与健康探针按实例轮询分摊，用来压多实例部署；只给一个地址时行为与原来相同
  --i-mean-it             允许打非本机的地址

  通过口径的阈值（毫秒）：
  --page-p95 <毫秒>       页面 p95 的上限，默认 3000
  --api-p95 <毫秒>        接口 p95 的上限，默认 2000
  --health-p95 <毫秒>     健康检查 p95 的上限，默认 1500
  --upload-p95 <毫秒>     上传请求 p95 的上限，默认 10000
  --unexpected-pct <百分比>  浏览场景里非预期状态码占比的上限，默认 1
`

const parseArgs = (argv) => {
  const options = { browse: 20, import: 20, duration: 120, think: 1000, importTimeout: 600, files: [], paths: [], salt: true }
  const thresholds = { pageP95: 3000, apiP95: 2000, healthP95: 1500, uploadP95: 10000, unexpectedPct: 1 }
  const numeric = {
    '--browse': 'browse',
    '--import': 'import',
    '--duration': 'duration',
    '--think': 'think',
    '--import-timeout': 'importTimeout',
    '--page-p95': 'pageP95',
    '--api-p95': 'apiP95',
    '--health-p95': 'healthP95',
    '--upload-p95': 'uploadP95',
    '--unexpected-pct': 'unexpectedPct',
  }
  const target = { ...options, ...thresholds }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    // 经 pnpm 跑时命令行里会多一个「--」（pnpm loadtest -- --browse 20）
    if (arg === '--') continue
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--no-salt') options.salt = false
    else if (arg === '--i-mean-it') options.iMeanIt = true
    else if (numeric[arg]) {
      const value = Number(argv[(index += 1)])
      if (!Number.isFinite(value) || value < 0) throw new Error(`${arg} 要是非负数`)
      target[numeric[arg]] = value
    } else if (arg === '--file') options.files.push(argv[(index += 1)])
    else if (arg === '--path') options.paths.push(argv[(index += 1)])
    else if (arg === '--instances') {
      const raw = argv[(index += 1)] || ''
      options.instances = raw.split(',').map((item) => item.trim().replace(/\/+$/, '')).filter(Boolean)
    }
    else if (arg === '--base' || arg === '--email' || arg === '--password-env' || arg === '--client-ip-prefix' || arg === '--json') {
      options[arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = argv[(index += 1)]
    } else throw new Error(`不认识的参数：${arg}（--help 看用法）`)
  }
  for (const key of ['browse', 'import', 'duration', 'think', 'importTimeout']) options[key] = target[key]
  // 口径的阈值也要写回去：只写进了合并的那份、没写回 thresholds 的话，--page-p95 这类参数会被悄悄丢掉
  // （2026-12-08 反向验证查到：把阈值压到 1 毫秒，结论还是「通过」）
  for (const key of Object.keys(thresholds)) thresholds[key] = target[key]
  return { options, thresholds }
}

// 机器的概况（用来解读数字；不含主机名）：系统、核数、内存
const machineInfo = () => ({
  platform: `${os.platform()} ${os.release()}`,
  cpus: os.cpus().length,
  memoryGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
  node: process.version,
})

const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const now = () => performance.now()

// 一组耗时的分位数与最大值（最近秩法；毫秒取整）
const round = (value) => Math.round(value)
const stats = (values) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length === 0) return { count: 0 }
  const at = (fraction) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]
  return {
    count: sorted.length,
    avg: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
    p50: round(at(0.5)),
    p90: round(at(0.9)),
    p95: round(at(0.95)),
    p99: round(at(0.99)),
    max: round(sorted[sorted.length - 1]),
  }
}

class Client {
  constructor(base, clientIp, targets) {
    this.targets = Array.isArray(targets) && targets.length > 0 ? targets.map((item) => item.replace(/\/+$/, '')) : [base.replace(/\/+$/, '')]
    this.turn = 0
    this.base = this.targets[0]
    this.clientIp = clientIp
    this.cookie = ''
  }

  // 带会话的请求要带上来源：没有 Origin 时应用改看浏览器的同站标记，脚本里没有那个头
  headers(extra = {}) {
    const result = { Origin: this.base, ...extra }
    if (this.cookie) result.Cookie = this.cookie
    if (this.clientIp) result['X-Forwarded-For'] = this.clientIp
    return result
  }

  // 发一次请求，记下耗时与状态码；返回解析好的 JSON 或空
  async call(method, path, { body, headers, label, record, formData } = {}) {
    const started = now()
    let status = 0
    let json = null
    // 多实例：每次请求轮流落到下一个实例（会话 Cookie 与实例无关，不需要粘性会话）
    const target = this.targets[this.turn % this.targets.length]
    this.turn += 1
    try {
      const response = await fetch(`${target}${path}`, { method, headers: this.headers(headers), body: body ?? formData })
      status = response.status
      const setCookie = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
      if (setCookie.length > 0) this.cookie = setCookie.map((line) => line.split(';')[0]).join('; ')
      if ((response.headers.get('content-type') || '').includes('application/json')) json = await response.json()
      else await response.arrayBuffer()
    } catch (error) {
      record?.(label, { status: 0, path, error: error instanceof Error ? error.message : String(error) }, now() - started)
      return { status: 0, json: null, ms: now() - started }
    }
    record?.(label, { status, path }, now() - started)
    return { status, json, ms: now() - started }
  }
}

const collect = () => {
  const samples = new Map()
  // 非预期状态码：一个个都数（unexpectedTotal，其中 5xx 与连接失败另计在 serverErrors 里），
  // 样例只留前 50 条、带着地址，便于看是哪里出的问题
  const state = { unexpectedTotal: 0, serverErrors: 0 }
  const unexpected = []
  const record = (label, info, ms) => {
    if (!samples.has(label)) samples.set(label, [])
    samples.get(label).push(ms)
    // 只认 200。其余都记下来：重定向是跟着走到最终地址的，30x 不会出现在这里；4xx 不算失败，但计入「非预期」
    if (info.status !== 200) {
      state.unexpectedTotal += 1
      if (info.status >= 500 || info.status === 0) state.serverErrors += 1
      if (unexpected.length < 50) unexpected.push({ label, path: info.path, status: info.status, error: info.error })
    }
  }
  return { samples, unexpected, state, record }
}

const login = async (client, email, password) => {
  const result = await client.call('POST', '/api/auth/login', {
    label: 'login',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: email, password }),
  })
  if (result.status !== 200 || !client.cookie) throw new Error(`登录失败：状态码 ${result.status}${result.json?.message ? `，${result.json.message}` : ''}`)
}

const listCustomers = async (client) => {
  const result = await client.call('GET', '/api/customers?limit=100&depth=0&sort=createdAt', { label: 'customers' })
  if (result.status !== 200) throw new Error(`读取客户失败：状态码 ${result.status}`)
  return (result.json?.docs ?? []).map((doc) => ({ id: String(doc.id), name: doc.name ?? doc.id }))
}

// 示例清单里置顶的几份：清单（示例目录下的 samples.json）为它们写了行数与说明，都核实过能导入。
// 一份置顶的都没有（自备的示例目录没写清单）时退回全部示例
const listSamples = async (client) => {
  const result = await client.call('GET', '/api/bom/samples')
  if (result.status !== 200) throw new Error(`读取示例清单失败：状态码 ${result.status}`)
  const all = (result.json?.samples ?? []).filter((sample) => sample.size > 0)
  const recommended = all.filter((sample) => sample.recommended)
  return recommended.length > 0 ? recommended : all
}

const downloadSample = async (client, sample) => {
  const response = await fetch(`${client.base}/api/bom/samples/${encodeURIComponent(sample.id)}/file`, { headers: client.headers() })
  if (response.status !== 200) throw new Error(`下载示例 ${sample.file} 失败：状态码 ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

const contentTypeOf = (filename) =>
  /\.xlsm$/i.test(filename) ? 'application/vnd.ms-excel.sheet.macroEnabled.12' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const upload = async (client, { bytes, filename, customerId }, record) => {
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: contentTypeOf(filename) }), filename)
  form.append('customerId', customerId)
  const result = await client.call('POST', '/api/bom/import', { label: 'upload', formData: form, record })
  return { status: result.status, json: result.json, ms: result.ms }
}

const jobStatus = async (client, jobId) => {
  const result = await client.call('GET', `/api/import-jobs/${jobId}?depth=0`, { label: 'poll' })
  return result.status === 200 ? String(result.json?.status ?? '') : ''
}

// 等一个导入任务到达终态；返回终态与等待的毫秒数。轮询本身出错不立刻判失败，直到超时
const waitJob = async (client, jobId, timeoutMs) => {
  const started = now()
  let last = ''
  while (now() - started < timeoutMs) {
    const status = await jobStatus(client, jobId)
    if (status) last = status
    if (status === 'completed' || status === 'failed') return { status, ms: now() - started }
    await sleep(2000)
  }
  return { status: last || 'unknown', ms: now() - started, timedOut: true }
}

const HEALTH_INTERVAL_MS = 2000

// 场景期间的健康检查探针
const startProbe = (bases) => {
  const targets = Array.isArray(bases) ? bases : [bases]
  const latencies = []
  const failures = []
  let running = true
  let turn = 0
  const loop = (async () => {
    while (running) {
      const target = targets[turn % targets.length]
      turn += 1
      const started = now()
      try {
        const response = await fetch(`${target}/api/health`)
        if (response.status !== 200) failures.push({ status: response.status, at: new Date().toISOString() })
        await response.arrayBuffer()
      } catch (error) {
        failures.push({ status: 0, error: error instanceof Error ? error.message : String(error), at: new Date().toISOString() })
      }
      latencies.push(now() - started)
      await sleep(HEALTH_INTERVAL_MS)
    }
  })()
  return {
    stop: async () => {
      running = false
      await loop
      return { ...stats(latencies), failures }
    },
  }
}

// 浏览场景访问的地址。页面是普通用户（试用账号这一类）在工作台里能打开的那些（见 components/SidebarNav.tsx 的导航），
// 接口是页面打开时会带的列表请求；--path 可以再追加（给权限更多的账号）。地址不存在或这个账号打不开时回的不是 200，会算进「非预期」
const BROWSE_PATHS = [
  { label: 'page', path: '/' },
  { label: 'page', path: '/dashboard' },
  { label: 'page', path: '/bom-import' },
  { label: 'page', path: '/review' },
  { label: 'page', path: '/materials' },
  { label: 'page', path: '/matching-runs' },
  { label: 'page', path: '/projects' },
  { label: 'page', path: '/notifications' },
  { label: 'api', path: '/api/bom/samples' },
  { label: 'api', path: '/api/bom-files?limit=10&depth=0' },
  { label: 'api', path: '/api/import-jobs?limit=10&depth=0' },
]
// 详情页：从哪个列表接口取 ID、拼成什么地址。每个用户从列表里各取一条（错开），每循环一轮访问一个详情页；
// 取不到（没有数据，或这个账号看不了那个列表）就不访问那一种，记在 skippedDetails 里，不算失败
const BROWSE_DETAILS = [
  { list: '/api/bom-files?limit=20&depth=0', pick: (json, index) => json?.docs?.[index % Math.max(1, json?.docs?.length ?? 1)]?.id, page: (id) => `/bom/${id}` },
  { list: '/api/bom-files?limit=20&depth=0', pick: (json, index) => json?.docs?.[index % Math.max(1, json?.docs?.length ?? 1)]?.id, page: (id) => `/review/${id}` },
  { list: '/api/matching-runs?limit=20&depth=0', pick: (json, index) => json?.docs?.[index % Math.max(1, json?.docs?.length ?? 1)]?.id, page: (id) => `/matching-runs/${id}` },
  { list: '/api/import-jobs?limit=20&depth=0', pick: (json, index) => json?.docs?.[index % Math.max(1, json?.docs?.length ?? 1)]?.id, page: (id) => `/import-jobs/${id}` },
]

const runBrowse = async ({ base, bases, email, password, users, durationMs, thinkMs, clientIpPrefix, extraPaths = [] }) => {
  const targets = Array.isArray(bases) && bases.length > 0 ? bases : [base]
  const metrics = collect()
  const failures = []
  let skippedDetails = 0
  const paths = [
    ...BROWSE_PATHS,
    ...extraPaths.map((path) => ({ label: path.startsWith('/api/') ? 'api' : 'page', path })),
  ]
  const worker = async (index) => {
    // 多实例：虚拟用户按序号轮流落到各个 Web 实例上（单实例时两边一样）
    const client = new Client(targets[index % targets.length], clientIpPrefix ? `${clientIpPrefix}${index + 1}` : undefined, targets)
    try {
      await login(client, email, password)
      const details = []
      for (const entry of BROWSE_DETAILS) {
        // 找 ID 的这一次列表请求不计入数字：它是准备动作，不是访问流量
        const list = await client.call('GET', entry.list)
        const id = list.status === 200 ? entry.pick(list.json, index) : undefined
        if (id) details.push(entry.page(id))
      }
      skippedDetails += BROWSE_DETAILS.length - details.length
      const deadline = now() + durationMs
      let step = index % paths.length
      let round = 0
      while (now() < deadline) {
        const entry = paths[step % paths.length]
        await client.call('GET', entry.path, { label: entry.label, record: metrics.record })
        step += 1
        if (step % paths.length === 0 && details.length > 0) {
          await client.call('GET', details[round % details.length], { label: 'page', record: metrics.record })
          round += 1
        }
        await sleep(thinkMs * (0.5 + Math.random()))
      }
    } catch (error) {
      failures.push({ user: index + 1, error: error instanceof Error ? error.message : String(error) })
    }
  }
  // 错开 100 毫秒起步，模拟用户陆续到来，而不是同一毫秒一起登录
  const started = now()
  await Promise.all(Array.from({ length: users }, (_, index) => sleep(index * 100).then(() => worker(index))))
  const page = stats(metrics.samples.get('page') ?? [])
  const api = stats(metrics.samples.get('api') ?? [])
  const total = (page.count ?? 0) + (api.count ?? 0)
  return {
    users,
    durationMs: now() - started,
    page,
    api,
    requestsPerSecond: total / ((now() - started) / 1000),
    unexpectedTotal: metrics.state.unexpectedTotal,
    serverErrors: metrics.state.serverErrors,
    unexpected: metrics.unexpected,
    skippedDetails,
    loginFailures: failures,
  }
}

// 导入场景：N 份同时提交，等全部到达终态
const runImport = async ({ base, bases, email, password, count, timeoutMs, clientIpPrefix, salt, files }) => {
  const targets = Array.isArray(bases) && bases.length > 0 ? bases : [base]
  const metrics = collect()
  const setup = new Client(base, undefined, targets)
  await login(setup, email, password)
  const customers = await listCustomers(setup)
  if (customers.length === 0) throw new Error('这个账号看不到任何客户，导入场景没法选归属客户')
  const sources = []
  if (files.length > 0) {
    for (const file of files) sources.push({ filename: file.split(/[\\/]/).pop(), bytes: await readFile(file) })
  } else {
    for (const sample of await listSamples(setup)) sources.push({ filename: sample.file, bytes: await downloadSample(setup, sample) })
  }
  if (sources.length === 0) throw new Error('没有可用的文件（示例清单为空，也没有给 --file）')
  const runId = randomUUID().slice(0, 8)
  const jobs = []
  const started = now()
  const worker = async (index) => {
    const source = sources[index % sources.length]
    const customer = customers[index % customers.length]
    const marker = salt ? Buffer.from(`\n# autobom loadtest ${runId} ${index}\n`) : Buffer.alloc(0)
    const bytes = Buffer.concat([source.bytes, marker])
    const client = new Client(targets[index % targets.length], clientIpPrefix ? `${clientIpPrefix}${index + 1}` : undefined, targets)
    client.cookie = setup.cookie
    try {
      const accepted = await upload(client, { bytes, filename: source.filename, customerId: customer.id }, metrics.record)
      const jobId = accepted.json?.importJobId ? String(accepted.json.importJobId) : ''
      const entry = { index: index + 1, file: source.filename, customer: customer.name, bytes: bytes.length, uploadStatus: accepted.status, uploadMs: accepted.ms, jobId }
      jobs.push(entry)
      if (accepted.status !== 200 && accepted.status !== 201 && accepted.status !== 202) {
        entry.message = accepted.json?.message
        return
      }
      if (!jobId) {
        entry.message = '接口没有返回 importJobId'
        return
      }
      const final = await waitJob(client, jobId, timeoutMs - (now() - started))
      entry.status = final.status
      entry.completedMs = final.ms + accepted.ms
      entry.timedOut = Boolean(final.timedOut)
    } catch (error) {
      jobs.push({ index: index + 1, file: source.filename, customer: customer.name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  // 全部同时发出：这是一个「20 个人各交一份」的瞬间，不是陆续到达
  await Promise.all(Array.from({ length: count }, (_, index) => worker(index)))
  const accepted = jobs.filter((job) => job.jobId)
  const completed = jobs.filter((job) => job.status === 'completed')
  const failed = jobs.filter((job) => job.status === 'failed' || job.timedOut || job.error)
  return {
    count,
    wallMs: now() - started,
    sources: sources.map((source) => ({ file: source.filename, bytes: source.bytes.length })),
    customers: customers.length,
    upload: stats(metrics.samples.get('upload') ?? []),
    timeToComplete: stats(completed.map((job) => job.completedMs)),
    accepted: accepted.length,
    completed: completed.length,
    failed: failed.length,
    jobs,
    unexpectedTotal: metrics.state.unexpectedTotal,
    unexpected: metrics.unexpected.filter((entry) => entry.label === 'upload'),
  }
}

const criteria = (browse, imports, health, limits) => {
  const rows = []
  const check = (scenario, name, pass, actual) => rows.push({ scenario, name, pass: Boolean(pass), actual })
  if (browse) {
    const total = (browse.page.count ?? 0) + (browse.api.count ?? 0)
    check('浏览', '没有 5xx（连接失败也算）', browse.serverErrors === 0, `${browse.serverErrors} 次`)
    check('浏览', `非预期状态码不超过 ${limits.unexpectedPct}%`, browse.unexpectedTotal <= Math.max(1, (total * limits.unexpectedPct) / 100), `${browse.unexpectedTotal} / ${total}`)
    check('浏览', '每个用户都登录成功', browse.loginFailures.length === 0, `${browse.users - browse.loginFailures.length} / ${browse.users}`)
    check('浏览', `页面 p95 不超过 ${seconds(limits.pageP95)}`, (browse.page.p95 ?? Infinity) <= limits.pageP95, `${browse.page.p95 ?? '—'} 毫秒`)
    check('浏览', `接口 p95 不超过 ${seconds(limits.apiP95)}`, (browse.api.p95 ?? Infinity) <= limits.apiP95, `${browse.api.p95 ?? '—'} 毫秒`)
  }
  if (imports) {
    check('导入', '全部受理', imports.accepted === imports.count, `${imports.accepted} / ${imports.count}`)
    check('导入', '全部在时限之内完成，没有失败的任务', imports.completed === imports.count, `${imports.completed} / ${imports.count}（失败或超时 ${imports.failed}）`)
    check('导入', `上传请求 p95 不超过 ${seconds(limits.uploadP95)}`, (imports.upload.p95 ?? Infinity) <= limits.uploadP95, `${imports.upload.p95 ?? '—'} 毫秒`)
  }
  check('全程', '健康检查全部 200', health.failures.length === 0, `${health.failures.length} 次不是 200`)
  check('全程', `健康检查 p95 不超过 ${seconds(limits.healthP95)}`, (health.p95 ?? Infinity) <= limits.healthP95, `${health.p95 ?? '—'} 毫秒`)
  return rows
}

const showStats = (title, value) => {
  if (!value.count) return console.log(`  ${title}：没有样本`)
  console.log(`  ${title}：${value.count} 次，平均 ${value.avg} 毫秒，p50 ${value.p50}、p95 ${value.p95}、p99 ${value.p99}、最大 ${value.max} 毫秒`)
}

const main = async () => {
  const { options, thresholds } = parseArgs(process.argv.slice(2))
  if (options.help) return console.log(HELP)
  const base = options.base ?? process.env.LOADTEST_BASE ?? 'http://localhost:3000'
  const bases = [...new Set([base.replace(/\/+$/, ''), ...(options.instances ?? [])])]
  const email = options.email ?? process.env.LOADTEST_EMAIL ?? ''
  const password = process.env[options.passwordEnv ?? 'LOADTEST_PASSWORD'] ?? ''
  if (!email || !password) throw new Error('请用环境变量 LOADTEST_EMAIL 与 LOADTEST_PASSWORD 给出登录账号（口令不进命令行参数）')
  for (const target of bases) {
    const host = new URL(target).hostname
    if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) && !options.iMeanIt) {
      throw new Error(`要打的是 ${host}，不是本机。确认这台机器归你、并且已经备份过数据之后，再加 --i-mean-it`)
    }
  }
  if (options.browse === 0 && options.import === 0) throw new Error('浏览与导入都是 0，没有可跑的场景')

  // 先登录一次把账号口令对一遍：不对就按准备阶段出错退出（退出码 2），不白跑场景，也不让每个虚拟用户各输错一次
  // （连续输错会把账号锁 10 分钟）
  try {
    await login(new Client(base), email, password)
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : error}。检查 LOADTEST_EMAIL 与 LOADTEST_PASSWORD`)
  }

  const machine = machineInfo()
  const context = { base, email, password, clientIpPrefix: options.clientIpPrefix }
  console.log(`目标：${base}${bases.length > 1 ? `（共 ${bases.length} 个 Web 实例轮询：${bases.join('、')}）` : ''}`)
  console.log(`发压的机器：${machine.platform}，${machine.cpus} 核，${machine.memoryGb} GB 内存，Node ${machine.node}`)
  const probe = startProbe(bases)
  // 场景抛错时也要把探针停掉：它靠定时器循环，不停的话进程设好了退出码也不退出
  // （2026-12-08 反向验证查到：口令不对时导入场景在登录这一步抛了错，进程却一直挂着）
  const guarded = async (work) => {
    try {
      return await work()
    } catch (error) {
      await probe.stop().catch(() => undefined)
      throw error
    }
  }
  let browse = null
  let imports = null
  if (options.browse > 0) {
    console.log(`\n浏览场景：${options.browse} 个并发用户，${options.duration} 秒`)
    browse = await guarded(() =>
      runBrowse({
        ...context,
        bases,
        users: options.browse,
        durationMs: options.duration * 1000,
        thinkMs: options.think,
        extraPaths: options.paths,
      }),
    )
    console.log(`  共 ${((browse.page.count ?? 0) + (browse.api.count ?? 0)).toLocaleString('en-US')} 次请求，每秒 ${browse.requestsPerSecond.toFixed(1)} 次`)
    showStats('页面', browse.page)
    showStats('接口', browse.api)
    if (browse.skippedDetails > 0) console.log(`  有 ${browse.skippedDetails} 种详情页因为取不到 ID 没有访问（没有数据，或这个账号看不了那个列表）`)
    if (browse.unexpectedTotal > 0) {
      const byTarget = new Map()
      for (const entry of browse.unexpected) {
        const key = `${entry.path} → ${entry.status}`
        byTarget.set(key, (byTarget.get(key) || 0) + 1)
      }
      const detail = [...byTarget.entries()].map(([target, count]) => `${count} 次 ${target}`).join('；')
      console.log(`  非预期状态码 ${browse.unexpectedTotal} 次（下面最多列出前 50 次的分布）：${detail}`)
    }
    if (browse.loginFailures.length > 0) console.log(`  登录失败 ${browse.loginFailures.length} 个：${JSON.stringify(browse.loginFailures.slice(0, 3))}`)
  }
  if (options.import > 0) {
    console.log(`\n导入场景：${options.import} 份 BOM 同时提交，时限 ${options.importTimeout} 秒`)
    imports = await guarded(() => runImport({ ...context, bases, count: options.import, timeoutMs: options.importTimeout * 1000, salt: options.salt, files: options.files }))
    console.log(`  用了 ${imports.sources.length} 份不同的文件，轮流分给 ${imports.customers} 个客户`)
    console.log(`  受理 ${imports.accepted} / ${imports.count}，完成 ${imports.completed}，失败或超时 ${imports.failed}；从提交到全部到达终态 ${seconds(imports.wallMs)}`)
    showStats('上传请求', imports.upload)
    showStats('从提交到任务完成', imports.timeToComplete)
    for (const job of imports.jobs.filter((item) => item.status !== 'completed')) {
      console.log(`  第 ${job.index} 份没有完成：${job.file}（${job.customer}）${job.message ? `——${job.message}` : job.error ? `——${job.error}` : `——任务状态 ${job.status || job.uploadStatus}`}`)
    }
    if (imports.unexpectedTotal > 0) console.log(`  上传被拒 ${imports.unexpectedTotal} 次：${JSON.stringify(imports.unexpected.slice(0, 5))}`)
  }
  const health = await probe.stop()
  console.log('\n健康检查探针：')
  showStats('/api/health', health)
  if (health.failures.length > 0) console.log(`  不是 200 的 ${health.failures.length} 次：${JSON.stringify(health.failures.slice(0, 5))}`)

  const rows = criteria(browse, imports, health, thresholds)
  console.log('\n通过口径：')
  for (const row of rows) console.log(`  ${row.pass ? '通过' : '未过'}  [${row.scenario}] ${row.name} —— ${row.actual}`)
  const passed = rows.every((row) => row.pass)
  if (imports && imports.jobs.some((job) => job.jobId)) {
    console.log(`\n导入场景在库里留下了 ${imports.jobs.filter((job) => job.jobId).length} 个导入任务${options.json ? '（ID 见 JSON 报告）' : ''}`)
  }
  console.log(`\n结论：${passed ? '通过' : '未过'}`)
  if (options.json) {
    const report = {
      at: new Date().toISOString(),
      base,
      machine,
      instances: bases,
      options: { browse: options.browse, import: options.import, duration: options.duration, think: options.think, importTimeout: options.importTimeout, salt: options.salt, distinctClientIp: Boolean(options.clientIpPrefix), instances: bases.length },
      thresholds,
      browse: browse && { ...browse, page: browse.page, api: browse.api },
      import: imports,
      health,
      criteria: rows,
      passed,
    }
    await writeFile(options.json, `${JSON.stringify(report, null, 2)}\n`)
    console.log(`报告写在 ${options.json}`)
  }
  process.exitCode = passed ? 0 : 1
}

main().catch((error) => {
  // 准备阶段出错：打印原因就退出（退出码 2），不等可能还连着的请求
  process.stderr.write(`${error instanceof Error ? error.message : error}\n`, () => process.exit(2))
})
