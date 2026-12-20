import type { Payload } from 'payload'

import { can, type Actor } from '@/lib/access/policy'
import { PublicError } from '@/lib/utils/errors'

import { canSeeBoard, type BoardRecordRef } from '../collections/SolderBoards'
import { boardOf } from './boards'
import { clampEmbedTtlSec, embedUrlOf, issueEmbedToken, verifyEmbedToken } from './embedToken'

// 给一块板子签嵌入令牌：签发走「统一取板子」的同一条权限口径（solder.read + 数据范围归属），
// 令牌本身在 embedToken.ts（纯函数，离线单测直接测）。签名密钥用应用已有的 secret（payload.secret）。

export interface EmbedTokenResult {
  token: string
  /** 嵌入页地址（带令牌）：配了 PAYLOAD_SERVER_URL 时是绝对地址，否则是相对路径 */
  url: string
  /** 到期时刻（ISO 8601）；签发那一刻起算 */
  expiresAt: string
}

// 签发前按板子的可见范围核对一遍：看不见的板子按不存在回（不透露存在性）
export const issueEmbedTokenForBoard = async (payload: Payload, input: { user: Actor; boardId: string; ttlSec?: unknown }): Promise<EmbedTokenResult> => {
  const { board, user } = await boardOf(payload, input.user, input.boardId)
  const ttlSec = clampEmbedTtlSec(input.ttlSec)
  const token = issueEmbedToken(payload.secret, String(board.id), String(user.id), ttlSec)
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString()
  const path = embedUrlOf(String(board.id), token)
  // 对外访问地址只认环境变量（与 OpenAPI 的 servers[0].url 同一个出处）；没配就回相对路径，调用方自己拼域名
  const base = String(process.env.PAYLOAD_SERVER_URL || '').trim().replace(/\/+$/, '')
  return { token, url: base ? `${base}${path}` : path, expiresAt }
}

const NOT_FOUND = '焊接板不存在或无权访问。'

// 凭嵌入令牌放行（没有登录态时的另一条路）：令牌无效、过期、板子不在，或签发的账号已停用 / 失去
// 「BOM焊接：查看」、看不到这块板子，统一按 404 回——不透露板子在不在。回签发时绑定的那个账号与板子标题，
// 嵌入页里写进度就记在这个账号名下（与页面登录后写进度同一条口径）
export const accountFromEmbedToken = async (
  payload: Payload,
  input: { request: Request; boardId: string },
): Promise<{ account: NonNullable<Actor>; board: { id: string; title: string } }> => {
  const token = new URL(input.request.url).searchParams.get('token')
  const verified = token ? verifyEmbedToken(payload.secret, token, input.boardId) : null
  if (!verified) throw new PublicError(NOT_FOUND, 404)
  const account = (await payload
    .findByID({ collection: 'users', id: verified.accountId, depth: 1, overrideAccess: true })
    .catch(() => null)) as unknown as (Record<string, unknown> & NonNullable<Actor>) | null
  if (!account || account.status !== 'active' || !can(account, 'solder.read')) throw new PublicError(NOT_FOUND, 404)
  const record = (await payload.findByID({ collection: 'solder-boards', id: input.boardId, depth: 0, overrideAccess: true }).catch(() => null)) as
    | (BoardRecordRef & { id?: unknown; title?: unknown })
    | null
  if (!record || !canSeeBoard(account, record)) throw new PublicError(NOT_FOUND, 404)
  return { account, board: { id: String(record.id), title: String(record.title ?? '') } }
}
