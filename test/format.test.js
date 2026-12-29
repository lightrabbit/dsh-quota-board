/**
 * 有界的工具输出（DESIGN §4）：agent 工具的影响半径就是它的大小，所以
 * 每个列表都有上限、每次截断都有说明，且任何凭据值都不会出现。
 *
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    buildToolValue,
    formatCountdown,
    formatRelativeCountdown,
    isUnconfiguredProvider,
    MAX_TOOL_PRICING_FOCUSED as FOCUSED_CAP_IMPORT,
    MAX_TOOL_TEXT_CHARS,
    MAX_TOOL_PRICING,
    MAX_TOOL_PROVIDERS,
    MAX_TOOL_WINDOWS,
    renderToolText,
    UNCONFIGURED_STATUSES,
} from '../dist/core/format.js';
import { rowAxisView } from '../dist/core/pace.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30, 12);

function provider(index, overrides = {}) {
    const now = Date.UTC(2026, 10, 30);
    return {
        providerId: `provider-${String(index)}`,
        displayName: `Provider ${String(index)}`,
        status: 'ok',
        credentialKind: 'env',
        fetchedAtMs: now,
        windows: [{
            id: 'week',
            label: 'week',
            kind: 'rate',
            usedPercent: 42,
            windowLengthMs: 7 * DAY,
            resetAtMs: now + 3 * DAY,
            windowStartMs: now - 4 * DAY,
            startIsEstimate: true,
        }],
        ...overrides,
    };
}

function snapshot(providers) {
    return { version: 1, generatedAtMs: Date.UTC(2026, 10, 30), providers };
}

test('bounded: providers are capped and the truncation is stated', () => {
    const providers = Array.from({ length: MAX_TOOL_PROVIDERS + 7 }, (_unused, index) => provider(index));
    const value = buildToolValue(snapshot(providers));
    assert.equal(value.providers.length, MAX_TOOL_PROVIDERS);
    assert.equal(value.totalProviders, MAX_TOOL_PROVIDERS + 7);
    assert.deepEqual(value.providersTruncated, { shown: MAX_TOOL_PROVIDERS, total: MAX_TOOL_PROVIDERS + 7 });
});

test('bounded: windows and pricing rows are capped per provider, with both notes', () => {
    const manyWindows = Array.from({ length: MAX_TOOL_WINDOWS + 3 }, (_unused, index) => ({
        id: `w-${String(index)}`,
        label: `w-${String(index)}`,
        kind: 'rate',
        usedPercent: 1,
    }));
    const manyPricing = Array.from({ length: MAX_TOOL_PRICING + 5 }, (_unused, index) => ({
        model: `model-${String(index)}`,
        inputPer1M: 1,
        outputPer1M: 2,
        unit: 'USD',
    }));
    // 自 v0.2.3 起价格需显式开启，所以本用例显式请求价格。
    const value = buildToolValue(snapshot([provider(0, { windows: manyWindows, pricing: manyPricing })]), { includePricing: true });
    const row = value.providers[0];
    assert.equal(row.windows.length, MAX_TOOL_WINDOWS);
    assert.deepEqual(row.windowsTruncated, { shown: MAX_TOOL_WINDOWS, total: manyWindows.length });
    assert.equal(row.pricing.length, MAX_TOOL_PRICING);
    assert.deepEqual(row.pricingTruncated, { shown: MAX_TOOL_PRICING, total: manyPricing.length });
    assert.ok(value.notes.some(note => note.includes(String(MAX_TOOL_PRICING))));
});

test('bounded: the rendered text stays proportional to the caps', () => {
    const providers = Array.from({ length: 200 }, (_unused, index) => provider(index, {
        windows: Array.from({ length: 40 }, (_w, wi) => ({ id: `w${String(wi)}`, label: `w${String(wi)}`, kind: 'rate', usedPercent: 10 })),
    }));
    const text = renderToolText(buildToolValue(snapshot(providers)));
    const lines = text.split('\n');
    // 40 个供应商 ×（1 行表头 + 12 个窗口）+ 少量首尾固定行。
    assert.ok(lines.length < 40 * 14 + 20, `unexpected line count ${String(lines.length)}`);
    assert.ok(text.includes(`仅显示 ${String(MAX_TOOL_PROVIDERS)} / 200 个供应商`));
});

test('filter: a provider argument narrows the result and an unknown id says so', () => {
    const value = buildToolValue(snapshot([provider(0), provider(1)]), { provider: 'provider-1' });
    assert.equal(value.providers.length, 1);
    assert.equal(value.providers[0].providerId, 'provider-1');
    const missing = buildToolValue(snapshot([provider(0)]), { provider: 'nope' });
    assert.equal(missing.providers.length, 0);
    assert.ok(missing.notes.some(note => note.includes('nope')));
});

test('pace: the projected window carries the marker and the over-pace flag', () => {
    const now = Date.UTC(2026, 10, 30);
    const value = buildToolValue(snapshot([provider(0, {
        windows: [{ id: 'week', label: 'week', kind: 'rate', usedPercent: 60, windowStartMs: now - 5 * DAY, resetAtMs: now + 5 * DAY }],
    })]), { nowMs: now });
    const window = value.providers[0].windows[0];
    assert.equal(window.pace, 0.5);
    assert.equal(window.overPace, true, '60% used against a 50% marker is over pace');
});

test('pace: a balance window never carries a marker', () => {
    const now = Date.UTC(2026, 10, 30);
    const value = buildToolValue(snapshot([provider(0, {
        windows: [{ id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY' }],
    })]), { nowMs: now });
    assert.equal(value.providers[0].windows[0].pace, undefined);
    assert.equal(value.providers[0].windows[0].overPace, undefined);
});

test('credential hygiene: only the credential KIND survives, never a value', () => {
    const value = buildToolValue(snapshot([
        provider(0, { credentialKind: 'api-key' }),
        provider(1, { credentialKind: 'none', status: 'no-credential', windows: [] }),
    ]));
    const serialized = JSON.stringify(value);
    assert.equal(serialized.includes('api-key'), true, 'the KIND is reported');
    // 任何字段都不许连名字都像密钥，且测试夹具的密钥值
    // 根本不存在于输出结构里。
    const secretShaped = Object.keys(value.providers[0]).filter(key => /(?:^|_)(?:api_?key|token|secret|cookie)$/i.test(key));
    assert.deepEqual(secretShaped, []);
    assert.equal(serialized.includes('fixture-key'), false);
});

test('rendered text: no credential-shaped string leaks through an error line', () => {
    const value = buildToolValue(snapshot([provider(0, {
        status: 'error',
        error: 'HTTP 401: bad key sk-1234567890abcdef',
        windows: [],
    })]));
    const text = renderToolText(value);
    assert.equal(text.includes('1234567890abcdef'), false);
});

test('non-finite numbers are dropped at the projection boundary (no NaN/Infinity reaches the model)', () => {
    const now = Date.UTC(2026, 10, 30);
    const value = buildToolValue({
        version: 1,
        generatedAtMs: now,
        providers: [{
            providerId: 'p',
            displayName: 'P',
            status: 'ok',
            fetchedAtMs: now,
            windows: [{
                id: 'w',
                label: 'w',
                kind: 'rate',
                usedPercent: Number.NaN,
                remaining: Number.POSITIVE_INFINITY,
                limit: Number.NEGATIVE_INFINITY,
                windowStartMs: Number.NaN,
                resetAtMs: Date.UTC(2026, 11, 1),
            }],
        }],
    }, { nowMs: now });
    const window = value.providers[0].windows[0];
    assert.equal(window.usedPercent, undefined, 'a NaN percent is dropped, not propagated');
    assert.equal(window.remaining, undefined, 'an infinite remainder is dropped');
    assert.equal(window.limit, undefined, 'a non-finite limit is dropped');
    assert.equal(window.windowStartMs, undefined);
    assert.equal(window.pace, undefined, 'no pace marker can be derived from a non-finite span');
    const text = renderToolText(value);
    assert.equal(text.includes('NaN'), false);
    assert.equal(text.includes('Infinity'), false);
});

test('a non-finite reset instant renders as a dash instead of throwing', () => {
    const value = buildToolValue({
        version: 1,
        generatedAtMs: Date.UTC(2026, 10, 30),
        providers: [{
            providerId: 'p',
            displayName: 'P',
            status: 'ok',
            fetchedAtMs: Date.UTC(2026, 10, 30),
            windows: [{ id: 'w', label: 'w', kind: 'rate', usedPercent: 10, resetAtMs: Number.NaN }],
        }],
    });
    assert.doesNotThrow(() => renderToolText(value));
    assert.equal(renderToolText(value).includes('Invalid Date'), false);
});

test('K7 contract: the multiplier field is forward-compatible — empty renders nothing, a value renders', () => {
    const now = Date.UTC(2026, 10, 30);
    // 本版本没有生产者：空/缺失的列表必须不可见。
    const empty = buildToolValue(snapshot([provider(0, { rateMultipliers: [] })]), { nowMs: now, includePricing: true });
    assert.equal(empty.providers[0].rateMultipliers, undefined, 'an empty list is dropped from the projection');
    const text = renderToolText(empty);
    assert.equal(/x\d+\.\d{2}/.test(text), false, 'no multiplier line is rendered');

    // 契约本身保留：未来填充该列表的衔接点依然可用。
    const filled = buildToolValue(snapshot([provider(0, { rateMultipliers: [{ model: 'pro', rate: 0.1 }] })]), { nowMs: now, includePricing: true });
    assert.deepEqual(filled.providers[0].rateMultipliers, [{ model: 'pro', rate: 0.1 }]);
    assert.match(renderToolText(filled), /pro: x0\.10/);
});

// ── v0.2.1：未配置的供应商默认隐藏 ────────────────────

/** 一个带显式状态、没有窗口的供应商。 */
function withStatus(providerId, status) {
    return {
        providerId,
        displayName: providerId.toUpperCase(),
        status,
        ...(status === 'no-credential' ? { credentialKind: 'none' } : {}),
        windows: [],
        fetchedAtMs: NOW,
    };
}

