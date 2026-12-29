/**
 * 供应商适配器读取与解析行为（统一 `QuotaAdapter.read(ctx)` 协议）。
 *
 * 所有网络都是零真实网络：内置适配器的 HTTP 传输通过 `withBuiltinRuntime`
 * 注入假 fetch，逻辑时钟通过同一运行期注入。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { withBuiltinRuntime } from '../dist/core/http.js';
import { projectAdapterRead } from '../dist/core/projection.js';
import { hasPaceLine } from '../dist/core/pace.js';
import {
    providerErrorMessage,
    redactError,
    redactLiteral,
    sanitizeError,
} from '../dist/core/redaction.js';
import { quotaUsedPercent, toIsoMs, windowIdForMs } from '../dist/core/shared.js';
import {
    DEEPSEEK_PRICES,
    DEEPSEEK_ADAPTER,
    createDeepSeekAdapter,
    deepseekBadgeAt,
    deepseekPricingPeriodAt,
    deepseekPricingRows,
} from '../dist/core/providers/deepseek.js';
import { MOONSHOT_CN_ADAPTER, MOONSHOT_INTL_ADAPTER } from '../dist/core/providers/moonshot.js';
import { KIMI_CODING_ADAPTER } from '../dist/core/providers/kimi.js';
import {
    GLM_CN_ADAPTER,
    GLM_INTL_ADAPTER,
    GLM_UNIT_KEYS,
    glmBadgeAt,
    glmPeriodAt,
    glmWindowLength,
    parseGlmPlan,
} from '../dist/core/providers/glm.js';
import { OPENCODE_GO_ADAPTER } from '../dist/core/providers/opencode-go.js';
import { MINIMAX_CN_ADAPTER, MINIMAX_INTL_ADAPTER } from '../dist/core/providers/minimax.js';
import { OPENROUTER_ADAPTER } from '../dist/core/providers/openrouter.js';
import { SILICONFLOW_CN_ADAPTER, SILICONFLOW_INTL_ADAPTER } from '../dist/core/providers/siliconflow.js';
import { ZENMUX_ADAPTER } from '../dist/core/providers/zenmux.js';
import {
    codexAccountId,
    codexWindowKey,
    parseCodexRateLimits,
} from '../dist/core/providers/codex.js';

const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
/** 2026-12-24 10:30 Asia/Shanghai（周四工作日高峰窗口）。 */
const THU_PEAK = Date.UTC(2026, 11, 24, 2, 30);
/** 2026-12-26 12:00 Asia/Shanghai（周六，确定谷）。 */
const SAT_NOON = Date.UTC(2026, 11, 26, 4, 0);

async function readAdapter(adapter, { body, status = 200, now = THU_PEAK, key = 'fixture-key', routeId } = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init });
        const ok = status >= 200 && status < 300;
        return { ok, status, headers: { get: () => null }, json: async () => body };
    };
    const request = {
        route: { id: routeId ?? adapter.match.routeIds[0] },
        credential: { kind: 'api-key', key },
        signal: new AbortController().signal,
    };
    const result = await withBuiltinRuntime({ fetchImpl, now: () => now }, () => adapter.read(request));
    return { result, projected: projectAdapterRead(result, key), calls, request };
}

test('schedule helpers: GLM 峰谷按 UTC+8 工作日 14:00–18:00，边界 [start,end)', () => {
    assert.equal(glmPeriodAt(Date.UTC(2026, 11, 24, 5, 59)), 'valley'); // 13:59
    assert.equal(glmPeriodAt(Date.UTC(2026, 11, 24, 6, 0)), 'peak'); // 14:00
    assert.equal(glmPeriodAt(Date.UTC(2026, 11, 24, 9, 59)), 'peak'); // 17:59
    assert.equal(glmPeriodAt(Date.UTC(2026, 11, 24, 10, 0)), 'valley'); // 18:00
    assert.equal(glmPeriodAt(SAT_NOON), 'valley');
    const peak = glmBadgeAt(Date.UTC(2026, 11, 24, 6, 0));
    assert.equal(peak.id, 'peak-valley');
    assert.equal(peak.text, '峰');
    assert.equal(
        peak.tooltip,
        '当前：峰\n窗口：工作日 14:00–18:00（UTC+8）为峰，其余为谷\n积分倍率因套餐版本/模型而异',
    );
    assert.equal(peak.table, undefined);
    assert.equal(peak.tooltip.includes('来源'), false);
    assert.equal(peak.tooltip.includes('2026-12-24'), false);
    assert.equal(peak.tooltip.includes('API'), false);
    assert.equal(peak.tooltip.includes('共享同一额度池'), false);
    const valley = glmBadgeAt(SAT_NOON);
    assert.equal(valley.text, '谷');
    assert.equal(valley.tooltip.split('\n')[0], '当前：谷');
    assert.equal(valley.table, undefined);
});

