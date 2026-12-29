/**
 * 生成的 Host-only 额度适配器 bundle 入口。
 * 在本插件的 fiber 上注册适配器；插件卸载时会自动注销它。
 */
import { createAdapter } from './adapter.js'

export const name = {{PACKAGE_JSON}}
export const inject = ['quotaAdapters']

export function apply(ctx) {
  ctx.quotaAdapters.register(createAdapter())
}