/** 混合看板：可读行加上两种占位行。 */
function mixedBoard() {
    return snapshot([
        provider(0, { providerId: 'kimi-coding', displayName: 'Kimi' }),
        provider(1, { providerId: 'acme', displayName: 'Acme' }),
        withStatus('anthropic', 'no-api'),
        withStatus('openai', 'no-api'),
        withStatus('moonshotai', 'no-credential'),
    ]);
}

test('v0.2.1: by default BOTH placeholder kinds are hidden, readable rows are kept', () => {
    assert.deepEqual(UNCONFIGURED_STATUSES, ['no-credential', 'no-api']);
    const value = buildToolValue(mixedBoard());
    assert.deepEqual(value.providers.map(row => row.providerId), ['kimi-coding', 'acme']);
    assert.equal(value.totalProviders, 2, 'the count is the post-filter figure');
    assert.equal(isUnconfiguredProvider(withStatus('x', 'no-api')), true);
    assert.equal(isUnconfiguredProvider(withStatus('x', 'no-credential')), true);
    assert.equal(isUnconfiguredProvider(withStatus('x', 'error')), false, 'a failing probe is still a reading');
    assert.equal(isUnconfiguredProvider(withStatus('x', 'ok')), false);
});

test('v0.2.1: the default view states how many placeholders it hid', () => {
    const value = buildToolValue(mixedBoard());
    const note = value.notes.find(entry => entry.includes('已隐藏'));
    assert.ok(note !== undefined, `missing the hidden-count note: ${value.notes.join(' | ')}`);
    assert.match(note, /^3 个无凭据或无额度接口的供应商已隐藏/);
    assert.match(note, /include_unconfigured:true/, 'the note names the escape hatch');
    // 渲染文本也会传达这一点，所以只读文本的模型依然知道。
    assert.match(renderToolText(value), /3 个无凭据或无额度接口的供应商已隐藏/);
});

