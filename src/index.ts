/**
 * dsh-quota-board 的 Host 半：一个探测服务、两条 JSON 路由，以及
 * `query_model_quota` agent 工具。
 *
 * 浮动面板属于 Client 半（`./client`）；本模块只处理 Host 侧逻辑。
 * 这里没有任何代码会打印或持久化凭据值。
 *
 * @module dsh-quota-board
 */

import type { Context } from '@deepseek-ai/cordis';
import { resolveConfig } from './config.js';
import type { QuotaBoardConfigFields } from './config.js';
import { registerAuthoringSkill } from './host/authoring-skill.js';
import { createBuiltInAdapters } from './host/builtin-adapters.js';
import { installModelActivityHook } from './host/activity-hook.js';
import { QuotaAdaptersService } from './host/quota-adapters.js';
import { QuotaService } from './host/quota-service.js';
import { mountQuotaRoutes } from './host/routes.js';
import { buildQuotaTool } from './host/tool.js';

export { Config, resolveConfig } from './config.js';
export type { QuotaBoardConfigFields, ResolvedQuotaBoardConfig } from './config.js';
export { QuotaService } from './host/quota-service.js';
export { QuotaAdaptersService } from './host/quota-adapters.js';
export { OVERVIEW_PATH, REFRESH_PATH } from './host/routes.js';
export * from './core/types.js';
export type {
    AdapterBaseURLRule,
    AdapterCredentialPolicy,
    AdapterMatch,
    AdapterRead,
    AdapterReadContext,
    AdapterRoute,
    PeriodicQuota,
    PoolQuota,
    ProviderBadge,
    ProviderBadgeTable,
    Quota,
    QuotaAdapter,
    QuotaAdapterDisposer,
    QuotaAdapterRegistry,
    QuotaBase,
    QuotaCredentialKind,
    QuotaUnit,
    ResolvedQuotaCredential,
} from './contract/index.js';
export type { FoldableRoute } from './core/fold.js';

/** 稳定的插件/入口名。 */
export const name = 'quota-board';

/**
 * 不硬依赖任何服务：工具与路由各自通过自己的 `ctx.inject` 挂载，
 * 因此缺少其中一项服务时另一项仍能运行（两项都缺失时
 * 插件仅空载待机，不会报错）。
 */
export const inject: string[] = [];

/**
 * 激活 Host 半。
 *
 * @param ctx Host 上下文。
 * @param config 该行的配置（易变字段以活跃引用形式到达）。
 */
export function apply(ctx: Context, config?: QuotaBoardConfigFields): void {
    // 易变配置字段是活跃引用：Host 把新值写进引用，并在本 fiber 上广播
    // `loader/volatile-update`，而不是重新挂载该行，
    // 因此配置保存时不会重新执行 `apply`。每轮都读取这些引用
    // （并在该事件上对账），正是 `enabled` / `pollIntervalSec` 的改动
    // 免重启生效的原因。
    const resolved = resolveConfig(config);
    // 无论是否启用轮询都提供服务并注册内置适配器：外部适配器可以依赖
    // `quotaAdapters` 服务，而 `enabled` 只控制面板轮询。
    const adapterService = new QuotaAdaptersService(ctx);
    const builtins = createBuiltInAdapters(ctx);
    ctx.effect(() => {
        for (const adapter of builtins.adapters) adapterService.registerBuiltin(adapter);
        return () => {
            void Promise.resolve(builtins.dispose()).catch(() => undefined);
        };
    }, 'quota-board: built-in quota adapters');
    // skill 发现与面板轮询相互正交：即使 `enabled: false` 也要注册；
    // 软依赖的 `skills` 注入保证插件在没有 skills 服务的组合里
    // 依然可用。
    registerAuthoringSkill(ctx);
    if (!resolved.enabled) return;
    const service = new QuotaService(ctx, {
        pollIntervalSec: () => resolveConfig(config).pollIntervalSec,
        activityEnabled: () => resolveConfig(config).activityRefresh,
        activityThrottleMs: () => resolveConfig(config).activityThrottleSec * 1000,
        activityDebounceMs: () => resolveConfig(config).activityDebounceSec * 1000,
    });
    ctx.effect(() => {
        void service.start();
        return () => {
            service.dispose();
        };
    }, 'quota-board: probe service');
    // 模型补全活动钩子：按供应商节流 + 防抖的定向刷新。
    // 包在 ctx.effect 里，HMR / fiber 拆卸时会注销监听器与定时器。
    ctx.effect(() => installModelActivityHook(ctx, (routeId) => {
        service.pokeActivity(routeId);
    }), 'quota-board: model activity hook');
    const onVolatileUpdate = ctx.on.bind(ctx) as unknown as
    (event: 'loader/volatile-update', listener: () => void) => () => void;
    onVolatileUpdate('loader/volatile-update', () => {
        service.invalidateRouteIndex();
        const next = resolveConfig(config);
        if (next.enabled) service.resume();
        else service.pause();
        if (!next.activityRefresh) service.pauseActivity();
    });
    mountQuotaRoutes(ctx, service);
    ctx.inject(['tools'], (inner) => {
        inner.effect(() => inner.tools.register(buildQuotaTool(service)), 'quota-board: query_model_quota');
    });
}
