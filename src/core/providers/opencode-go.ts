/**
 * OpenCode Go 套餐适配器：仅百分比口径的 rolling / weekly / monthly 窗口。
 *
 * @module dsh-quota-board/core/providers/opencode-go
 */

import type { PeriodicQuota, QuotaAdapter } from '../../contract/index.js';
import { requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { clampPercent, HOUR_MS, MONTH_MS, toIsoMs, toNum, WEEK_MS } from '../shared.js';

/** 解析 OpenCode Go 响应为契约周期额度。 */
export function parseOpenCodeGoPlan(body: unknown): PeriodicQuota[] | undefined {
    if (typeof body !== 'object' || body === null) return undefined;
    const usage = (body as Record<string, unknown>).usage;
    if (typeof usage !== 'object' || usage === null) return undefined;
    const quotas: PeriodicQuota[] = [];
    const keys: Array<[string, string, number]> = [
        ['rolling', '5h', 5 * HOUR_MS],
        ['weekly', 'week', WEEK_MS],
        ['monthly', 'month', MONTH_MS],
    ];
    for (const [field, id, periodMs] of keys) {
        const entry = (usage as Record<string, unknown>)[field];
        if (typeof entry !== 'object' || entry === null) continue;
        const row = entry as Record<string, unknown>;
        const percent = toNum(row.percent);
        if (percent === undefined) continue;
        // 0% 的 resetsAt 是占位值（now + window）；丢弃它而不是画一个伪造时刻。
        const resetAtMs = percent === 0 ? undefined : toIsoMs(row.resetsAt);
        quotas.push({
            id,
            label: id,
            kind: 'periodic',
            usedPercent: clampPercent(percent),
            ...(resetAtMs !== undefined ? { resetAtMs } : {}),
            periodMs,
        });
    }
    return quotas.length > 0 ? quotas : undefined;
}

/** OpenCode Go 套餐适配器。 */
export const OPENCODE_GO_ADAPTER: QuotaAdapter = {
    apiVersion: 1,
    id: 'opencode-go',
    displayName: 'OpenCode Go',
    match: {
        routeIds: ['opencode-go'],
        baseURLRules: [{ host: 'opencode.ai', pathPrefix: '/zen/go' }],
    },
    async read(ctx) {
        const apiKey = ctx.credential.key;
        const response = await requestJson('https://opencode.ai/zen/go/v1/usage', {
            headers: { authorization: `Bearer ${apiKey}` },
            signal: ctx.signal,
        });
        if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
        const quotas = parseOpenCodeGoPlan(response.body);
        if (quotas === undefined) throw new Error('无法识别的套餐额度响应结构');
        return { quotas };
    },
};