test('v0.2.1: includeUnconfigured:true returns every row and no hidden note', () => {
    const value = buildToolValue(mixedBoard(), { includeUnconfigured: true });
    assert.deepEqual(value.providers.map(row => row.providerId).sort(), ['acme', 'anthropic', 'kimi-coding', 'moonshotai', 'openai']);
    assert.equal(value.totalProviders, 5);
    assert.equal(value.notes.some(note => note.includes('已隐藏')), false, 'nothing is hidden ⇒ no note');
});

test('v0.2.1: an explicit provider name pierces the default filter', () => {
    // 按名字询问占位行时必须作答，而不是隐藏它。
    const named = buildToolValue(mixedBoard(), { provider: 'anthropic' });
    assert.deepEqual(named.providers.map(row => row.providerId), ['anthropic']);
    assert.equal(named.providers[0].status, 'no-api');
    assert.equal(named.totalProviders, 1);
    assert.equal(named.notes.some(note => note.includes('已隐藏')), false, 'a named query hides nothing');

    // 用显示名也可以（工具两种都接受）。
    const byDisplay = buildToolValue(mixedBoard(), { provider: 'anthropic' });
    assert.equal(byDisplay.providers.length, 1);
    const byCaseInsensitive = buildToolValue(mixedBoard(), { provider: 'ANTHROPIC' });
    assert.equal(byCaseInsensitive.providers.length, 1);

    // includeUnconfigured 无论哪种情况都不会改变具名查询。
    const namedWithFlag = buildToolValue(mixedBoard(), { provider: 'anthropic', includeUnconfigured: true });
    assert.deepEqual(namedWithFlag.providers.map(row => row.providerId), ['anthropic']);
});