test('schedule helpers: DeepSeek 工作日高峰不可核验节假日显示峰?，其余确定谷', () => {
    assert.equal(deepseekPricingPeriodAt(Date.UTC(2026, 11, 24, 1, 0)), 'peak-unverified'); // 09:00
    assert.equal(deepseekPricingPeriodAt(Date.UTC(2026, 11, 24, 3, 59)), 'peak-unverified'); // 11:59
    assert.equal(deepseekPricingPeriodAt(Date.UTC(2026, 11, 24, 4, 0)), 'valley'); // 12:00
    assert.equal(deepseekPricingPeriodAt(Date.UTC(2026, 11, 24, 6, 0)), 'peak-unverified'); // 14:00
    assert.equal(deepseekPricingPeriodAt(Date.UTC(2026, 11, 24, 10, 0)), 'valley'); // 18:00
    assert.equal(deepseekPricingPeriodAt(SAT_NOON), 'valley');

    const peak = deepseekBadgeAt(THU_PEAK, 'CNY');
    assert.equal(peak.id, 'pricing-period');
    assert.equal(peak.text, '峰?');
    assert.equal(
        peak.tooltip,
        [
            '当前：峰?（工作日高峰窗口，法定节假日未核验）',
            '高峰窗口：工作日 09:00–12:00、14:00–18:00（北京时间）',
            '官方无节假日日期表，峰?时不输出确定价格。',
        ].join('\n'),
    );
    assert.equal(peak.tooltip.includes('api-docs.deepseek.com'), false);
    assert.equal(peak.tooltip.includes('2026-12-24'), false);
    assert.equal(peak.tooltip.includes('现金 token 单价'), false);
    assert.deepEqual(peak.table, {
        caption: '官方价格（CNY / 每百万 token）',
        columns: ['模型', '时段', '缓存未命中', '缓存命中', '输出'],
        rows: [
            ['Flash', '峰', '2', '0.04', '8'],
            ['Flash', '谷', '1', '0.02', '4'],
            ['Pro', '峰', '9', '0.3', '27'],
            ['Pro', '谷', '4.5', '0.15', '13.5'],
        ],
    });

    const valley = deepseekBadgeAt(SAT_NOON, 'USD');
    assert.equal(valley.text, '谷');
    assert.equal(
        valley.tooltip,
        '当前：谷（工作日高峰窗口外）\n高峰窗口：工作日 09:00–12:00、14:00–18:00（北京时间）',
    );
    assert.equal(valley.tooltip.includes('节假日'), false);
    assert.deepEqual(valley.table?.caption, '官方价格（USD / 每百万 token）');
    assert.deepEqual(valley.table?.rows, [
        ['Flash', '峰', '0.3', '0.006', '1.2'],
        ['Flash', '谷', '0.15', '0.003', '0.6'],
        ['Pro', '峰', '1.32', '0.044', '3.96'],
        ['Pro', '谷', '0.66', '0.022', '1.98'],
    ]);
    assert.ok(valley.tooltip.length <= 800, `tooltip length ${String(valley.tooltip.length)} must fit field cap`);
    assert.ok(valley.tooltip.length > 0);
    assert.equal(deepseekBadgeAt(SAT_NOON).table, undefined, 'unknown currency must not fabricate a price table');
});

