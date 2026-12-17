// 指标端点的抓取令牌（v0.40.0，平台基础设施层）：Prometheus 这类抓取方没有登录会话，
// 用 Authorization: Bearer <METRICS_TOKEN> 过门。令牌只放环境变量，不落库也不进配置文件；
// 没配或不足 16 位时这条路径整个关闭（只接受登录且有「进入后台」权限的会话），免得一个一猜就中的短令牌把运维数据敞开。

import { createHash, timingSafeEqual } from 'node:crypto'

export const MIN_METRICS_TOKEN_LENGTH = 16

const configuredToken = (): string => (process.env.METRICS_TOKEN ?? '').trim()

// 令牌路径是否启用：环境里有且长度够
export const metricsTokenConfigured = (token?: string): boolean => (token ?? configuredToken()).trim().length >= MIN_METRICS_TOKEN_LENGTH

// 从 Authorization 头里取 Bearer 令牌；不是这个形式就当没带
export const readBearerToken = (authorization: string | null | undefined): string | null => {
  const match = /^Bearer\s+(\S+)$/i.exec(String(authorization ?? '').trim())
  return match ? match[1] : null
}

// 校验令牌：先各自做摘要再逐字节比较，耗时与令牌长度、相同前缀都无关，也不会在长度不同时提前返回
export const verifyMetricsToken = (provided: string | null | undefined, expected?: string): boolean => {
  const expectedToken = (expected ?? configuredToken()).trim()
  const providedToken = String(provided ?? '')
  if (expectedToken.length < MIN_METRICS_TOKEN_LENGTH || !providedToken) return false
  return timingSafeEqual(createHash('sha256').update(providedToken).digest(), createHash('sha256').update(expectedToken).digest())
}