test('v0.2.1: a fully readable board hides nothing and says nothing', () => {
    const allReadable = snapshot([provider(0), provider(1)]);
    const value = buildToolValue(allReadable);
    assert.equal(value.providers.length, 2);
    assert.equal(value.notes.some(note => note.includes('已隐藏')), false);
});

test('v0.2.1: a board with ONLY placeholders returns an empty default view with the count', () => {
    const onlyPlaceholders = snapshot([withStatus('a', 'no-api'), withStatus('b', 'no-credential')]);
    const value = buildToolValue(onlyPlaceholders);
    assert.deepEqual(value.providers, []);
    assert.equal(value.totalProviders, 0);
    assert.match(value.notes.join(' '), /2 个无凭据或无额度接口的供应商已隐藏/);
    // 渲染文本依然可读（而不只是一个空列表）。
    const text = renderToolText(value);
    assert.match(text, /暂无可用额度读数/);
    assert.match(text, /2 个无凭据或无额度接口的供应商已隐藏/);
    // 而开启 `include_unconfigured` 就能把这两行都显示出来。
    assert.equal(buildToolValue(onlyPlaceholders, { includeUnconfigured: true }).providers.length, 2);
});

test('v0.2.1: an unknown explicit name still reports no match (not a hidden count)', () => {
    const value = buildToolValue(mixedBoard(), { provider: 'does-not-exist' });
    assert.deepEqual(value.providers, []);
    assert.ok(value.notes.some(note => note.includes('没有匹配')));
    assert.equal(value.notes.some(note => note.includes('已隐藏')), false);
});

// ── v0.2.3：价格采用渐进披露，不属于概览内容 ─────
const MAX_TOOL_PRICING_FOCUSED = FOCUSED_CAP_IMPORT;

/** 一个有读数的供应商，带一份较大的价格表（45 个模型）。 */
function pricedProvider(providerId, overrides = {}) {
    return provider(0, {
        providerId,
        displayName: providerId.toUpperCase(),
        pricing: Array.from({ length: 45 }, (_unused, index) => ({
            model: `${providerId}-m${String(index)}`,
            inputPer1M: 1,
            outputPer1M: 2,
            unit: 'USD',
        })),
        ...overrides,
    });
}

test('v0.2.3: the DEFAULT view carries no prices at all (fields and text both)', () => {
    const value = buildToolValue(snapshot([pricedProvider('acme')]));
    const row = value.providers[0];
    assert.equal(row.pricing, undefined, 'no price rows by default');
    assert.equal(row.pricingTruncated, undefined);
    assert.equal(JSON.stringify(value).includes('inputPer1M'), false);
    const text = renderToolText(value);
    assert.equal(text.includes('每百万 token'), false, 'no price section in the text');
    assert.equal(text.includes('acme-m0'), false, 'no model names from the price table');
});

test('v0.2.3: the default view says pricing EXISTS and how to see it, once', () => {
    const value = buildToolValue(snapshot([pricedProvider('acme'), pricedProvider('kimi-coding'), provider(1)]));
    const hints = value.notes.filter(note => note.includes('include_pricing:true'));
    assert.equal(hints.length, 1, 'one note, not one per priced provider');
    assert.match(hints[0], /有模型价格与倍率数据可展开，传 include_pricing:true 查看/);
    // 该提示也会进入面向模型的文本。
    assert.match(renderToolText(value), /有模型价格与倍率数据可展开，传 include_pricing:true/);
});

test('v0.2.3: a board with no price data gets no pricing hint', () => {
    const value = buildToolValue(snapshot([provider(0)]));
    assert.equal(value.notes.some(note => note.includes('include_pricing')), false);
});

