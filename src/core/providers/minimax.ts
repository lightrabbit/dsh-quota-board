/**
 * MiniMax Coding Plan 适配器：CN/国际由同一工厂生成。
 *
 * 供应商上报的是**剩余**百分比，因此已用百分比 = 100 - remaining。
 *
 * @module dsh-quota-board/core/providers/minimax
 */

import type { PeriodicQuota, QuotaAdapter } from '../../contract/index.js';
import { requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { clampPercent, HOUR_MS, toIsoMs, toNum, WEEK_MS } from '../shared.js';

/** 解析 MiniMax `model_remains` 响应为契约周期额度。 */
export function parseMinimaxPlan(body: unknown): PeriodicQuota[] | undefined {
    if (typeof body !== 'object' || body === null) return undefined;
    const remains = (body as Record<string, unknown>).model_remains;
    if (!Array.isArray(remains)) return undefined;
    const general = remains.find(entry => typeof entry === 'object' && entry !== null
        && (entry as Record<string, unknown>).model_name === 'general');
    if (typeof general !== 'object' || general === null) return undefined;
    const row = general as Record<string, unknown>;
    const quotas: PeriodicQuota[] = [];
    const intervalRemaining = toNum(row.current_interval_remaining_percent);
    if (intervalRemaining !== undefined) {
        const resetAtMs = toIsoMs(row.end_time);
        quotas.push({
            id: '5h',
            label: '5h',
            kind: 'periodic',
            usedPercent: clampPercent(100 - intervalRemaining),
            ...(resetAtMs !== undefined ? { resetAtMs } : {}),
            periodMs: 5 * HOUR_MS,
        });
    }
    if (row.current_weekly_status === 1) {
        const weeklyRemaining = toNum(row.current_weekly_remaining_percent);
        if (weeklyRemaining !== undefined) {
            const resetAtMs = toIsoMs(row.weekly_end_time);
            quotas.push({
                id: 'week',
                label: 'week',
                kind: 'periodic',
                usedPercent: clampPercent(100 - weeklyRemaining),
                ...(resetAtMs !== undefined ? { resetAtMs } : {}),
                periodMs: WEEK_MS,
            });
        }
    }
    return quotas.length > 0 ? quotas : undefined;
}

function createMinimaxAdapter(host: string, routeId: string, id: string): QuotaAdapter {
    return {
        apiVersion: 1,
        id,
        displayName: 'MiniMax Coding Plan',
        match: {
            routeIds: [routeId],
            baseURLRules: [{ host, pathPrefix: '' }],
        },
        async read(ctx) {
            const apiKey = ctx.credential.key;
            const response = await requestJson(`https://${host}/v1/api/openplatform/coding_plan/remains`, {
                headers: { authorization: `Bearer ${apiKey}` },
                signal: ctx.signal,
            });
            if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
            const quotas = parseMinimaxPlan(response.body);
            if (quotas === undefined) throw new Error('无法识别的套餐额度响应结构');
            return { quotas };
        },
    };
}

/** MiniMax 中国区路由（`minimax-cn`）。 */
export const MINIMAX_CN_ADAPTER = createMinimaxAdapter('api.minimaxi.com', 'minimax-cn', 'minimax-cn');
/** MiniMax 国际区路由（`minimax`）。 */
export const MINIMAX_INTL_ADAPTER = createMinimaxAdapter('api.minimax.io', 'minimax', 'minimax-intl');