test('DeepSeek: balance + valley pricing selected by balance currency (CNY/USD), no rateMultipliers', async () => {
    const cn = await readAdapter(DEEPSEEK_ADAPTER, {
        now: SAT_NOON,
        body: { balance_infos: [{ currency: 'CNY', total_balance: '66.78' }] },
    });
    assert.equal(cn.calls.length, 1);
    assert.equal(cn.calls[0].url, 'https://api.deepseek.com/user/balance');
    assert.equal(cn.calls[0].init.headers.authorization, 'Bearer fixture-key');
    assert.equal(cn.calls[0].init.method, 'GET');
    assert.deepEqual(cn.result.quotas, [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 66.78, unit: 'CNY' }]);
    assert.equal(cn.projected.windows[0].kind, 'balance');
    assert.equal(cn.projected.windows[0].remaining, 66.78);
    assert.equal(cn.projected.windows[0].currency, 'CNY');
    assert.equal(cn.result.badges[0].text, '谷');
    assert.deepEqual(cn.result.badges[0].table?.columns, ['模型', '时段', '缓存未命中', '缓存命中', '输出']);
    assert.equal(cn.result.badges[0].table?.rows.length, 4);
    assert.equal(cn.result.badges[0].tooltip?.includes('2026-12-24'), false);
    assert.equal(cn.result.pricing.length, 2);
    assert.equal(cn.result.pricing.every(row => row.unit === 'CNY'), true);
    assert.deepEqual(cn.result.pricing.map(row => row.model), ['deepseek-flash', 'deepseek-v4-pro']);
    assert.deepEqual(cn.result.pricing.map(row => row.inputPer1M), [1, 4.5]);
    assert.equal(cn.result.pricing[0].cacheReadPer1M, 0.02);
    assert.equal(cn.result.rateMultipliers, undefined);

    const us = await readAdapter(DEEPSEEK_ADAPTER, {
        now: SAT_NOON,
        body: { balance_infos: [{ currency: 'USD', total_balance: '12.00' }] },
    });
    assert.equal(us.result.pricing.every(row => row.unit === 'USD'), true);
    assert.equal(us.result.pricing[0].inputPer1M, 0.15);
    assert.equal(us.result.pricing[0].cacheReadPer1M, 0.003);
});

test('DeepSeek: weekday peak window shows 峰? and omits definite pricing', async () => {
    const peak = await readAdapter(DEEPSEEK_ADAPTER, {
        now: THU_PEAK,
        body: { balance_infos: [{ currency: 'CNY', total_balance: '66.78' }] },
    });
    assert.equal(peak.result.badges[0].text, '峰?');
    assert.match(peak.result.badges[0].tooltip, /^当前：峰\?/);
    assert.equal(peak.result.badges[0].table?.caption, '官方价格（CNY / 每百万 token）');
    assert.equal(peak.result.pricing, undefined);
    assert.equal(peak.projected.windows[0].remaining, 66.78);
    assert.equal(DEEPSEEK_PRICES.CNY.peak.length, 2);
    assert.deepEqual(deepseekPricingRows('CNY', 'peak').map(row => row.outputPer1M), [8, 27]);
});

test('DeepSeek: custom env fallback adapter factory preserves credential policy', () => {
    const custom = createDeepSeekAdapter(['CUSTOM_DEEPSEEK_KEY']);
    assert.deepEqual(custom.credential.envFallback, ['CUSTOM_DEEPSEEK_KEY']);
    assert.equal(DEEPSEEK_ADAPTER.credential.envFallback[0], 'DEEPSEEK_API_KEY');
});

test('Moonshot CN/INTL: both regional balance adapters read the right host/currency', async () => {
    const cn = await readAdapter(MOONSHOT_CN_ADAPTER, { body: { data: { available_balance: 12.5 } } });
    assert.equal(cn.calls[0].url, 'https://api.moonshot.cn/v1/users/me/balance');
    assert.equal(cn.calls[0].init.headers.authorization, 'Bearer fixture-key');
    assert.equal(cn.result.quotas[0].remaining, 12.5);
    assert.equal(cn.result.quotas[0].unit, 'CNY');
    assert.equal(cn.projected.windows[0].kind, 'balance');

    const intl = await readAdapter(MOONSHOT_INTL_ADAPTER, { body: { data: { available_balance: '7.25' } } });
    assert.equal(intl.calls[0].url, 'https://api.moonshot.ai/v1/users/me/balance');
    assert.equal(intl.result.quotas[0].remaining, 7.25);
    assert.equal(intl.result.quotas[0].unit, 'USD');
});