test('v0.2.3: includePricing expands prices, capped at 20 per provider', () => {
    const value = buildToolValue(snapshot([pricedProvider('acme')]), { includePricing: true });
    const row = value.providers[0];
    assert.equal(row.pricing.length, MAX_TOOL_PRICING);
    assert.deepEqual(row.pricingTruncated, { shown: MAX_TOOL_PRICING, total: 45 });
    assert.match(renderToolText(value), /仅显示前 20 \/ 45 个模型/);
    assert.match(value.notes.join(' '), /价格明细每个供应商最多显示 20 行/);
});

test('v0.2.3: provider + includePricing is a FOCUSED price view (40 rows)', () => {
    assert.equal(MAX_TOOL_PRICING_FOCUSED, 40);
    const value = buildToolValue(snapshot([pricedProvider('acme'), pricedProvider('kimi-coding')]), {
        provider: 'acme',
        includePricing: true,
    });
    assert.equal(value.providers.length, 1, 'the named provider only');
    const row = value.providers[0];
    assert.equal(row.pricing.length, MAX_TOOL_PRICING_FOCUSED, 'the focused budget is deeper than the overview');
    assert.deepEqual(row.pricingTruncated, { shown: MAX_TOOL_PRICING_FOCUSED, total: 45 });
    assert.match(renderToolText(value), /仅显示前 40 \/ 45 个模型/);
    assert.match(value.notes.join(' '), /价格明细每个供应商最多显示 40 行/);
});

test('v0.2.3: a named provider WITHOUT includePricing still has no prices', () => {
    const value = buildToolValue(snapshot([pricedProvider('acme')]), { provider: 'acme' });
    assert.equal(value.providers[0].pricing, undefined);
    // ……但提示仍会告诉模型如何获取它们。
    assert.match(value.notes.join(' '), /include_pricing:true/);
});

test('v0.2.3: multipliers follow the SAME switch as prices', () => {
    const withRates = snapshot([provider(0, { providerId: 'qwenwork', rateMultipliers: [{ model: 'pro', rate: 0.1 }] })]);
    // 倍率是一项价格事实：随价格一并隐藏，而且它的存在也绝不能
    // 从默认视图的 JSON 里偷偷溜过去。
    assert.equal(buildToolValue(withRates).providers[0].rateMultipliers, undefined, 'hidden by default');
    assert.equal(JSON.stringify(buildToolValue(withRates)).includes('"rateMultipliers"'), false);
    const expanded = buildToolValue(withRates, { includePricing: true });
    assert.deepEqual(expanded.providers[0].rateMultipliers, [{ model: 'pro', rate: 0.1 }]);
    assert.match(renderToolText(expanded), /pro: x0\.10/);
});

test('v0.2.3: include_pricing × include_unconfigured are orthogonal (all four combinations)', () => {
    const board = snapshot([
        pricedProvider('acme'),
        withStatus('anthropic', 'no-api'),
    ]);
    const combos = [
        [{}, 1, undefined, 1],
        [{ includePricing: true }, 1, MAX_TOOL_PRICING, 1],
        [{ includeUnconfigured: true }, 2, undefined, 0],
        [{ includePricing: true, includeUnconfigured: true }, 2, MAX_TOOL_PRICING, 0],
    ];
    for (const [options, expectedRows, expectedPricing, expectedHidden] of combos) {
        const value = buildToolValue(board, options);
        assert.equal(value.providers.length, expectedRows, `rows for ${JSON.stringify(options)}`);
        assert.equal(value.providers[0].pricing?.length, expectedPricing, `pricing for ${JSON.stringify(options)}`);
        const hiddenNote = value.notes.some(note => note.includes('已隐藏'));
        assert.equal(hiddenNote, expectedHidden === 1, `hidden note for ${JSON.stringify(options)}`);
    }
});

test('v0.2.3: the focused price view truncation is stated in the text, not silently cut', () => {
    const value = buildToolValue(snapshot([pricedProvider('acme')]), { provider: 'acme', includePricing: true });
    const text = renderToolText(value);
    assert.ok(text.length <= MAX_TOOL_TEXT_CHARS);
    // 要么列表放得下、附带自己的截断说明，要么由文本预算声明自己的截断——
    // 无论哪种情况都会告知读者。
    assert.ok(
        /仅显示前 40 \/ 45 个模型/.test(text) || /文本已截断/.test(text),
        'a truncated price list must be stated',
    );
});

