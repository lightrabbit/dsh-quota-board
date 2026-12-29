/**
 * 外部 Host-only 适配器 bundle 示例（合成供应商 Acme LLM）。
 *
 * 这是默认不安装的模板：它只做一件事——在自己的插件生命周期内通过
 * `ctx.quotaAdapters.register(adapter)` 注册一个 `QuotaAdapter`。注册的
 * disposer 由 `quotaAdapters` 服务绑定到本插件 fiber；本插件卸载时适配器
 * 自动从后续轮询中移除。
 *
 * 公共契约只从 `dsh-quota-board/contract` 以类型导入（当前文件为纯 JS，
 * 用 JSDoc 标注）；适配器是受信任代码，可以自由使用 GET/POST/SDK/RPC，
 * 不提供 UI DSL 或样式注入。返回值由 quota-board 在入快照前白名单重建、
 * 脱敏并挂载 badges / warnings / pricing / rateMultipliers。
 *
 * @typedef {import('dsh-quota-board/contract').QuotaAdapter} QuotaAdapter
 * @typedef {import('dsh-quota-board/contract').AdapterReadContext} AdapterReadContext
 * @typedef {import('dsh-quota-board/contract').AdapterRead} AdapterRead
 * @typedef {import('dsh-quota-board/contract').Quota} Quota
 */

/** DSH Loader 行名（与 package.json 的包名对应）。 */
export const name = 'quota-board-example-adapter'
/** 只有 `quotaAdapters` 服务就绪后才启动本插件。 */
export const inject = ['quotaAdapters']

const ENDPOINT = 'https://api.acme.example/v1/quota'

/**
 * 创建一个合成供应商适配器；真实模板可以替换为自己的 API。
 *
 * @returns {QuotaAdapter}
 */
export function createExampleAdapter() {
  return {
    apiVersion: 1,
    id: 'acme-llm-example',
    displayName: 'Acme LLM (example)',
    match: {
      // 精确匹配已配置的 LLM 路由 `acme-llm`；也可只用 baseURLRules 匹配自定义路由。
      routeIds: ['acme-llm'],
      baseURLRules: [{ host: 'api.acme.example', pathPrefix: '' }],
    },
    credential: { envFallback: ['ACME_API_KEY'] },
    /**
     * 读取 Acme 的额度事实。传输完全由适配器负责（这里用全局 fetch）。
     *
     * @param {AdapterReadContext} ctx
     * @returns {Promise<AdapterRead>}
     */
    async read(ctx) {
      // 必须遵循 ctx.signal，使 quota-board 销毁/取消时及时中止请求。
      const response = await fetch(ENDPOINT, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${ctx.credential.key}`,
          accept: 'application/json',
        },
        signal: ctx.signal,
      })
      if (!response.ok) throw new Error(`Acme quota HTTP ${String(response.status)}`)
      const body = await response.json()
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        throw new Error('unrecognized Acme quota response')
      }
      if (typeof body.remaining !== 'number' || !Number.isFinite(body.remaining) || body.remaining < 0) {
        throw new Error('unrecognized Acme quota remaining')
      }
      const periodMs = typeof body.periodMs === 'number' && body.periodMs > 0 ? body.periodMs : undefined
      const resetAtMs = typeof body.resetAtMs === 'number' && body.resetAtMs > 0 ? body.resetAtMs : undefined
      const total = typeof body.total === 'number' && Number.isFinite(body.total) && body.total >= 0
        ? body.total
        : undefined
      const unit = typeof body.unit === 'string' && body.unit.trim() !== '' ? body.unit.trim() : undefined
      /** @type {Quota} */
      const quota = {
        id: periodMs !== undefined || resetAtMs !== undefined ? 'daily' : 'balance',
        label: periodMs !== undefined || resetAtMs !== undefined ? 'Daily' : 'balance',
        kind: periodMs !== undefined || resetAtMs !== undefined ? 'periodic' : 'pool',
        remaining: body.remaining,
        ...(total !== undefined ? { limit: total } : {}),
        ...(unit !== undefined ? { unit } : {}),
        ...(periodMs !== undefined ? { periodMs } : {}),
        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
      }
      const badge = typeof body.badgeText === 'string' && body.badgeText.trim() !== ''
        ? {
            id: 'acme-promo',
            text: body.badgeText.trim(),
            ...(typeof body.badgeTooltip === 'string' && body.badgeTooltip.trim() !== ''
              ? { tooltip: body.badgeTooltip.trim() }
              : {}),
          }
        : undefined
      return {
        ...(typeof body.plan === 'string' && body.plan.trim() !== '' ? { planName: body.plan.trim() } : {}),
        quotas: [quota],
        ...(badge !== undefined ? { badges: [badge] } : {}),
        ...(typeof body.warning === 'string' && body.warning.trim() !== ''
          ? { warnings: [body.warning.trim()] }
          : {}),
      }
    },
  }
}

/**
 * Cordis 插件入口：在调用方 fiber 内注册适配器；无需手写卸钩子，服务会把
 * 注册绑定到本 fiber 的 effect，插件卸载即自动注销。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  ctx.quotaAdapters.register(createExampleAdapter())
}