test('SiliconFlow CN/INTL and ZenMux: balance parse and currency units', async () => {
    const sfCn = await readAdapter(SILICONFLOW_CN_ADAPTER, { body: { data: { totalBalance: '88.10' } } });
    assert.equal(sfCn.calls[0].url, 'https://api.siliconflow.cn/v1/user/info');
    assert.equal(sfCn.result.quotas[0].remaining, 88.1);
    assert.equal(sfCn.result.quotas[0].unit, 'CNY');
    const sfIntl = await readAdapter(SILICONFLOW_INTL_ADAPTER, { body: { data: { totalBalance: '3.50' } } });
    assert.equal(sfIntl.calls[0].url, 'https://api.siliconflow.com/v1/user/info');
    assert.equal(sfIntl.result.quotas[0].unit, 'USD');

    const zen = await readAdapter(ZENMUX_ADAPTER, { body: { data: { total_credits: 42.5 } } });
    assert.equal(zen.calls[0].url, 'https://zenmux.ai/api/v1/management/payg/balance');
    assert.equal(zen.result.quotas[0].remaining, 42.5);
    assert.equal(zen.result.quotas[0].unit, 'USD');
    assert.equal(zen.projected.windows[0].remaining, 42.5);
});

test('OpenRouter: remaining = total_credits - total_usage in USD', async () => {
    const or = await readAdapter(OPENROUTER_ADAPTER, { body: { data: { total_credits: 100.5, total_usage: 25.25 } } });
    assert.equal(or.calls[0].url, 'https://openrouter.ai/api/v1/credits');
    assert.equal(or.result.quotas[0].remaining, 75.25);
    assert.equal(or.result.quotas[0].unit, 'USD');
});

test('non-OK upstream: adapter throws providerErrorMessage with sanitized detail', async () => {
    await assert.rejects(
        readAdapter(MOONSHOT_CN_ADAPTER, { status: 401, body: { message: 'bad key sk-abcdef1234567890' } }),
        /HTTP 401: bad key/,
    );
});

test('GLM: auth is the raw key without Bearer, plus accept-language; limits map to windows', async () => {
    assert.deepEqual(GLM_UNIT_KEYS, { 3: '5h', 5: 'month', 6: 'week' });
    assert.equal(glmWindowLength(3), 5 * HOUR_MS);
    const body = {
        success: true,
        data: {
            level: 'max',
            limits: [
                { type: 'TOKENS_LIMIT', unit: 3, percentage: 12, nextResetTime: 1796440875000 },
                { type: 'CREDIT_LIMIT', unit: 6, currentValue: 30, usage: 60, percentage: 99 },
                { type: 'TIME_LIMIT', unit: 3, percentage: 50 },
                { type: 'TOKENS_LIMIT', unit: 99, percentage: 50 },
            ],
        },
    };
    const parsed = parseGlmPlan(body);
    assert.ok(parsed !== undefined);
    assert.equal(parsed.planName, 'max');
    assert.deepEqual(parsed.quotas.map(quota => quota.id), ['5h', 'week']);
    assert.equal(parsed.quotas[0].usedPercent, 12);
    assert.equal(parsed.quotas[1].used, 30);
    assert.equal(parsed.quotas[1].limit, 60);
    assert.equal(parsed.quotas[1].usedPercent, undefined);
    assert.equal(parsed.quotas[0].periodMs, 5 * HOUR_MS);

    const read = await readAdapter(GLM_CN_ADAPTER, { body, now: Date.UTC(2026, 11, 24, 6, 30) });
    assert.equal(read.calls[0].url, 'https://open.bigmodel.cn/api/monitor/usage/quota/limit');
    assert.equal(read.calls[0].init.headers.authorization, 'fixture-key');
    assert.equal(read.calls[0].init.headers.authorization.startsWith('Bearer '), false);
    assert.equal(read.calls[0].init.headers['accept-language'], 'en-US,en');
    assert.deepEqual(read.projected.windows.map(window => window.id), ['5h', 'week']);
    assert.equal(read.projected.windows[1].usedPercent, 50);
    assert.equal(read.projected.windows[0].kind, 'rate');
    assert.equal(read.result.badges[0].id, 'peak-valley');
    assert.equal(read.result.badges[0].text, '峰');
    assert.equal(read.result.rateMultipliers, undefined);
});