// ── 配速预算比例 + 重置倒计时（v0.2.4 工具侧）─────────────
test('formatCountdown: coarse, human units at every boundary', () => {
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const DAY = 24 * HOUR;
    assert.equal(formatCountdown(0), '0 分钟');
    assert.equal(formatCountdown(59_000), '0 分钟', 'under a minute floors to 0m');
    assert.equal(formatCountdown(MIN), '1 分钟');
    assert.equal(formatCountdown(59 * MIN), '59 分钟');
    assert.equal(formatCountdown(HOUR), '1 小时', 'exactly an hour drops the minutes');
    assert.equal(formatCountdown(HOUR + 5 * MIN), '1 小时 5 分钟');
    assert.equal(formatCountdown(23 * HOUR + 59 * MIN), '23 小时 59 分钟');
    assert.equal(formatCountdown(DAY), '1 天', 'exactly a day drops the hours');
    assert.equal(formatCountdown(DAY + 3 * HOUR), '1 天 3 小时');
    assert.equal(formatCountdown(30 * DAY + 11 * HOUR), '30 天 11 小时');
    assert.equal(formatCountdown(-5_000), '0 分钟', 'never negative');
});

test('formatRelativeCountdown: zh phrases match formatCountdown boundaries exactly', () => {
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const DAY = 24 * HOUR;
    const cases = [
        [0, '0 分钟'],
        [59_000, '0 分钟', 'under a minute floors to 0, like formatCountdown 0m'],
        [MIN, '1 分钟'],
        [59 * MIN, '59 分钟'],
        [HOUR, '1 小时', 'zero minutes dropped'],
        [HOUR + 5 * MIN, '1 小时 5 分钟'],
        [23 * HOUR + 59 * MIN, '23 小时 59 分钟'],
        [DAY, '1 天', 'exact day drops hours'],
        [DAY + 5 * MIN, '1 天', 'sub-day remainder past a day drops minutes like formatCountdown Nd'],
        [DAY + 3 * HOUR, '1 天 3 小时'],
        [3 * DAY + 4 * HOUR, '3 天 4 小时'],
        [-5_000, '0 分钟', 'never negative'],
        [Number.NaN, '0 分钟'],
        [Number.POSITIVE_INFINITY, '0 分钟'],
    ];
    for (const [ms, expected, note] of cases) {
        assert.equal(formatRelativeCountdown(ms, 'zh'), expected, note ?? `zh ms=${String(ms)}`);
        // 对照工具的紧凑倒计时，交叉核对边界结构。
        const compact = formatCountdown(ms);
        if (!compact.includes('小时') && !compact.includes('天')) {
            assert.match(expected, /分钟$/, `compact ${compact} implies minutes-only: ${expected}`);
        }
        else if (!compact.includes('天')) {
            assert.ok(!expected.includes('天'), `compact ${compact} implies no days: ${expected}`);
            assert.equal(expected.includes('分钟'), compact.includes('分钟'), `minute omission must match ${compact}`);
        }
        else {
            assert.ok(expected.includes('天'), `compact ${compact} implies days: ${expected}`);
            assert.equal(expected.includes('小时'), compact.includes('小时'), `hour omission must match ${compact}`);
            assert.equal(expected.includes('分钟'), false, 'days never print minutes');
        }
    }
    assert.equal(formatRelativeCountdown(3 * DAY + 4 * HOUR, 'zh-CN'), '3 天 4 小时', 'regional zh tag also uses zh');
});

test('formatRelativeCountdown: en is natural English with singular/plural and same boundaries', () => {
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const DAY = 24 * HOUR;
    assert.equal(formatRelativeCountdown(0, 'en'), '0 minutes');
    assert.equal(formatRelativeCountdown(MIN, 'en'), '1 minute');
    assert.equal(formatRelativeCountdown(45 * MIN, 'en'), '45 minutes');
    assert.equal(formatRelativeCountdown(HOUR, 'en'), '1 hour');
    assert.equal(formatRelativeCountdown(HOUR + MIN, 'en'), '1 hour 1 minute');
    assert.equal(formatRelativeCountdown(HOUR + 5 * MIN, 'en'), '1 hour 5 minutes');
    assert.equal(formatRelativeCountdown(DAY, 'en'), '1 day');
    assert.equal(formatRelativeCountdown(2 * DAY, 'en'), '2 days');
    assert.equal(formatRelativeCountdown(DAY + 3 * HOUR, 'en'), '1 day 3 hours');
    assert.equal(formatRelativeCountdown(3 * DAY + 4 * HOUR, 'en'), '3 days 4 hours');
    assert.equal(formatRelativeCountdown(3 * DAY + 4 * HOUR, 'en-US'), '3 days 4 hours');
    assert.equal(formatRelativeCountdown(-1000, 'en'), '0 minutes');
    assert.equal(formatRelativeCountdown(Number.NaN, 'en'), '0 minutes');
});

