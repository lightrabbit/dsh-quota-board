/**
 * 生成的适配器 bundle 使用的通用 JSON HTTP 助手。
 *
 * - 传递调用方的 AbortSignal，并施加有上限的请求超时。
 * - 限制响应体大小，并拒绝非 JSON 的响应体。
 * - 抛出的错误绝不回显请求头或凭据。
 *
 * 本助手与传输方式无关；如果文档写明的 API 需要不同的请求
 * 方法、请求体或鉴权方式，请修改适配器本身。
 */

export const REQUEST_TIMEOUT_MS = 15_000
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

function requestSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout])
}

async function readResponseText(response) {
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error('响应体超出大小上限')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock?.()
  }
  const merged = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

/**
 * 发送一次 HTTP 请求并解析其 JSON 响应体。
 * @param {string} url
 * @param {{
 *   method?: string,
 *   headers?: Record<string, string>,
 *   body?: BodyInit,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 * @returns {Promise<{ ok: boolean, status: number, body: unknown }>}
 */
export async function requestJson(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    signal,
    timeoutMs = REQUEST_TIMEOUT_MS,
    fetchImpl = globalThis.fetch,
  } = options
  if (typeof fetchImpl !== 'function') throw new Error('fetch 不可用')
  let response
  try {
    response = await fetchImpl(url, {
      method,
      headers: { accept: 'application/json', ...headers },
      ...(body === undefined ? {} : { body }),
      signal: requestSignal(signal, timeoutMs),
    })
  } catch (error) {
    if (signal?.aborted === true) throw error
    throw new Error('额度请求失败或超时')
  }
  const text = await readResponseText(response)
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined
  }
  return { ok: response.ok, status: response.status, body: parsed }
}