test('GLM INTL: api.z.ai host is used and valley badge on weekends', async () => {
    const read = await readAdapter(GLM_INTL_ADAPTER, {
        now: SAT_NOON,
        body: { success: true, data: { level: 'pro', limits: [{ type: 'TOKENS_LIMIT', unit: 6, percentage: 20 }] } },
    });
    assert.equal(read.calls[0].url, 'https://api.z.ai/api/monitor/usage/quota/limit');
    assert.equal(read.result.badges[0].text, '谷');
});

test('Kimi: the 300-minute row is 5h with its own duration; legacy usage fallback works', async () => {
    const body = {
        limits: [{
            detail: { name: 'Five hours', used: 7, remaining: 93, limit: 100, resetTime: 1796440875000 },
            window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
        }],
        usage: { used: 32, remaining: 68, limit: 100, resetTime: 1798500000000 },
        user: { membership: { level: 'pro' } },
    };
    const read = await readAdapter(KIMI_CODING_ADAPTER, { body });
    assert.equal(read.calls[0].url, 'https://api.kimi.com/coding/v1/usages');
    assert.equal(read.calls[0].init.headers.authorization, 'Bearer fixture-key');
    assert.deepEqual(read.projected.windows.map(window => window.id), ['5h', 'week']);
    assert.equal(read.projected.windows[0].windowLengthMs, 300 * 60_000);
    assert.equal(read.projected.windows[1].windowLengthMs, WEEK_MS);
    assert.equal(read.result.planName, 'pro');
    assert.equal(read.projected.planName, 'pro');
    assert.equal(read.projected.windows[0].used, 7);
    assert.ok(Math.abs(read.projected.windows[0].usedPercent - 7) < 1e-9);
});

