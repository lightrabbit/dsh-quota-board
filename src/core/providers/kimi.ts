/**
 * Kimi For Coding 套餐额度适配器（`GET api.kimi.com/coding/v1/usages`）。
 *
 * @module dsh-quota-board/core/providers/kimi
 */

import type { PeriodicQuota, QuotaAdapter } from '../../contract/index.js';
import { requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import {
    clampPercent,
    DAY_MS,
    HOUR_MS,
    MINUTE_MS,
    MONTH_MS,
    str,
    toIsoMs,
    toNum,
    WEEK_MS,
    windowIdForMs,
} from '../shared.js';

/**
 * Kimi `timeUnit` 代码 → 一个单位代表的毫秒数。
 *
 * 未知单位刻意不在此表中：适配器随后不给出窗口长度，而不是猜测一个会画错
 * 配速线的长度。
 */
export const TIME_UNIT_MS: Readonly<Record<string, number>> = {
    TIME_UNIT_MINUTE: MINUTE_MS,
    TIME_UNIT_HOUR: HOUR_MS,
    TIME_UNIT_DAY: DAY_MS,
    TIME_UNIT_WEEK: WEEK_MS,
};

/**
 * `usages`（复数）键 → 窗口 id、标签与名义长度，按官方客户端展示顺序。
 * `limit_month_code` 只是 `limit_month_total` 的 Code 份额，不单独成窗口。
 */
const KIMI_USAGE_WINDOWS: ReadonlyArray<readonly [string, string, string, number]> = [
    ['limit_5h', '5h', '5h', 5 * HOUR_MS],
    ['limit_7d', 'week', 'Weekly', WEEK_MS],
    ['limit_month_total', 'month', 'Monthly', MONTH_MS],
];

function hasUsage(used: number | undefined, remaining: number | undefined, limit: number | undefined): boolean {
    return used !== undefined || remaining !== undefined || limit !== undefined;
}

/** `limits[]` 行：各自携带 `window.duration` × `window.timeUnit`。 */
function kimiLimitRows(limits: unknown): PeriodicQuota[] {
    const quotas: PeriodicQuota[] = [];
    if (!Array.isArray(limits)) return quotas;
    for (const entry of limits) {
        if (typeof entry !== 'object' || entry === null) continue;
        const detail = (entry as Record<string, unknown>).detail;
        const window = (entry as Record<string, unknown>).window;
        if (typeof detail !== 'object' || detail === null) continue;
        const row = detail as Record<string, unknown>;
        const duration = typeof window === 'object' && window !== null ? toNum((window as Record<string, unknown>).duration) : undefined;
        const unit = typeof window === 'object' && window !== null ? str((window as Record<string, unknown>).timeUnit) : undefined;
        const unitMs = unit === undefined ? undefined : TIME_UNIT_MS[unit];
        const periodMs = duration !== undefined && unitMs !== undefined ? duration * unitMs : undefined;
        // 可识别单位给出共享 key；否则保留供应商的 w-<duration> 仅作展示，不是长度。
        const id = windowIdForMs(periodMs)
            ?? (duration !== undefined ? `w-${String(duration)}` : 'window');
        const used = toNum(row.used);
        const remaining = toNum(row.remaining);
        const limit = toNum(row.limit);
        if (!hasUsage(used, remaining, limit)) continue;
        const resetAtMs = toIsoMs(row.resetTime);
        quotas.push({
            id,
            label: str(row.name) ?? id,
            kind: 'periodic',
            ...(used !== undefined ? { used } : {}),
            ...(remaining !== undefined ? { remaining } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(periodMs !== undefined ? { periodMs } : {}),
            ...(resetAtMs !== undefined ? { resetAtMs } : {}),
        });
    }
    return quotas;
}

/**
 * Kimi For Coding 额度解析（纯函数）。
 *
 * `usages`（复数）是权威来源；当它存在时忽略旧版 `usage` 桩。只有完全不存在
 * `usages` 对象时才回退到 `limits[]` + `usage` 的旧格式；`usages` 存在但没有
 * 已知条目时仍可读取自描述的 `limits[]`，但不得回退 `usage`。
 */
export function parseKimiPlan(root: Record<string, unknown>): { planName?: string; quotas: PeriodicQuota[] } {
    const quotas: PeriodicQuota[] = [];
    const usages = root.usages;
    if (typeof usages === 'object' && usages !== null && !Array.isArray(usages)) {
        const map = usages as Record<string, unknown>;
        for (const [key, id, label, periodMs] of KIMI_USAGE_WINDOWS) {
            const raw = map[key];
            if (typeof raw !== 'object' || raw === null) continue;
            const entry = raw as Record<string, unknown>;
            const ratio = toNum(entry.used_ratio);
            if (ratio === undefined) continue;
            const resetAtMs = toIsoMs(entry.reset_time);
            quotas.push({
                id,
                label,
                kind: 'periodic',
                usedPercent: clampPercent(ratio * 100),
                periodMs,
                ...(resetAtMs !== undefined ? { resetAtMs } : {}),
            });
        }
        if (quotas.length === 0) quotas.push(...kimiLimitRows(root.limits));
    }
    else {
        quotas.push(...kimiLimitRows(root.limits));
        if (!quotas.some(quota => quota.id === 'week')) {
            const usage = root.usage;
            if (typeof usage === 'object' && usage !== null) {
                const weekly = usage as Record<string, unknown>;
                const used = toNum(weekly.used);
                const remaining = toNum(weekly.remaining);
                const limit = toNum(weekly.limit);
                if (hasUsage(used, remaining, limit)) {
                    const resetAtMs = toIsoMs(weekly.resetTime);
                    quotas.push({
                        id: 'week',
                        label: 'Weekly',
                        kind: 'periodic',
                        ...(used !== undefined ? { used } : {}),
                        ...(remaining !== undefined ? { remaining } : {}),
                        ...(limit !== undefined ? { limit } : {}),
                        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
                        periodMs: WEEK_MS,
                    });
                }
            }
        }
    }
    const user = root.user;
    const membership = typeof user === 'object' && user !== null ? (user as Record<string, unknown>).membership : undefined;
    const planName = typeof membership === 'object' && membership !== null
        ? str((membership as Record<string, unknown>).level)
        : undefined;
    return { ...(planName !== undefined ? { planName } : {}), quotas };
}

/** Kimi For Coding 套餐适配器。 */
export const KIMI_CODING_ADAPTER: QuotaAdapter = {
    apiVersion: 1,
    id: 'kimi-coding',
    displayName: 'Kimi For Coding',
    match: {
        routeIds: ['kimi-coding'],
        baseURLRules: [{ host: 'api.kimi.com', pathPrefix: '/coding' }],
    },
    async read(ctx) {
        const apiKey = ctx.credential.key;
        const response = await requestJson('https://api.kimi.com/coding/v1/usages', {
            headers: { authorization: `Bearer ${apiKey}` },
            signal: ctx.signal,
        });
        if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
        if (typeof response.body !== 'object' || response.body === null) throw new Error('无法识别的套餐额度响应结构');
        const parsed = parseKimiPlan(response.body as Record<string, unknown>);
        if (parsed.quotas.length === 0) throw new Error('无法识别的套餐额度响应结构');
        return {
            ...(parsed.planName !== undefined ? { planName: parsed.planName } : {}),
            quotas: parsed.quotas,
        };
    },
};
