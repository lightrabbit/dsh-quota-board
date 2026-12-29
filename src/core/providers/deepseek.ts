/**
 * DeepSeek 余额与官方峰谷价格适配器。
 *
 * 余额来自 `GET /user/balance`；峰谷判定与价格是官方文档的静态事实
 * （核查日期 2026-12-24，仅内部使用，不进入公共契约）。法定节假日没有
 * 官方日期表，因此工作日高峰窗口内只显示 `峰?` 且不输出确定 pricing。
 *
 * @module dsh-quota-board/core/providers/deepseek
 */

import type {
    PricingRow,
    ProviderBadge,
    ProviderBadgeTable,
    QuotaAdapter,
} from '../../contract/index.js';
import { builtinNow, requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { str, toNum } from '../shared.js';
import { shanghaiClock, isWorkday } from './schedule.js';

/** DeepSeek 官方 API origin（仅用于标识与文档）。 */
export const DEEPSEEK_API_ORIGIN = 'https://api.deepseek.com';
/** DeepSeek 官方定价来源。 */
export const DEEPSEEK_PRICING_SOURCE_URL = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/';
/** 本轮核对的官方规则日期。 */
export const DEEPSEEK_CHECKED_DATE = '2026-12-24';

type DeepSeekCurrency = 'CNY' | 'USD';
type DeepSeekRateSlot = 'peak' | 'valley';
/** 需要由适配器判定并告知展示层的价格时段。 */
export type DeepSeekPricingPeriod = 'valley' | 'peak-unverified';

interface DeepSeekPriceRow {
    readonly model: 'deepseek-flash' | 'deepseek-v4-pro';
    readonly cacheReadPer1M: number;
    readonly inputPer1M: number;
    readonly outputPer1M: number;
}

/** 官方定价表：缓存命中 / 缓存未命中（输入）/ 输出，单位每 1M token。 */
export const DEEPSEEK_PRICES: Readonly<Record<DeepSeekCurrency, Readonly<Record<DeepSeekRateSlot, readonly DeepSeekPriceRow[]>>>> = {
    CNY: {
        peak: [
            { model: 'deepseek-flash', cacheReadPer1M: 0.04, inputPer1M: 2, outputPer1M: 8 },
            { model: 'deepseek-v4-pro', cacheReadPer1M: 0.30, inputPer1M: 9, outputPer1M: 27 },
        ],
        valley: [
            { model: 'deepseek-flash', cacheReadPer1M: 0.02, inputPer1M: 1, outputPer1M: 4 },
            { model: 'deepseek-v4-pro', cacheReadPer1M: 0.15, inputPer1M: 4.5, outputPer1M: 13.5 },
        ],
    },
    USD: {
        peak: [
            { model: 'deepseek-flash', cacheReadPer1M: 0.006, inputPer1M: 0.3, outputPer1M: 1.2 },
            { model: 'deepseek-v4-pro', cacheReadPer1M: 0.044, inputPer1M: 1.32, outputPer1M: 3.96 },
        ],
        valley: [
            { model: 'deepseek-flash', cacheReadPer1M: 0.003, inputPer1M: 0.15, outputPer1M: 0.6 },
            { model: 'deepseek-v4-pro', cacheReadPer1M: 0.022, inputPer1M: 0.66, outputPer1M: 1.98 },
        ],
    },
};

function normalizeCurrency(currency: string | undefined): DeepSeekCurrency | undefined {
    const upper = currency?.trim().toUpperCase();
    return upper === 'CNY' || upper === 'USD' ? upper : undefined;
}

/**
 * 判定给定时刻的 DeepSeek 峰谷状态（北京时间）。
 *
 * 工作日 09:00–12:00 与 14:00–18:00 为高峰窗口（[start, end)）；由于官方没有
 * 法定节假日日期表，窗口内只能给出 `peak-unverified`（`峰?`）。窗口外含周末
 * 确定为 `valley`。
 */
export function deepseekPricingPeriodAt(nowMs: number): DeepSeekPricingPeriod {
    const clock = shanghaiClock(nowMs);
    if (!isWorkday(clock)) return 'valley';
    const inMorningPeak = clock.minutes >= 9 * 60 && clock.minutes < 12 * 60;
    const inAfternoonPeak = clock.minutes >= 14 * 60 && clock.minutes < 18 * 60;
    return inMorningPeak || inAfternoonPeak ? 'peak-unverified' : 'valley';
}

/** 当前时刻应显示的 DeepSeek 峰谷徽标文本。 */
export function deepseekBadgeTextAt(nowMs: number): '谷' | '峰?' {
    return deepseekPricingPeriodAt(nowMs) === 'valley' ? '谷' : '峰?';
}

/** 构造一组 DeepSeek 定价行（显式 unit 与核查日期 source）。 */
export function deepseekPricingRows(currency: DeepSeekCurrency, slot: DeepSeekRateSlot): PricingRow[] {
    return DEEPSEEK_PRICES[currency][slot].map(row => ({
        model: row.model,
        inputPer1M: row.inputPer1M,
        outputPer1M: row.outputPer1M,
        cacheReadPer1M: row.cacheReadPer1M,
        unit: currency,
        source: `deepseek-${DEEPSEEK_CHECKED_DATE}`,
    }));
}

function deepseekBadgeTable(currency: DeepSeekCurrency): ProviderBadgeTable {
    const slotLabel: Readonly<Record<DeepSeekRateSlot, string>> = { peak: '峰', valley: '谷' };
    const rows: string[][] = [];
    for (const model of ['deepseek-flash', 'deepseek-v4-pro'] as const) {
        for (const slot of ['peak', 'valley'] as const) {
            const price = DEEPSEEK_PRICES[currency][slot].find(row => row.model === model);
            if (price === undefined) continue;
            rows.push([
                model === 'deepseek-flash' ? 'Flash' : 'Pro',
                slotLabel[slot],
                String(price.inputPer1M),
                String(price.cacheReadPer1M),
                String(price.outputPer1M),
            ]);
        }
    }
    return {
        caption: `官方价格（${currency} / 每百万 token）`,
        columns: ['模型', '时段', '缓存未命中', '缓存命中', '输出'],
        rows,
    };
}

/**
 * 构造 DeepSeek 徽标的 hover 内容：只保留当前状态、高峰窗口与紧凑价格表；
 * 完整规则来源/核查日期保留在 `docs/ADAPTERS.md`。
 */
export function deepseekBadgeAt(nowMs: number, currency?: string): ProviderBadge {
    const period = deepseekPricingPeriodAt(nowMs);
    const selected = normalizeCurrency(currency);
    const currentText = period === 'valley'
        ? '当前：谷（工作日高峰窗口外）'
        : '当前：峰?（工作日高峰窗口，法定节假日未核验）';
    const lines = [
        currentText,
        '高峰窗口：工作日 09:00–12:00、14:00–18:00（北京时间）',
    ];
    if (period === 'peak-unverified') lines.push('官方无节假日日期表，峰?时不输出确定价格。');
    const table = selected === undefined ? undefined : deepseekBadgeTable(selected);
    return {
        id: 'pricing-period',
        text: deepseekBadgeTextAt(nowMs),
        tooltip: lines.join('\n'),
        ...(table !== undefined ? { table } : {}),
    };
}

/**
 * DeepSeek 余额+峰谷适配器。
 *
 * @param envFallback - 凭据链回落的环境变量名（默认 `DEEPSEEK_API_KEY`）。
 */
export function createDeepSeekAdapter(
    envFallback: readonly string[] = ['DEEPSEEK_API_KEY'],
): QuotaAdapter {
    return {
        apiVersion: 1,
        id: 'deepseek',
        displayName: 'DeepSeek',
        match: {
            routeIds: ['deepseek', 'deepseek-official'],
            familyOnlyRouteIds: ['deepseek-account'],
            baseURLRules: [{ host: 'api.deepseek.com', pathPrefix: '' }],
        },
        credential: { envFallback },
        async read(ctx) {
            const apiKey = ctx.credential.key;
            const response = await requestJson('https://api.deepseek.com/user/balance', {
                headers: { authorization: `Bearer ${apiKey}` },
                signal: ctx.signal,
            });
            if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
            const body = response.body;
            if (typeof body !== 'object' || body === null) throw new Error('无法识别的余额响应结构');
            const infos = (body as Record<string, unknown>).balance_infos;
            if (!Array.isArray(infos) || infos.length === 0) throw new Error('无法识别的余额响应结构');
            const first = infos[0];
            if (typeof first !== 'object' || first === null) throw new Error('无法识别的余额响应结构');
            const currency = str((first as Record<string, unknown>).currency);
            const total = str((first as Record<string, unknown>).total_balance);
            if (currency === undefined || total === undefined) throw new Error('无法识别的余额响应结构');
            const remaining = toNum(total);
            if (remaining === undefined) throw new Error('无法识别的余额响应结构');

            const nowMs = builtinNow();
            const period = deepseekPricingPeriodAt(nowMs);
            const unit = normalizeCurrency(currency);
            const pricing = period === 'valley' && unit !== undefined
                ? deepseekPricingRows(unit, 'valley')
                : undefined;
            return {
                quotas: [{
                    id: 'balance',
                    label: 'balance',
                    kind: 'pool',
                    remaining,
                    unit: currency,
                }],
                badges: [deepseekBadgeAt(nowMs, currency)],
                ...(pricing !== undefined ? { pricing } : {}),
            };
        },
    };
}

/** 默认 DeepSeek 单例适配器。 */
export const DEEPSEEK_ADAPTER: QuotaAdapter = createDeepSeekAdapter();