test('Kimi: known timeUnit units map explicitly; unknown unit yields no length and no pace line', async () => {
    for (const [window, expectedMs] of [
        [{ duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, 5 * HOUR_MS],
        [{ duration: 5, timeUnit: 'TIME_UNIT_HOUR' }, 5 * HOUR_MS],
        [{ duration: 7, timeUnit: 'TIME_UNIT_DAY' }, WEEK_MS],
        [{ duration: 1, timeUnit: 'TIME_UNIT_WEEK' }, WEEK_MS],
    ]) {
        const read = await readAdapter(KIMI_CODING_ADAPTER, {
            body: { limits: [{ detail: { used: 1, limit: 10 }, window }] },
        });
        assert.equal(read.projected.windows[0].windowLengthMs, expectedMs, `unit ${window.timeUnit}`);
    }
    for (const window of [
        { duration: 10080 },
        { duration: 10080, timeUnit: 'TIME_UNIT_FORTNIGHT' },
        { duration: 10080, timeUnit: '' },
    ]) {
        const read = await readAdapter(KIMI_CODING_ADAPTER, {
            body: { limits: [{ detail: { used: 1, limit: 10, resetTime: 1798500000000 }, window }] },
        });
        const row = read.projected.windows[0];
        assert.equal(row.windowLengthMs, undefined);
        assert.equal(row.windowStartMs, undefined);
        assert.equal(hasPaceLine(row), false, 'a guessed unit must never produce a pace marker');
        assert.equal(row.id, 'w-10080');
    }
});

test('windowIdForMs: classifies by length with ±5% tolerance', () => {
    assert.equal(windowIdForMs(5 * HOUR_MS), '5h');
    assert.equal(windowIdForMs(24 * HOUR_MS), 'day');
    assert.equal(windowIdForMs(WEEK_MS), 'week');
    assert.equal(windowIdForMs(30 * 24 * HOUR_MS), 'month');
    assert.equal(windowIdForMs(Math.round(WEEK_MS * 1.04)), 'week');
    assert.equal(windowIdForMs(42 * 60_000), undefined);
    assert.equal(windowIdForMs(undefined), undefined);
    assert.equal(windowIdForMs(0), undefined);
    assert.equal(windowIdForMs(Number.NaN), undefined);
});

test('Kimi: usages is authoritative over limits[] and legacy usage stub', async () => {
    const live = await readAdapter(KIMI_CODING_ADAPTER, {
        body: {
            usage: { limit: '100', remaining: '100', resetTime: '2026-12-24T09:37:26.827844Z' },
            limits: [{
                window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' },
                detail: { limit: '100', used: '11', remaining: '89', resetTime: '2026-12-23T12:37:26.827844Z' },
            }],
            usages: {
                limit_5h: { used_ratio: 0.1135, reset_time: '2026-12-23T12:37:26Z' },
                limit_month_total: { used_ratio: 0.0078, reset_time: '2027-01-20T00:00:00Z' },
                limit_month_code: { used_ratio: 0.0077, reset_time: '2027-01-20T00:00:00Z' },
            },
        },
    });
    assert.deepEqual(live.projected.windows.map(window => window.id), ['5h', 'month']);
    assert.ok(Math.abs(live.projected.windows[0].usedPercent - 11.35) < 1e-9);
    assert.ok(Math.abs(live.projected.windows[1].usedPercent - 0.78) < 1e-9);
    assert.equal(live.projected.windows[1].windowLengthMs, 30 * 24 * HOUR_MS);
    assert.equal(live.projected.windows[1].startIsEstimate, true);

    const allThree = await readAdapter(KIMI_CODING_ADAPTER, {
        body: {
            usages: {
                limit_month_total: { used_ratio: 0.2, reset_time: '2027-01-20T00:00:00Z' },
                limit_5h: { used_ratio: 0.1, reset_time: '2026-12-23T12:37:26Z' },
                limit_7d: { used_ratio: 0.5, reset_time: '2026-12-25T09:37:26Z' },
                limit_month_code: { used_ratio: 0.15, reset_time: '2027-01-20T00:00:00Z' },
            },
        },
    });
    assert.deepEqual(allThree.projected.windows.map(window => window.id), ['5h', 'week', 'month']);
    assert.deepEqual(allThree.projected.windows.map(window => window.usedPercent), [10, 50, 20]);
});

test('Kimi: empty or unrecognized usages falls back to limits[] only; no invented week/month', async () => {
    const fromLimits = await readAdapter(KIMI_CODING_ADAPTER, {
        body: {
            usages: { limit_unknown: { used_ratio: 0.5 } },
            limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { used: 12, limit: 100, resetTime: '2026-12-23T12:37:26Z' } }],
            usage: { limit: '100', remaining: '100', resetTime: '2026-12-24T09:37:26Z' },
        },
    });
    assert.deepEqual(fromLimits.projected.windows.map(window => window.id), ['5h']);
    assert.equal(fromLimits.projected.windows[0].usedPercent, 12);

    await assert.rejects(
        readAdapter(KIMI_CODING_ADAPTER, {
            body: {
                usages: {},
                limits: [],
                usage: { limit: '100', remaining: '100', resetTime: '2026-12-24T09:37:26Z' },
            },
        }),
        /无法识别的套餐额度响应结构/,
    );
});

test('Kimi: ratios clamp to 0..100 and missing reset yields no invented reset', async () => {
    const read = await readAdapter(KIMI_CODING_ADAPTER, {
        body: {
            usages: {
                limit_5h: { used_ratio: 0, reset_time: '2026-12-23T12:37:26Z' },
                limit_7d: { reset_time: '2026-12-25T00:00:00Z' },
                limit_month_total: { used_ratio: '1.5', reset_time: '2027-01-20T00:00:00Z' },
            },
        },
    });
    assert.deepEqual(read.projected.windows.map(window => window.id), ['5h', 'month']);
    assert.equal(read.projected.windows[0].usedPercent, 0);
    assert.equal(read.projected.windows[1].usedPercent, 100);
    const negative = await readAdapter(KIMI_CODING_ADAPTER, { body: { usages: { limit_5h: { used_ratio: -0.2 } } } });
    assert.equal(negative.projected.windows[0].usedPercent, 0);
    assert.equal(negative.projected.windows[0].resetAtMs, undefined);
});

