/**
 * GLM Coding Plan 适配器：CN（`open.bigmodel.cn`）与国际（`api.z.ai`）由同一
 * 工厂生成，每个主机声明三条可信 baseURL 规则。
 *
 * GLM 鉴权使用**原始 key**（不加 `Bearer` 前缀）；`TIME_LIMIT` 是每分钟 MCP
 * 请求上限，不是套餐窗口。
 *
 * 峰谷徽标只显示套餐中性的「峰/谷」文本：官方现行积分制倍率因套餐版本/模型
 * 而异且 API 不返回套餐版本/倍率，因此适配器不猜数值 `rateMultipliers`。
 *
 * @module dsh-quota-board/core/providers/glm
 */

import type { PeriodicQuota, ProviderBadge, QuotaAdapter } from '../../contract/index.js';
import { builtinNow, requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { clampPercent, HOUR_MS, MONTH_MS, str, toIsoMs, toNum, WEEK_MS } from '../shared.js';
import { isWorkday, shanghaiClock } from './schedule.js';

/** GLM 官方峰谷规则来源（核查日期 2026-12-24）。 */
export const GLM_RATE_SOURCES = [
    'https://docs.bigmodel.cn/cn/coding-plan/overview#用量说明',
    'https://docs.bigmodel.cn/cn/coding-plan/notice/usage-revision',
] as const;
/** 本轮核对官方规则的日期。 */
export const GLM_CHECKED_DATE = '2026-12-24';

/** GLM `unit` 代码 → 窗口 id。3 = 滚动 5h，5 = month，6 = week。 */
export const GLM_UNIT_KEYS: Readonly<Record<number, string>> = { 3: '5h', 5: 'month', 6: 'week' };

/** 由 GLM unit 代码映射出的名义窗口长度。 */
export function glmWindowLength(unit: number | undefined): number | undefined {
    if (unit === 3) return 5 * HOUR_MS;
    if (unit === 6) return WEEK_MS;
    if (unit === 5) return MONTH_MS;
    return undefined;
}

/** 给定时刻的 GLM 峰谷时段：UTC+8 周一至周五 14:00–18:00 为峰，其余为谷。 */
export function glmPeriodAt(nowMs: number): 'peak' | 'valley' {
    const clock = shanghaiClock(nowMs);
    if (!isWorkday(clock)) return 'valley';
    const start = 14 * 60;
    const end = 18 * 60;
    return clock.minutes >= start && clock.minutes < end ? 'peak' : 'valley';
}

/** 当前时刻的 GLM 紧凑徽标（「峰」/「谷」）与由适配器决定的 hover 说明。 */
export function glmBadgeAt(nowMs: number): ProviderBadge {
    const period = glmPeriodAt(nowMs);
    const text = period === 'peak' ? '峰' : '谷';
    const tooltip = [
        `当前：${text}`,
        '窗口：工作日 14:00–18:00（UTC+8）为峰，其余为谷',
        '积分倍率因套餐版本/模型而异',
    ].join('\n');
    return { id: 'peak-valley', text, tooltip };
}

/** 纯函数解析 GLM Coding Plan 响应。 */
export function parseGlmPlan(body: unknown): { planName?: string; quotas: PeriodicQuota[] } | undefined {
    if (typeof body !== 'object' || body === null) return undefined;
    const root = body as Record<string, unknown>;
    if (root.success !== true) return undefined;
    const data = root.data;
    if (typeof data !== 'object' || data === null) return undefined;
    const limits = (data as Record<string, unknown>).limits;
    if (!Array.isArray(limits)) return undefined;
    const quotas: PeriodicQuota[] = [];
    for (const entry of limits) {
        if (typeof entry !== 'object' || entry === null) continue;
        const row = entry as Record<string, unknown>;
        const kind = str(row.type);
        if (kind === 'TIME_LIMIT') continue;
        const unit = toNum(row.unit);
        const id = unit === undefined ? undefined : GLM_UNIT_KEYS[unit];
        // 未知单位不渲染，避免编造一个窗口。
        if (id === undefined) continue;
        if (kind !== 'TOKENS_LIMIT' && kind !== 'CREDIT_LIMIT') continue;
        const periodMs = glmWindowLength(unit);
        const resetAtMs = toIsoMs(row.nextResetTime);
        const percentage = toNum(row.percentage);
        let used: number | undefined;
        let limit: number | undefined;
        let usedPercent: number | undefined;
        if (kind === 'TOKENS_LIMIT') {
            if (percentage === undefined) continue;
            usedPercent = clampPercent(percentage);
        }
        else {
            used = toNum(row.currentValue);
            limit = toNum(row.usage);
            const derivable = used !== undefined && limit !== undefined && limit > 0;
            if (!derivable && percentage !== undefined) usedPercent = clampPercent(percentage);
        }
        if (used === undefined && usedPercent === undefined) {
            // 只有 limit 或只有 percentage 之外的字段：无法给出可读用量，丢弃。
            if (usedPercent === undefined && used === undefined) continue;
        }
        quotas.push({
            id,
            label: id,
            kind: 'periodic',
            ...(usedPercent !== undefined ? { usedPercent } : {}),
            ...(used !== undefined ? { used } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(periodMs !== undefined ? { periodMs } : {}),
            ...(resetAtMs !== undefined ? { resetAtMs } : {}),
        });
    }
    if (quotas.length === 0) return undefined;
    return {
        planName: str((data as Record<string, unknown>).level),
        quotas,
    };
}

function createGlmAdapter(host: string, routeIds: readonly string[], id: string): QuotaAdapter {
    return {
        apiVersion: 1,
        id,
        displayName: 'GLM Coding Plan',
        match: {
            routeIds,
            baseURLRules: [
                { host, pathPrefix: '/api/coding/paas' },
                { host, pathPrefix: '/api/paas' },
                { host, pathPrefix: '/api/anthropic' },
            ],
        },
        async read(ctx) {
            const apiKey = ctx.credential.key;
            const response = await requestJson(`https://${host}/api/monitor/usage/quota/limit`, {
                headers: { 'authorization': apiKey, 'accept-language': 'en-US,en' },
                signal: ctx.signal,
            });
            if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
            const parsed = parseGlmPlan(response.body);
            if (parsed === undefined) throw new Error('无法识别的套餐额度响应结构');
            const nowMs = builtinNow();
            return {
                ...(parsed.planName !== undefined ? { planName: parsed.planName } : {}),
                quotas: parsed.quotas,
                badges: [glmBadgeAt(nowMs)],
            };
        },
    };
}

/** GLM Coding Plan 中国区（`zai-coding-cn`）。 */
export const GLM_CN_ADAPTER = createGlmAdapter('open.bigmodel.cn', ['zai-coding-cn'], 'glm-cn');
/** GLM Coding Plan 国际区（`zai`, `zai-coding`）。 */
export const GLM_INTL_ADAPTER = createGlmAdapter('api.z.ai', ['zai', 'zai-coding'], 'glm-intl');
