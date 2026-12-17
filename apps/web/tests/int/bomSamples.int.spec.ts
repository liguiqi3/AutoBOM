// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { isSupportedWorkbookExtension } from '@autobom/importers/shared/workbook-support'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { GET as getSampleFile } from '@/app/api/bom/samples/[id]/file/route'
import { GET as listSamples } from '@/app/api/bom/samples/route'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { BOM_SAMPLES_MANIFEST, bomSampleContentType, bomSamplesDir, encodeBomSampleId, resetBomSampleCache } from '@/lib/samples/bomSamples'
import { appLogin } from '../helpers/appLogin'
import { roleId } from '../helpers/roles'
import { lockTeardown } from '../helpers/teardownLock'

// 上传页「用示例文件试一试」的两个接口：清单与取文件。登录且有「上传 BOM」权限才能用；
// 地址里的 id 只能指到示例清单里的文件；取回来的字节与磁盘上的文件一致。没有配置示例目录时清单为空、取文件是 404。
// 默认的示例目录是仓库里的虚构示例包（随公开仓库提供）。示例目录被指到别处、里面没有工作簿时（目录是空的或只有别的文件），
// 要真实示例的两条跳过

// 这两个路由经 next/headers 读请求头；直接调处理函数时把当前这一次请求的头交进去（见 routeErrorContract.int.spec.ts）
const scope = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('next/headers', () => ({ headers: async () => scope.headers }))

const PASSWORD = 'Samples@123456'
const MARKER = `samples-${createHash('sha256').update(String(Date.now() + Math.random())).digest('hex').slice(0, 8)}`
type SampleListed = { id: string; file: string; relPath: string; size: number; recommended: boolean; note: string | null; noteEn: string | null }
type ListBody = { samples?: SampleListed[]; message?: string }

// 示例目录在不在、里面有没有工作簿与清单文件：收集用例时同步看一眼，决定要真实示例的几条跑不跑
const sampleDirState = (() => {
  try {
    const dir = bomSamplesDir()
    const entries = readdirSync(dir)
    return {
      files: entries.some((name) => isSupportedWorkbookExtension(path.extname(name))),
      manifest: entries.includes(BOM_SAMPLES_MANIFEST) && readFileSync(path.join(dir, BOM_SAMPLES_MANIFEST), 'utf8').trim().length > 0,
    }
  } catch {
    return { files: false, manifest: false }
  }
})()

const scopedHeaders = (cookie?: string) => {
  const headers = new Headers({ 'sec-fetch-site': 'same-origin', ...(cookie ? { cookie } : {}) })
  scope.headers = headers
  return headers
}
// 请求头经 next/headers 取：先把这一次请求的头交进请求作用域，再把带着同一份头的请求对象传给处理函数
const listFor = async (cookie?: string) =>
  listSamples(new Request('http://localhost:3000/api/bom/samples', { headers: scopedHeaders(cookie) }))
const fileFor = (id: string, cookie?: string) =>
  getSampleFile(new Request(`http://localhost:3000/api/bom/samples/${encodeURIComponent(id)}/file`, { headers: scopedHeaders(cookie) }), {
    params: Promise.resolve({ id }),
  })