test('tool window: pace budget ratios mirror the panel formula exactly', () => {
    // 已过时间 42.857%、已用 25% ⇒ 配速预算已花 58.33%、剩余 41.67%。
    const window = { id: 'week', label: 'week', kind: 'rate', usedPercent: 25, windowLengthMs: 7 * 86400000, resetAtMs: NOW + 4 * 86400000, windowStartMs: NOW - 3 * 86400000 };
    const projected = buildToolValue(snapshot([provider(0, { windows: [window] })]), { nowMs: NOW }).providers[0].windows[0];
    assert.ok(Math.abs(projected.paceUsedPercent - 58.33) < 0.05, `spent=${String(projected.paceUsedPercent)}`);
    assert.ok(Math.abs(projected.paceRemainingPercent - 41.67) < 0.05, `left=${String(projected.paceRemainingPercent)}`);
    assert.ok(Math.abs(projected.paceUsedPercent + projected.paceRemainingPercent - 100) < 0.02, 'exact mirrors');
});

test('tool window: the ratios come from the SAME function as the panel row', () => {
    // 守护「第二套公式漂移」这种失败模式：对一组窗口而言，
    // 工具的数值必须与 `rowAxisView` 舍入后逐位相等。
    for (const used of [0, 7.5, 25, 50, 80, 100]) {
        const window = { id: 'week', label: 'week', kind: 'rate', usedPercent: used, windowLengthMs: 7 * 86400000, resetAtMs: NOW + 4 * 86400000, windowStartMs: NOW - 3 * 86400000 };
        const projected = buildToolValue(snapshot([provider(0, { windows: [window] })]), { nowMs: NOW }).providers[0].windows[0];
        const panelSpent = rowAxisView(window, NOW, { axis: 'used', scale: 'pace' }).fillPercent;
        assert.equal(projected.paceUsedPercent, Math.round(panelSpent * 100) / 100, `used ${String(used)}`);
    }
});

test('tool window: no pace line ⇒ no pace ratios (never a fabricated budget)', () => {
    const noReset = { id: 'week', label: 'week', kind: 'rate', usedPercent: 40 };
    const projected = buildToolValue(snapshot([provider(0, { windows: [noReset] })]), { nowMs: NOW }).providers[0].windows[0];
    assert.equal(projected.paceUsedPercent, undefined);
    assert.equal(projected.paceRemainingPercent, undefined);
    assert.equal(projected.resetInMs, undefined, 'no reset time ⇒ no countdown');
});

test('tool window: resetInMs counts down and clamps at zero', () => {
    const window = resetAtMs => ({ id: 'week', label: 'week', kind: 'rate', usedPercent: 10, resetAtMs });
    const future = buildToolValue(snapshot([provider(0, { windows: [window(NOW + 90 * 60_000)] })]), { nowMs: NOW })
        .providers[0].windows[0];
    assert.equal(future.resetInMs, 90 * 60_000);
    const past = buildToolValue(snapshot([provider(0, { windows: [window(NOW - 60_000)] })]), { nowMs: NOW })
        .providers[0].windows[0];
    assert.equal(past.resetInMs, 0, 'an elapsed reset is 0, never negative');
});

test('tool text: rate rows carry the pace budget and the countdown', () => {
    const window = { id: 'week', label: 'week', kind: 'rate', usedPercent: 25, windowLengthMs: 7 * 86400000, resetAtMs: NOW + 3 * 86400000 + 4 * 3600000, windowStartMs: NOW - 3 * 86400000 };
    const text = renderToolText(buildToolValue(snapshot([provider(0, { windows: [window] })]), { nowMs: NOW }));
    // 预算数值必须是「剩余」份额，且与「已花」份额精确互补——
    // 只断言形状会放过「把已花报成剩余」这种情况。
    const projected = buildToolValue(snapshot([provider(0, { windows: [window] })]), { nowMs: NOW }).providers[0].windows[0];
    // 文本四舍五入到一位小数（`round1`），所以要按同样的舍入来比较。
    const shown = Math.round(projected.paceRemainingPercent * 10) / 10;
    assert.match(text, new RegExp(`配速预算剩余 ${String(shown)}%`));
    assert.ok(Math.abs(projected.paceRemainingPercent - (100 - projected.paceUsedPercent)) < 0.02);
    assert.match(text, /距重置 3 天 4 小时/);
    // 这两项事实与窗口的其余内容位于同一行。
    const line = text.split('\n').find(row => row.includes('配速预算剩余'));
    assert.ok(line?.includes('距重置'), 'one line per window');
});

