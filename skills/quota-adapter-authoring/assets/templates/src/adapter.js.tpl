/**
 * 生成的适配器骨架。
 *
 * 在本文件中按供应商真实接口规格实现额度读取；若接口需要特殊
 * 签名、认证或传输，也可调整 src/http.js 或新增辅助模块。
 * 下面的端点与响应结构只是合成占位，不是任何真实供应商 API。
 */
import { requestJson } from './http.js'

export const ADAPTER_ID = {{ADAPTER_JSON}}
export const DISPLAY_NAME = {{DISPLAY_JSON}}
export const ROUTE_IDS = {{ROUTE_IDS_JSON}}
export const ENV_FALLBACK = {{ENV_FALLBACK_JSON}}
export const ROW_GROUP = {{ROW_GROUP_JSON}}
export const ENDPOINT = 'https://api.example.test/v1/quota'

/**
 * 把文档定义的响应体解析转换为 `AdapterRead`。
 * 用文档写明的真实数据替换此合成结构；供应商 API 未给出
 * 剩余量、重置时间或周期时，绝不编造这些值。
 * @param {unknown} body
 */
export function parseQuota(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('无法识别的额度响应结构')
  }
  const record = /** @type {Record<string, unknown>} */ (body)
  const remaining = typeof record.remaining === 'number' && Number.isFinite(record.remaining)
    ? record.remaining
    : undefined
  if (remaining === undefined) throw new Error('无法识别的剩余额度数值')
  const limit = typeof record.limit === 'number' && Number.isFinite(record.limit)
    ? record.limit
    : undefined
  const unit = typeof record.unit === 'string' && record.unit.trim() !== ''
    ? record.unit.trim()
    : undefined
  const periodMs = typeof record.periodMs === 'number' && Number.isFinite(record.periodMs) && record.periodMs > 0
    ? record.periodMs
    : undefined
  const resetAtMs = typeof record.resetAtMs === 'number' && Number.isFinite(record.resetAtMs) && record.resetAtMs > 0
    ? record.resetAtMs
    : undefined
  const periodic = periodMs !== undefined || resetAtMs !== undefined
  const quota = periodic
    ? {
        id: 'quota',
        label: 'Quota',
        kind: 'periodic',
        remaining,
        ...(limit !== undefined ? { limit } : {}),
        ...(unit !== undefined ? { unit } : {}),
        ...(periodMs !== undefined ? { periodMs } : {}),
        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
      }
    : {
        id: 'balance',
        label: 'Balance',
        kind: 'pool',
        remaining,
        ...(limit !== undefined ? { limit } : {}),
        ...(unit !== undefined ? { unit } : {}),
      }
  return { quotas: [quota] }
}

/** @returns {import('dsh-quota-board/contract').QuotaAdapter} */
export function createAdapter() {
  return {
    apiVersion: 1,
    id: ADAPTER_ID,
    displayName: DISPLAY_NAME,
    match: { routeIds: ROUTE_IDS },
    ...(ENV_FALLBACK.length > 0 ? { credential: { envFallback: ENV_FALLBACK } } : {}),
    ...(ROW_GROUP === null ? {} : { rowGroup: ROW_GROUP }),
    async read(ctx) {
      const response = await requestJson(ENDPOINT, {
        headers: { authorization: `Bearer ${ctx.credential.key}` },
        signal: ctx.signal,
      })
      if (!response.ok) throw new Error(`额度接口请求失败：HTTP ${String(response.status)}`)
      return parseQuota(response.body)
    },
  }
}