describe('示例 BOM：清单与取文件', () => {
  let payload: Payload
  let importerCookie = ''
  let auditorCookie = ''
  const userIds: string[] = []
  const savedDir = process.env.AUTOBOM_SAMPLE_BOM_DIR
  let emptyDir = ''

  beforeAll(async () => {
    payload = await getPayload({ config })
    const create = async (roleCode: string) => {
      const email = `${MARKER}-${roleCode}@autobom.local`
      const user = await payload.create({
        collection: 'users',
        data: { email, username: `${MARKER}-${roleCode}`, password: PASSWORD, role: await roleId(payload, roleCode), status: 'active', _verified: true } as never,
        overrideAccess: true,
      })
      userIds.push(String(user.id))
      const { token } = await appLogin(payload, { email, password: PASSWORD })
      return `payload-token=${token}`
    }
    // 普通用户能上传 BOM；只读审计员不能
    importerCookie = await create('user')
    auditorCookie = await create('auditor')
    emptyDir = mkdtempSync(path.join(os.tmpdir(), 'autobom-samples-empty-'))
  })

  afterAll(async () => {
    resetBomSampleCache()
    if (savedDir === undefined) delete process.env.AUTOBOM_SAMPLE_BOM_DIR
    else process.env.AUTOBOM_SAMPLE_BOM_DIR = savedDir
    rmSync(emptyDir, { recursive: true, force: true })
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [userIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('没登录：清单与取文件都是 401', async () => {
    const listed = await listFor()
    expect(listed.status).toBe(401)
    const file = await fileFor(encodeBomSampleId('whatever.xlsx'))
    expect(file.status).toBe(401)
  })

  it('没有「上传 BOM」权限的账号：403，看不出有哪些示例', async () => {
    const listed = await listFor(auditorCookie)
    expect(listed.status).toBe(403)
    expect(((await listed.json()) as ListBody).samples).toBeUndefined()
    const file = await fileFor(encodeBomSampleId('whatever.xlsx'), auditorCookie)
    expect(file.status).toBe(403)
  })

  it.skipIf(!sampleDirState.files)('登录后拿到清单：每项的 id 解码后就是它在示例目录里的路径，都是支持的工作簿；有清单文件时置顶的排在最前并带说明', async () => {
    const response = await listFor(importerCookie)
    expect(response.status).toBe(200)
    const body = (await response.json()) as ListBody
    const samples = body.samples ?? []
    expect(samples.length).toBeGreaterThan(0)
    expect(samples.every((sample) => sample.size > 0 && sample.id === encodeBomSampleId(sample.relPath))).toBe(true)
    expect(samples.every((sample) => isSupportedWorkbookExtension(path.extname(sample.file)))).toBe(true)
    const recommended = samples.filter((sample) => sample.recommended)
    // 没有清单文件时照样列出，只是没有置顶与排除（见 bomSamples.test.ts）
    if (!sampleDirState.manifest) {
      expect(recommended).toEqual([])
      return
    }
    expect(recommended.length).toBeGreaterThan(0)
    expect(samples.slice(0, recommended.length).every((sample) => sample.recommended)).toBe(true)
    // 说明是数据，不按请求的语言取词：中英两种文字都给，由页面按界面语言挑
    expect(recommended.every((sample) => sample.note && sample.noteEn)).toBe(true)
    expect(samples.filter((sample) => !sample.recommended).every((sample) => sample.note === null && sample.noteEn === null)).toBe(true)
    expect(recommended.every((sample) => sample.relPath.endsWith(sample.file))).toBe(true)
  })

  it.skipIf(!sampleDirState.files)('取回来的字节与磁盘上的文件一致，类型与文件名按示例给', async () => {
    const listed = ((await (await listFor(importerCookie)).json()) as ListBody).samples?.[0]
    if (!listed) throw new Error('清单里应当有示例')
    const response = await fileFor(listed.id, importerCookie)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(bomSampleContentType(listed.file))
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(listed.file)}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    expect(bytes.length).toBe(listed.size)
    const onDisk = readFileSync(path.join(bomSamplesDir(), ...listed.relPath.split('/')))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(createHash('sha256').update(onDisk).digest('hex'))
  })

  it('地址里的 id 不是清单里的文件：404（编不出的、目录里没有的、想指到示例目录之外的）', async () => {
    for (const id of ['', 'not-a-valid-id', encodeBomSampleId('没有这一份.xlsx'), encodeBomSampleId('../../package.json'), encodeBomSampleId('samples.json')]) {
      const response = await fileFor(id, importerCookie)
      expect(response.status, id).toBe(404)
    }
  })

  it('没有配置示例目录（或目录是空的）：清单为空，取文件是 404', async () => {
    process.env.AUTOBOM_SAMPLE_BOM_DIR = emptyDir
    resetBomSampleCache()
    try {
      const response = await listFor(importerCookie)
      expect(response.status).toBe(200)
      expect(((await response.json()) as ListBody).samples).toEqual([])
      const file = await fileFor(encodeBomSampleId('whatever.xlsx'), importerCookie)
      expect(file.status).toBe(404)
    } finally {
      if (savedDir === undefined) delete process.env.AUTOBOM_SAMPLE_BOM_DIR
      else process.env.AUTOBOM_SAMPLE_BOM_DIR = savedDir
      resetBomSampleCache()
    }
  })
})