test('Kimi: legacy limits + usage fallback marks a monthly limit by duration', async () => {
    const read = await readAdapter(KIMI_CODING_ADAPTER, {
        body: {
            limits: [
                { window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { used: 5, limit: 100 } },
                { window: { duration: 43200, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { used: 40, limit: 500, resetTime: '2027-01-01T00:00:00Z' } },
            ],
        },
    });
    const month = read.projected.windows.find(window => window.id === 'month');
    assert.ok(month !== undefined);
    assert.equal(month.windowLengthMs, 43200 * 60_000);
    assert.equal(month.usedPercent, 8);
});

test('MiniMax: remaining percent is inverted; weekly appears only when status is 1', async () => {
    const noWeekly = await readAdapter(MINIMAX_CN_ADAPTER, {
        body: { model_remains: [{ model_name: 'general', current_interval_remaining_percent: 73, end_time: 1796440875000, current_weekly_status: 0 }] },
    });
    assert.equal(noWeekly.calls[0].url, 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains');
    assert.equal(noWeekly.projected.windows.length, 1);
    assert.equal(noWeekly.projected.windows[0].id, '5h');
    assert.equal(noWeekly.projected.windows[0].usedPercent, 27);
    assert.equal(noWeekly.projected.windows[0].windowLengthMs, 5 * HOUR_MS);

    const withWeekly = await readAdapter(MINIMAX_INTL_ADAPTER, {
        body: {
            model_remains: [{
                model_name: 'general',
                current_interval_remaining_percent: 50,
                current_weekly_status: 1,
                current_weekly_remaining_percent: 90,
                weekly_end_time: 1796440875000,
            }],
        },
    });
    assert.equal(withWeekly.calls[0].url, 'https://api.minimax.io/v1/api/openplatform/coding_plan/remains');
    assert.deepEqual(withWeekly.projected.windows.map(window => window.id), ['5h', 'week']);
    assert.equal(withWeekly.projected.windows[1].usedPercent, 10);
});

test('OpenCode Go: percent == 0 drops placeholder resetsAt; window lengths are authoritative', async () => {
    const read = await readAdapter(OPENCODE_GO_ADAPTER, {
        body: {
            usage: {
                rolling: { percent: 0, resetsAt: '2026-11-30T09:37:26.827Z' },
                weekly: { percent: 42, resetsAt: '2026-12-03T09:37:26.827Z' },
            },
        },
    });
    assert.equal(read.calls[0].url, 'https://opencode.ai/zen/go/v1/usage');
    const [rolling, weekly] = read.projected.windows;
    assert.equal(rolling.id, '5h');
    assert.equal(rolling.usedPercent, 0);
    assert.equal(rolling.resetAtMs, undefined);
    assert.equal(rolling.windowStartMs, undefined);
    assert.equal(rolling.windowLengthMs, 5 * HOUR_MS);
    assert.equal(weekly.usedPercent, 42);
    assert.equal(weekly.resetAtMs, Date.parse('2026-12-03T09:37:26.827Z'));
});

test('Codex pure parsing: numeric ±5% window classification and both accountId names', () => {
    assert.equal(codexWindowKey(18000), '5h');
    assert.equal(codexWindowKey(604800), 'week');
    assert.equal(codexWindowKey(2592000), 'month');
    const tolerant = Math.round(604800 * 1.045);
    assert.equal(codexWindowKey(tolerant), 'week');
    const below = Math.round(604800 * 0.955);
    assert.equal(codexWindowKey(below), 'week');
    assert.notEqual(codexWindowKey(Math.round(604800 * 1.2)), 'week');
    assert.equal(codexWindowKey(undefined), 'window');
    assert.equal(codexWindowKey(0), 'window');

    const windows = parseCodexRateLimits([
        { id: 'codex', name: 'Codex', windows: [{ usedPercent: 8, windowSeconds: 604800, resetsAt: 1796440875 }] },
    ]);
    assert.equal(windows.length, 1);
    assert.equal(windows[0].id, 'week');
    assert.equal(windows[0].windowLengthMs, 604800000);
    assert.equal(windows[0].windowStartMs, 1796440875000 - 604800000);
    assert.equal(windows[0].startIsEstimate, true);
    assert.equal(windows[0].usedPercent, 8);

    assert.equal(codexAccountId({ accountId: 'acc-a' }), 'acc-a');
    assert.equal(codexAccountId({ chatgpt_account_id: 'acc-b' }), 'acc-b');
    assert.equal(codexAccountId({ accountId: '', chatgpt_account_id: 'acc-b' }), 'acc-b');
    assert.equal(codexAccountId({ access: 'token' }), undefined);
    assert.equal(codexAccountId(undefined), undefined);
});

test('percent helper: prefers used, falls back to limit - remaining, rejects non-positive limit', () => {
    assert.ok(Math.abs(quotaUsedPercent(7, 93, 100) - 7) < 1e-9);
    assert.ok(Math.abs(quotaUsedPercent(undefined, 93, 100) - 7) < 1e-9);
    assert.equal(quotaUsedPercent(undefined, undefined, 100), undefined);
    assert.equal(quotaUsedPercent(5, 5, 0), undefined);
    assert.equal(quotaUsedPercent(150, undefined, 100), 100);
});

test('epoch normalization: seconds vs milliseconds vs ISO strings', () => {
    assert.equal(toIsoMs(1796440875), 1796440875000);
    assert.equal(toIsoMs(1796440875000), 1796440875000);
    assert.equal(toIsoMs('1796440875'), 1796440875000);
    assert.equal(toIsoMs('2026-11-30T09:37:26.827Z'), Date.parse('2026-11-30T09:37:26.827Z'));
    assert.equal(toIsoMs('not a date'), undefined);
});

test('redaction: provider messages are bounded, literal-first, and credential-shaped text is redacted', () => {
    assert.equal(providerErrorMessage(401, { message: 'bad key' }), 'HTTP 401: bad key');
    assert.equal(providerErrorMessage(500, undefined), 'HTTP 500');
    assert.ok(providerErrorMessage(500, { message: 'x'.repeat(500) }).length <= 130);
    const sanitized = sanitizeError('failed with Bearer abcdefghijklmnop and sk-1234567890abcdef');
    assert.equal(sanitized.includes('abcdefghijklmnop'), false);
    assert.equal(sanitized.includes('1234567890abcdef'), false);
    assert.ok(sanitized.includes('[redacted]'));
    const invented = 'zqx-custom-shape-KEY-0123456789';
    assert.equal(redactLiteral(`credential ${invented}`, invented), 'credential [redacted]');
    const redacted = redactError(new Error(`provider said: ${invented}`), invented);
    assert.equal(redacted.includes(invented), false);
    assert.ok(redacted.includes('[redacted]'));
    const longSecret = `sk-${'A'.repeat(200)}`;
    const summary = providerErrorMessage(401, { message: `invalid key ${longSecret} end` }, longSecret);
    assert.equal(summary.includes('AAAA'), false);
    assert.ok(summary.length <= 130);
    assert.equal(sanitizeError('HTTP 429: rate limit exceeded, retry in 30 seconds'), 'HTTP 429: rate limit exceeded, retry in 30 seconds');
    assert.equal(sanitizeError('HTTP 500: upstream key rotation in progress'), 'HTTP 500: upstream key rotation in progress');
});

test('G2: sanitizeError redacts GLM raw / platform hk_ / JWT / Bearer / key= shapes', () => {
    const cases = [
        ['GLM raw', 'invalid key a1b2c3d4e5f60718293a4b5c6d7e8f90.ab12cd34ef56 rejected', 'a1b2c3d4e5f60718293a4b5c6d7e8f90.ab12cd34ef56'],
        ['platform hk_ key in key=', 'key=hk_live_0123456789abcdef bad request', 'hk_live_0123456789abcdef'],
        ['platform hk_ key bare', 'platform key hk_test_0123456789abcdef rejected', 'hk_test_0123456789abcdef'],
        ['JWT bare', 'invalid token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abc123def456 for request', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abc123def456'],
        ['quoted bearer', 'error: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abc123def456" trailing', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abc123def456'],
        ['bare key=', 'request had key=abcd1234efgh5678 in it', 'abcd1234efgh5678'],
    ];
    for (const [label, input, secret] of cases) {
        const output = sanitizeError(input);
        assert.equal(output.includes(secret), false, `${label}: the value survived: ${output}`);
        assert.ok(output.includes('[redacted]'), `${label}: nothing was redacted`);
    }
});
