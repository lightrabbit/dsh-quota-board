/**
 * QwenWork（千问办公）积分池解析与适配器。
 *
 * QwenWork 是**不重置积分池**：有 `total` / `used` / `remaining` 而没有任何
 * 额度重置时刻。这里保留两套百分比口径：
 * - `used / total * 100` 精确推导；
 * - 降级路径只有 `usedPercentage` / `total_usage_percentage`（0..1 比例）时
 *   换算成 0..100，且以只读真实百分比为准，绝不把缺失的 `remaining` 写成 0。
 *
 * 连接器认证与 OAuth 生命周期属于 `dsh-qwenwork-connect`，由宿主注入的
 * {@link QwenworkConnector} 适配，不在此复刻。
 *
 * @module dsh-quota-board/core/providers/qwenwork
 */

import type {
    PoolQuota,
    QuotaAdapter,
    RateMultiplier,
} from '../../contract/index.js';
import { markConnectorAdapter } from '../adapter-internals.js';
import { clampPercent, str, toNum } from '../shared.js';

/** 供应商路由 id → QwenWork 站点 id 映射。 */
export const QWENWORK_SITES: Readonly<Record<string, 'cn' | 'intl'>> = {
    'qwenwork': 'cn',
    'qwenwork-intl': 'intl',
};

/** 解析后的 QwenWork 账号画面。 */
export interface QwenworkParse {
    planName?: string;
    quota: PoolQuota;
    degraded: boolean;
}

/**
 * 从 QwenWork 额度对象计算已用百分比。
 *
 * 优先精确 `used / total * 100`；没有 `total` 时回退到 `usedPercentage`
 * （降级 `/api/v2/quota/usage` 路径下的 0..1 比例会 ×100，已是 0..100 的
 * 整数保持原样）。
 */
export function qwenworkUsedPercent(quota: Record<string, unknown> | undefined): number | undefined {
    if (quota === undefined) return undefined;
    const used = toNum(quota.used);
    const total = toNum(quota.total);
    if (used !== undefined && total !== undefined && total > 0) return clampPercent((used / total) * 100);
    const percentage = toNum(quota.usedPercentage)
        ?? toNum(quota.total_usage_percentage)
        ?? toNum(quota.percentage);
    if (percentage === undefined) return undefined;
    const raw = quota.total === null || quota.total === undefined;
    return clampPercent(raw && percentage <= 1 ? percentage * 100 : percentage);
}

/**
 * 解析连接器 `getAccountContext()` 结果：
 * `{ plan: { name, pid }, quota: { remaining, total, used, unit, exceeded, usedPercentage } }`。
 *
 * `plan.next_due_date` 是订阅续费日，不是额度重置，故不映射为 `resetAtMs`。
 */
export function parseQwenworkOverview(overview: unknown): QwenworkParse | undefined {
    if (typeof overview !== 'object' || overview === null) return undefined;
    const record = overview as Record<string, unknown>;
    const quotaRaw = record.quota;
    if (typeof quotaRaw !== 'object' || quotaRaw === null) return undefined;
    const quota = quotaRaw as Record<string, unknown>;
    const remaining = toNum(quota.remaining);
    const total = toNum(quota.total);
    const used = toNum(quota.used);
    const computedPercent = qwenworkUsedPercent(quota);
    if (remaining === undefined && used === undefined && computedPercent === undefined) return undefined;
    const planRaw = record.plan;
    const planName = typeof planRaw === 'object' && planRaw !== null
        ? str((planRaw as Record<string, unknown>).name) ?? str((planRaw as Record<string, unknown>).pid)
        : undefined;
    const unit = str(quota.unit);
    const derivable = used !== undefined && total !== undefined && total > 0;
    const usedPercent = derivable ? undefined : computedPercent;
    const pool: PoolQuota = {
        id: 'balance',
        label: 'balance',
        kind: 'pool',
        ...(remaining !== undefined ? { remaining } : {}),
        ...(used !== undefined ? { used } : {}),
        ...(total !== undefined ? { limit: total } : {}),
        ...(unit !== undefined ? { unit } : {}),
        ...(usedPercent !== undefined ? { usedPercent } : {}),
    };
    return {
        ...(planName !== undefined ? { planName } : {}),
        quota: pool,
        degraded: record.degraded === true,
    };
}

/** 宿主注入的连接器能力（认证/额度读取/倍率装饰均由连接器与 Host 提供）。 */
export interface QwenworkConnector {
    /** 读取一个站点的原始账号上下文；结构性未登录时抛出带 `CREDENTIALS_MISSING` 的错误。 */
    readAccountContext(siteId: 'cn' | 'intl', signal: AbortSignal): Promise<unknown>;
    /** 读取模型倍率装饰；失败应自行降级为空数组。 */
    readRateMultipliers(providerId: string): Promise<readonly RateMultiplier[]>;
}

/** QwenWork 同协议适配器工厂（内置连接器与宿主测试注入均走此路径）。 */
export function createQwenworkAdapter(connector: QwenworkConnector): QuotaAdapter {
    return markConnectorAdapter({
        apiVersion: 1,
        id: 'qwenwork',
        displayName: 'QwenWork',
        match: {
            routeIds: ['qwenwork', 'qwenwork-intl'],
        },
        async read(ctx) {
            const siteId = QWENWORK_SITES[ctx.route.id];
            if (siteId === undefined) throw new Error(`不支持的 QwenWork 路由 ${ctx.route.id}`);
            const overview = await connector.readAccountContext(siteId, ctx.signal);
            const parsed = parseQwenworkOverview(overview);
            if (parsed === undefined) throw new Error('无法识别的 QwenWork 账户上下文');
            const rateMultipliers = await connector.readRateMultipliers(ctx.route.id);
            return {
                ...(parsed.planName !== undefined ? { planName: parsed.planName } : {}),
                quotas: [parsed.quota],
                ...(rateMultipliers.length > 0 ? { rateMultipliers } : {}),
            };
        },
    });
}