test('tool text: a window without a pace line omits the budget line', () => {
    const noReset = { id: 'week', label: 'week', kind: 'rate', usedPercent: 40 };
    const text = renderToolText(buildToolValue(snapshot([provider(0, { windows: [noReset] })]), { nowMs: NOW }));
    assert.equal(text.includes('配速预算剩余'), false);
    assert.equal(text.includes('距重置'), false);
});

test('tool text: a balance window gets neither countdown nor pace budget', () => {
    const balance = { id: 'balance', label: 'Credits', kind: 'balance', remaining: 42, currency: 'credits' };
    const text = renderToolText(buildToolValue(snapshot([provider(0, { windows: [balance] })]), { nowMs: NOW }));
    assert.equal(text.includes('距重置'), false);
    assert.equal(text.includes('配速预算剩余'), false);
});

test('badges and warnings: tool carries both, sanitizes/limits them and renders text', () => {
    const badge = { id: 'peak-valley', text: '峰', tooltip: '官方窗口 14:00–18:00\n第二行' };
    const table = {
        caption: '官方价格（CNY / 每百万 token）',
        columns: ['模型', '时段', '缓存未命中'],
        rows: [['Flash', '峰', '2'], ['Pro', '谷', '4.5']],
    };
    const value = buildToolValue(snapshot([provider(0, {
        badges: [{ ...badge, table }],
        warnings: ['aux failed with Bearer abcdefghijklmnop'],
    })]));
    const row = value.providers[0];
    assert.deepEqual(row.badges, [{ ...badge, table }]);
    assert.equal(row.warnings.length, 1);
    assert.equal(row.warnings[0].includes('abcdefghijklmnop'), false);
    assert.ok(row.warnings[0].includes('[redacted]'));
    assert.equal(JSON.stringify(value).includes('abcdefghijklmnop'), false);
    const text = renderToolText(value);
    assert.match(text, /\[ok, env, 峰\]/);
    assert.ok(text.includes('官方窗口 14:00–18:00'));
    assert.ok(text.includes('官方价格（CNY / 每百万 token）'));
    assert.ok(text.includes('模型 | 时段 | 缓存未命中'));
    assert.ok(text.includes('Flash | 峰 | 2'));
    assert.ok(text.includes('Pro | 谷 | 4.5'));
    assert.ok(text.includes('警告：') || text.includes('警告'));
    assert.ok(text.includes('aux failed'));

    const huge = 'x'.repeat(2000);
    const bounded = buildToolValue(snapshot([provider(0, {
        badges: [{ id: 'b'.repeat(100), text: 't'.repeat(100), tooltip: huge }],
        warnings: ['w'.repeat(500)],
    })]));
    const boundedRow = bounded.providers[0];
    assert.equal(boundedRow.badges[0].id.length, 64);
    assert.equal(boundedRow.badges[0].text.length, 32);
    assert.equal(boundedRow.badges[0].tooltip.length, 800);
    assert.equal(boundedRow.warnings[0].length, 200);

    const hugeTable = buildToolValue(snapshot([provider(0, {
        badges: [{
            id: 'table',
            text: '峰',
            table: {
                caption: 'c'.repeat(200),
                columns: Array.from({ length: 10 }, (_v, index) => `col-${String(index)}`),
                rows: Array.from({ length: 12 }, (_v, index) =>
                    Array.from({ length: 10 }, (_c, cell) => `r${String(index)}c${String(cell)}-${'x'.repeat(50)}`)),
            },
        }],
    })]));
    const projectedTable = hugeTable.providers[0].badges[0].table;
    assert.equal(projectedTable.columns.length, 6);
    assert.equal(projectedTable.rows.length, 8);
    assert.equal(projectedTable.rows[0].length, 6);
    assert.equal(projectedTable.caption.length, 80);
    assert.equal(projectedTable.rows[0][0].length, 32);
});
