/**
 * 会话面板分栏渲染：对额度看板各行（进度条 + 配速线的行结构、
 * 两者皆无的余额行）、分栏控件与供应商折叠区给出
 * 标记级保证。浮层入口已移除，旧的
 * FAB/圆环断言替换为会话面板的行标记
 * 与主题令牌检查。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
    formatPercent,
    formatReset,
    formatResetShort,
    formatWindowPercent,
    isHotWindow,
    percentDecimalsForWindow,
    ProviderBlock,
    QuotaRow,
    rowPercentTooltipText,
} from '../dist-test/client/QuotaRow.js';
import { PercentTooltip, PercentTooltipContent } from '../dist-test/client/PercentTooltip.js';
import { QuotaPanel } from '../dist-test/client/QuotaPanel.js';
import { PANEL_CSS } from '../dist-test/client/styles.js';
import { createTranslator } from '../dist-test/client/messages.js';
import {
    COLLAPSE_STORAGE_KEY,
    DISPLAY_MODE_STORAGE_KEY,
    RESET_TIME_MODE_STORAGE_KEY,
    flipResetTimeMode,
    readStoredResetTimeMode,
    writeStoredResetTimeMode,
} from '../dist-test/client/panel-prefs.js';
import { rowAxisView } from '../dist/core/pace.js';
import { buildToolValue, renderToolText } from '../dist/core/format.js';
import { BadgeTooltipContent } from '../dist-test/client/BadgeTooltip.js';
import {
    buildTitleSummaryItems,
    GITHUB_REPO_URL,
    GithubLinkTooltipContent,
    SectionTitleExtras,
    TITLE_TOOLTIP_NAME_LIMIT,
    TitleGithubLink,
    TitleSummaryTooltipContent,
} from '../dist-test/client/SectionTitleExtras.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30, 12);
const DEFAULT_MODE = { axis: 'used', scale: 'full' };

function provider(windows, overrides = {}) {
    return { providerId: 'p', displayName: 'Provider', status: 'ok', windows, fetchedAtMs: NOW, ...overrides };
}

function render(element) {
    return renderToStaticMarkup(element);
}

function block(providerValue, overrides = {}) {
    return render(createElement(ProviderBlock, {
        provider: providerValue,
        nowMs: NOW,
        t: createTranslator('en'),
        locale: 'en',
        maxPricingRows: 6,
        collapsed: false,
        onToggleCollapsed: () => undefined,
        mode: DEFAULT_MODE,
        onToggleResetTimeMode: () => undefined,
        ...overrides,
    }));
}

function rateWindow(id, used, overrides = {}) {
    return {
        id,
        label: id,
        kind: 'rate',
        usedPercent: used,
        windowLengthMs: 7 * DAY,
        resetAtMs: NOW + 4 * DAY,
        windowStartMs: NOW - 3 * DAY,
        ...overrides,
    };
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function bodyIdOf(html) {
    const match = /aria-controls="([^"]+)"/.exec(html);
    assert.ok(match !== null, 'the provider toggle names its body');
    return match[1];
}

test('row: a rate window draws the bar and the pace marker on the same row', () => {
    const html = block(provider([rateWindow('week', 25)]));
    assert.match(html, /quota-board__row/);
    assert.match(html, /data-session-panel-row/, 'rows use the Session panel row marks');
    assert.match(html, /data-row-part="body"/);
    assert.match(html, /data-row-part="content"/);
    assert.equal(html.includes('data-row-part="lines"'), false, 'rate rows drop the two-line lines wrapper');
    assert.equal(html.includes('data-row-part="detail"'), false, 'rate rows drop the two-line detail part');
    assert.match(html, /<button type="button" class="quota-board__reset"/, 'reset time is a native button');
    assert.match(html, /data-row-part="trailing"/);
    assert.match(html, /quota-board__bar/);
    assert.match(html, /quota-board__bar-fill/);
    assert.match(html, /quota-board__pace/, 'the pace marker must render');
    // 默认轴为用量（USAGE）：填充 = 已用（25），标记 = 已过时间（3d/7d = 42.9%）。
    assert.match(html, /left:42\.9%/);
    assert.match(html, /width:25%/, 'the fill is the USED share on the usage axis');
    assert.match(html, /role="progressbar"/);
    assert.match(html, /aria-valuenow="25"/);
    assert.match(html, /data-view="used\+full"/);
    // 同一行内：标签、重置行与百分比都位于进度条之前。
    const rowStart = html.indexOf('quota-board__row');
    const barAt = html.indexOf('quota-board__bar');
    assert.ok(rowStart >= 0 && barAt > rowStart);
    // 标签、重置按钮与尾部百分比都位于进度条之前的一行。
    const rateSlice = html.slice(html.indexOf('data-kind="rate"'));
    const labelAt = rateSlice.indexOf('data-row-part="content"');
    const resetAt = rateSlice.indexOf('class="quota-board__reset"');
    const trailingAt = rateSlice.indexOf('data-row-part="trailing"');
    const barInRate = rateSlice.indexOf('quota-board__bar');
    assert.ok(labelAt >= 0 && labelAt < resetAt && resetAt < trailingAt && trailingAt < barInRate, 'one-line order: label, reset, trailing percent, then bar');
});

test('row: a balance window prints an amount and draws neither bar nor marker', () => {
    const html = block(provider([{ id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY' }]));
    assert.equal(html.includes('quota-board__bar'), false);
    assert.equal(html.includes('quota-board__pace'), false);
    assert.match(html, /¥66\.78/);
    assert.match(html, /quota-board__row-amount/);
});

test('row: credits render with the localized unit, not a currency symbol', () => {
    const html = block(provider([{ id: 'balance', label: 'balance', kind: 'balance', remaining: 5488.8114, currency: 'credits' }]));
    assert.match(html, /5,488\.81 credits/);
});

test('row: a rate window with no reset draws no pace marker', () => {
    const window = { id: '5h', label: '5h', kind: 'rate', usedPercent: 10, windowLengthMs: 5 * 3_600_000 };
    const html = block(provider([window]));
    assert.equal(html.includes('quota-board__pace'), false);
    assert.match(html, /no reset/);
});

test('row: an unknown percentage omits aria-valuenow instead of announcing 0%', () => {
    const html = block(provider([{ id: 'week', label: 'week', kind: 'rate', usedPercent: undefined, resetAtMs: NOW + DAY }]));
    assert.match(html, /role="progressbar"/);
    assert.equal(/aria-valuenow=/.test(html), false);
    assert.match(html, />—</);
});

test('row: used percent above the marker turns the fill and the percent to the warn state', () => {
    const html = block(provider([rateWindow('week', 80)]));
    assert.match(html, /data-over-pace="true"/);
});

test('row: percentage formatting keeps a decimal below 10 and rounds above (default rule)', () => {
    const integer = block(provider([rateWindow('day', 7, { windowLengthMs: DAY })]));
    assert.match(integer, />7%</);
    const fraction = block(provider([rateWindow('day', 7.5, { windowLengthMs: DAY })]));
    assert.match(fraction, />7\.5%</);
});

test('precision: Kimi month renders 2 decimals, trailing zeros trimmed, scoped to kimi-coding month only', () => {
    const kimiMonth = (used, overrides = {}) =>
        rateWindow('month', used, { windowLengthMs: 30 * DAY, ...overrides });
    const kimiProvider = (windows, overrides = {}) => provider(windows, { providerId: 'kimi-coding', ...overrides });

    assert.match(block(kimiProvider([kimiMonth(12.83)])), /class="quota-board__row-percent"[^>]*>12\.83%<\/span>/);
    assert.match(rowPercentTooltipText(kimiMonth(12.83), NOW, createTranslator('en'), DEFAULT_MODE, 'kimi-coding') ?? '', /Used 12\.83% of the window/);
    assert.match(block(kimiProvider([kimiMonth(0.78)])), /class="quota-board__row-percent"[^>]*>0\.78%<\/span>/);
    // 末尾零会被去掉：12.80 → 12.8，12.00 → 12（绝不会是 12.80% / 12.00%）。
    assert.match(block(kimiProvider([kimiMonth(12.8)])), /class="quota-board__row-percent"[^>]*>12\.8%<\/span>/);
    assert.match(block(kimiProvider([kimiMonth(12)])), /class="quota-board__row-percent"[^>]*>12%<\/span>/);
    // kimi-coding 上缺少 windowLengthMs 时仍按窗口 id `month` 匹配。
    assert.match(block(kimiProvider([kimiMonth(12.83, { windowLengthMs: undefined })])), /class="quota-board__row-percent"[^>]*>12\.83%<\/span>/);
    // Kimi 月度窗口在剩余轴上使用相同的两位小数精度。
    assert.match(block(kimiProvider([kimiMonth(12.83)]), { mode: { axis: 'left', scale: 'full' } }), /class="quota-board__row-percent"[^>]*>87\.17%<\/span>/);

    // 其它供应商的月度窗口与 Kimi 的非月度窗口沿用默认规则。
    assert.match(block(provider([kimiMonth(12.83)], { providerId: 'opencode-go' })), /class="quota-board__row-percent"[^>]*>13%<\/span>/);
    assert.match(block(kimiProvider([rateWindow('day', 12.83, { windowLengthMs: DAY })])), /class="quota-board__row-percent"[^>]*>13%<\/span>/);
});

test('precision: all providers 5h/week windows render 1 decimal (trailing zeros trimmed)', () => {
    const ratePercents = html =>
        [...html.matchAll(/<span class="quota-board__row-percent"[^>]*>([^<]+)<\/span>/g)].map(m => m[1]);

    const cases = [
    // [providerId, window, expected] — Kimi 5h 并入统一的 1 位小数 5h/周规则。
        ['kimi-coding', rateWindow('5h', 35.199999999999996, { windowLengthMs: 5 * 3_600_000 }), '35.2%'],
        ['kimi-coding', rateWindow('week', 11.16, { windowLengthMs: 7 * DAY }), '11.2%'],
        ['minimax-cn', rateWindow('5h', 18.24, { windowLengthMs: 5 * 3_600_000 }), '18.2%'],
        ['minimax-cn', rateWindow('5h', 18, { windowLengthMs: 5 * 3_600_000 }), '18%'],
        ['zai-coding-cn', rateWindow('5h', 2.06, { windowLengthMs: 5 * 3_600_000 }), '2.1%'],
        ['zai-coding-cn', rateWindow('week', 80.06, { windowLengthMs: 7 * DAY }), '80.1%'],
        ['zai-coding-cn', rateWindow('week', 12.34, { windowLengthMs: 7 * DAY }), '12.3%'],
        ['zai-coding-cn', rateWindow('week', 80, { windowLengthMs: 7 * DAY }), '80%'],
        // 按长度匹配可覆盖非标准 id（如 `7d:amount_usd`）；id 回退兜住缺失长度。
        ['provider-x', rateWindow('7d:amount_usd', 47.93, { windowLengthMs: 7 * DAY }), '47.9%'],
        ['provider-x', rateWindow('7d:amount_usd', 47.93, { windowLengthMs: undefined }), '47.9%'],
        ['openai-codex', rateWindow('codex:5h', 41.27, { windowLengthMs: undefined }), '41.3%'],
    ];
    for (const [providerId, window, expected] of cases) {
        const html = block(provider([window], { providerId }));
        assert.deepEqual(ratePercents(html), [expected], `${providerId}/${window.id} used=${window.usedPercent}`);
    }
});

test('precision: formatWindowPercent / percentDecimalsForWindow / collapsed summary agree verbatim', () => {
    assert.equal(formatPercent(12.8, 2), '12.8%');
    assert.equal(formatPercent(12, 2), '12%');
    assert.equal(formatPercent(12.836, 2), '12.84%');
    assert.equal(formatPercent(18.04, 1), '18%');
    assert.equal(formatPercent(18.06, 1), '18.1%');
    assert.equal(formatPercent(105, 1), '100%');
    assert.equal(formatPercent(Number.NaN, 2), '—');
    assert.equal(formatPercent(12.83), '13%');

    assert.equal(percentDecimalsForWindow({ kind: 'rate', id: 'month' }, 'kimi-coding'), 2);
    assert.equal(percentDecimalsForWindow({ kind: 'rate', id: 'month', windowLengthMs: 30 * DAY }, 'kimi-coding'), 2);
    assert.equal(percentDecimalsForWindow({ kind: 'rate', id: 'month', windowLengthMs: 30 * DAY }, 'opencode-go'), undefined);
    assert.equal(percentDecimalsForWindow({ kind: 'balance', id: 'month' }, 'kimi-coding'), undefined);
    assert.equal(formatWindowPercent(rateWindow('5h', 35.19, { windowLengthMs: 5 * 3_600_000 }), undefined, 'p'), '—');

    // 展开行、收起的摘要项与头部按钮的展开披露都使用同一个格式化器。
    const windows = [
        rateWindow('month', 12.83, { windowLengthMs: 30 * DAY, resetAtMs: NOW + 20 * DAY, windowStartMs: NOW - 10 * DAY }),
        rateWindow('5h', 35.19, { windowLengthMs: 5 * 3_600_000, resetAtMs: NOW + 2 * 3_600_000, windowStartMs: NOW - 3 * 3_600_000 }),
    ];
    const kimiProvider = provider(windows, { providerId: 'kimi-coding' });
    for (const mode of [
        { axis: 'used', scale: 'full' },
        { axis: 'left', scale: 'full' },
        { axis: 'used', scale: 'pace' },
        { axis: 'left', scale: 'pace' },
    ]) {
        const expanded = block(kimiProvider, { mode, collapsed: false });
        const collapsedHtml = block(kimiProvider, { mode, collapsed: true });
        const expandedPercents = [...expanded.matchAll(/<span class="quota-board__row-percent"[^>]*>([^<]+)<\/span>/g)].map(m => m[1]);
        const summaryTexts = [...collapsedHtml.matchAll(/class="quota-board__summary-item"[^>]*>([^<]+)<\/span>/g)].map(m => m[1]);
        assert.deepEqual(summaryTexts, expandedPercents, `summary == expanded under ${mode.axis}+${mode.scale}`);
        assert.deepEqual(summaryTexts, windows.map(w => formatWindowPercent(w, rowAxisView(w, NOW, mode).fillPercent, 'kimi-coding')));
    }
    // 配速口径（非回退）下，行的填充比例与 tooltip 中对应的预算数字精度完全一致。
    const rowPercentSpan = html => /<span class="quota-board__row-percent"[^>]*>([^<]+)<\/span>/.exec(html)?.[1] ?? '';
    const rowPercentTitle = (windowValue, modeValue) =>
        rowPercentTooltipText(windowValue, NOW, createTranslator('en'), modeValue, 'kimi-coding') ?? '';
    const leftMode = { axis: 'left', scale: 'pace' };
    const leftHtml = block(kimiProvider, { mode: leftMode, collapsed: false });
    assert.equal(/<span class="quota-board__row-percent"[^>]*\stitle=/.test(leftHtml), false, 'percent trigger must not use native title');
    const expectedLeft = formatWindowPercent(windows[0], rowAxisView(windows[0], NOW, leftMode).fillPercent, 'kimi-coding').slice(0, -1);
    assert.equal(rowPercentSpan(leftHtml), `${expectedLeft}%`);
    assert.ok(rowPercentTitle(windows[0], leftMode).includes(`Pace budget ${expectedLeft}% left`), `pace tooltip paceLeft matches row precision: ${rowPercentTitle(windows[0], leftMode)}`);
    const usedMode = { axis: 'used', scale: 'pace' };
    const usedHtml = block(kimiProvider, { mode: usedMode, collapsed: false });
    const expectedSpent = formatWindowPercent(windows[0], rowAxisView(windows[0], NOW, usedMode).fillPercent, 'kimi-coding').slice(0, -1);
    assert.equal(rowPercentSpan(usedHtml), `${expectedSpent}%`);
    assert.ok(rowPercentTitle(windows[0], usedMode).includes(`${expectedSpent}% spent`), `pace tooltip paceSpent matches row precision: ${rowPercentTitle(windows[0], usedMode)}`);
    assert.match(block(kimiProvider, { collapsed: true }), /title="[^"]*=12\.83%[^"]*"/);
});

test('provider: a collapsible row renders an ARIA accordion with the body hidden', () => {
    const window = rateWindow('week', 10);
    const expanded = block(provider([window]));
    assert.match(expanded, /aria-expanded="true"/);
    assert.equal(expanded.includes('hidden=""'), false);
    const collapsed = block(provider([window]), { collapsed: true });
    assert.match(collapsed, /aria-expanded="false"/);
    assert.match(collapsed, new RegExp(`id="${escapeRegExp(bodyIdOf(collapsed))}" hidden=""`));
});

test('provider: status and error lines render instead of numbers', () => {
    const noCredential = block(provider([], { status: 'no-credential', credentialKind: 'none' }));
    assert.match(noCredential, /no credential/);
    const noApi = block(provider([], { status: 'no-api' }));
    assert.match(noApi, /no quota API for this provider/);
    const failed = block(provider([], { status: 'error', error: 'HTTP 401: nope' }));
    assert.match(failed, /HTTP 401: nope/);
});

test('provider: pricing rows are capped and the cap is stated', () => {
    const pricing = Array.from({ length: 10 }, (_unused, index) => ({ model: `m${String(index)}`, inputPer1M: 1, outputPer1M: 2, unit: 'USD' }));
    const html = block(provider([], { pricing }));
    assert.equal(html.match(/quota-board__pricing-model/g)?.length, 6);
    assert.match(html, /showing first 6 of 10 models/);
});

test('provider: a Chinese dictionary localizes the window label and reset caption', () => {
    const window = { id: 'week', label: 'week', kind: 'rate', usedPercent: 10, resetAtMs: NOW + DAY };
    const html = render(createElement(ProviderBlock, {
        provider: provider([window]),
        nowMs: NOW,
        t: createTranslator('zh'),
        locale: 'zh',
        maxPricingRows: 6,
        collapsed: false,
        onToggleCollapsed: () => undefined,
        mode: DEFAULT_MODE,
        onToggleResetTimeMode: () => undefined,
    }));
    assert.match(html, /周/);
    assert.match(html, /重置/);
});

test('provider header: monogram keeps identity color; window rows drop Swatch but keep empty icon column', () => {
    const html = block(provider([
        rateWindow('week', 10),
        { id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY' },
    ], { providerId: 'openai-codex', displayName: 'Codex' }));
    assert.match(html, /--qb-provider-color:#10a37f/, 'provider identity color still drives the monogram');
    assert.match(html, /quota-board__monogram/);
    assert.equal(html.includes('quota-board__swatch'), false, 'neither rate nor balance rows render a Swatch');
    assert.equal(PANEL_CSS.includes('.quota-board__swatch'), false, 'dead Swatch CSS rule removed');
    const iconSpans = [...html.matchAll(/<span data-row-part="icon" aria-hidden="true">([\s\S]*?)<\/span>/g)].map(m => m[1]);
    // 1 个供应商头部图标（首字母标识）+ 2 个窗口行图标（空）。
    assert.equal(iconSpans.length, 3);
    assert.equal(iconSpans.filter(inner => inner === '').length, 2, 'both window rows keep an empty 16px icon column');
    assert.match(PANEL_CSS, /\.quota-board__bar\s*\{[^}]*margin:\s*0 6px 4px 30px;/s, 'bar left inset unchanged');
});

/** 带一个固定状态的 store 替身。 */
function storeDouble(state) {
    const listeners = new Set();
    return {
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        getSnapshot: () => state,
        open() {},
        async refresh() {},
        dispose() {},
    };
}

function panelState(providers, overrides = {}) {
    return {
        snapshot: { version: 1, generatedAtMs: NOW, providers },
        phase: 'ready',
        refreshing: false,
        locale: 'en',
        ...overrides,
    };
}

const PANEL_PROPS = {
    storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
};

/** 按给定键值对作答的 storage 替身。 */
function seededStorage(seed) {
    const map = new Map(Object.entries(seed));
    return {
        getItem: key => (map.has(key) ? map.get(key) : null),
        setItem: (key, value) => { map.set(key, String(value)); },
        removeItem: (key) => { map.delete(key); },
    };
}

function openPanel(providers, overrides = {}) {
    const store = storeDouble(panelState(providers, overrides.state ?? {}));
    return render(createElement(QuotaPanel, {
        store,
        ...(overrides.storage === undefined ? PANEL_PROPS : { storage: overrides.storage }),
    }));
}

/** 构造标题 tooltip 的汇总条目（使用对应语言的真实翻译器）。 */
function summaryItems(providers, locale = 'en') {
    return buildTitleSummaryItems(providers, locale, createTranslator(locale));
}

test('section: renders the section body, controls and provider rows without a floating surface', () => {
    const providers = [
        { providerId: 'a', displayName: 'Alpha', status: 'ok', windows: [rateWindow('week', 10)], fetchedAtMs: NOW },
        { providerId: 'b', displayName: 'Beta', status: 'no-credential', credentialKind: 'none', windows: [], fetchedAtMs: NOW },
        { providerId: 'c', displayName: 'Gamma', status: 'no-api', windows: [], fetchedAtMs: NOW },
    ];
    const html = openPanel(providers);
    assert.match(html, /class="quota-board__section"/);
    assert.match(html, /just now|s ago/);
    assert.match(html, />Refresh</);
    assert.match(html, /Alpha/);
    assert.match(html, /data-session-panel-row/);
    assert.equal(html.includes('quota-board__fab'), false, 'no floating trigger remains');
    assert.equal(html.includes('quota-board__panel'), false, 'the Session panel owns the surface');
    assert.equal(html.includes('role="dialog"'), false, 'no separate popover remains');
    assert.equal(/data-provider="b"/.test(html), false, 'a no-credential provider is summarized, not listed');
    assert.equal(/data-provider="c"/.test(html), false, 'a no-API provider is summarized, not listed');
    assert.equal(html.includes('provider(s) without a credential'), false, 'credential counts no longer take body space');
    assert.equal(html.includes('provider(s) without a quota API'), false, 'no-API counts no longer take body space');
    const items = summaryItems(providers);
    assert.deepEqual(items, [
        { countText: '1 provider(s) without a credential', namesText: 'Beta' },
        { countText: '1 provider(s) without a quota API', namesText: 'Gamma' },
    ]);
});

test('section: an error state shows stale data plus a readable failure line', () => {
    const html = openPanel(
        [{ providerId: 'a', displayName: 'Alpha', status: 'ok', windows: [], fetchedAtMs: NOW }],
        { state: { phase: 'error', error: 'HTTP 403 forbidden' } },
    );
    assert.match(html, /Could not load quota: HTTP 403 forbidden/);
    assert.match(html, /role="status"/, 'a background failure is announced as a status');
    assert.match(html, /Alpha/, 'the last good document is still rendered');
});

test('section: an empty ready board renders nothing, so the Session panel hides its title too', () => {
    const html = openPanel([], { state: { phase: 'idle' } });
    assert.equal(html, '');
});

test('section: a loading board still says it is loading', () => {
    const html = openPanel([], { state: { phase: 'loading' } });
    assert.match(html, /Loading quota/);
});

test('section stylesheet: no floating surface and the sidebar theme tokens drive the bar and pace line', () => {
    assert.equal(PANEL_CSS.includes('position: fixed'), false, 'the section never creates a fixed surface');
    assert.equal(PANEL_CSS.includes('quota-board__fab'), false, 'the FAB styles are gone');
    // 进度条底槽：侧边栏同款细线底色；填充：主业务色；
    // 超配速：错误色；配速线：主文字色（两种主题下都清晰可辨）。
    assert.match(PANEL_CSS, /\.quota-board__bar\s*\{[^}]*background:\s*var\(--dsw-alias-border-l2\)/s);
    assert.match(PANEL_CSS, /\.quota-board__bar-fill\s*\{[^}]*background:\s*var\(--dsw-alias-state-business-primary\)/s);
    assert.match(PANEL_CSS, /\.quota-board__bar-fill\[data-over-pace="true"\]\s*\{[^}]*background:\s*var\(--dsw-alias-state-error-primary\)/s);
    assert.match(PANEL_CSS, /\.quota-board__pace\s*\{[^}]*background:\s*var\(--dsw-alias-label-primary\)/s);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(PANEL_CSS), false, 'no hardcoded color in the section chrome');
});

test('P3 visual: the reset time carries a weekday, matching the reference UI', () => {
    const instant = Date.UTC(2026, 11, 3, 9, 37); // 2026-12-03 是周四
    const zh = formatReset(instant, 'zh');
    const en = formatReset(instant, 'en');
    assert.ok(zh !== undefined && en !== undefined);
    assert.match(zh, /周四/, `zh reset text should name the weekday, got ${String(zh)}`);
    assert.match(en, /Thu/, `en reset text should name the weekday, got ${String(en)}`);
    assert.equal(formatReset(Number.NaN, 'en'), undefined);
});

test('P3 visual: an exhausted window is hot even when the pace marker has passed it', () => {
    const now = Date.UTC(2026, 10, 30);
    const window = { kind: 'rate', usedPercent: 100, windowStartMs: now - 7 * 86_400_000, resetAtMs: now + 1 };
    assert.equal(isHotWindow(window, now), true);
    const under = { kind: 'rate', usedPercent: 10, windowStartMs: now - 6 * 86_400_000, resetAtMs: now + 86_400_000 };
    assert.equal(isHotWindow(under, now), false, '10% used late in the window is not hot');
    const balance = { kind: 'balance', usedPercent: 100 };
    assert.equal(isHotWindow(balance, now), false, 'a balance row has no pace semantics');
});

test('P3 visual: a 100% window renders the over-pace styling in markup', () => {
    const now = Date.UTC(2026, 10, 30);
    const html = render(createElement(ProviderBlock, {
        provider: provider([{ id: 'week', label: 'week', kind: 'rate', usedPercent: 100, windowLengthMs: 7 * 86_400_000, resetAtMs: now + 1 }]),
        nowMs: now,
        t: createTranslator('en'),
        locale: 'en',
        maxPricingRows: 6,
        collapsed: false,
        onToggleCollapsed: () => undefined,
        mode: DEFAULT_MODE,
        onToggleResetTimeMode: () => undefined,
    }));
    assert.match(html, /data-over-pace="true"/);
});

test('P3 visual: the balance row keeps the used percent as its detail line', () => {
    const html = block(provider([{ id: 'balance', label: 'balance', kind: 'balance', remaining: 5, currency: 'CNY', usedPercent: 40 }]));
    assert.match(html, /data-kind="balance"/);
    assert.match(html, /data-row-part="detail">40%</);
    assert.match(html, /quota-board__row-amount/);
});

test('P3 visual: zh window labels read like the reference UI', () => {
    const t = createTranslator('zh');
    assert.equal(t('window.week'), '每周');
    assert.equal(t('window.month'), '每月');
    assert.equal(t('window.day'), '每日');
});

test('axis toggle: two compact switches report their own state', () => {
    const html = openPanel([{ providerId: 'p', displayName: 'P', status: 'ok', windows: [], fetchedAtMs: NOW }]);
    const buttons = [...html.matchAll(/<button[^>]*class="quota-board__mode-toggle"[^>]*>/g)].map(m => m[0]);
    assert.equal(buttons.length, 2, 'two switches, not a three-way choice');
    assert.deepEqual(
        buttons.map(tag => /data-switch="(\w+)"/.exec(tag)?.[1]),
        ['axis', 'scale'],
        'axis switch first, then the scale switch',
    );
    assert.match(buttons[0], /data-value="used"/);
    assert.match(buttons[1], /data-value="full"/);
    assert.match(buttons[0], /aria-label="Usage · Read as remaining \(click\)"/);
    assert.match(buttons[1], /aria-label="Full · Read against the pace budget \(click\)"/);
    assert.match(buttons[0], /data-active="false"/);
    assert.match(buttons[1], /data-active="false"/);
    for (const label of ['>Usage<', '>Full<']) assert.equal(html.includes(label), true, `missing ${label}`);
});

test('axis: the row follows the button, and BOTH the fill and the marker move together', () => {
    const window = rateWindow('week', 25);
    const used = block(provider([window]));
    const left = block(provider([window]), { mode: { axis: 'left', scale: 'full' } });

    assert.match(used, /width:25%/);
    assert.match(used, /left:42\.9%/);
    assert.match(used, />25%</);
    assert.match(used, /data-view="used\+full"/);

    assert.match(left, /width:75%/);
    assert.match(left, /left:57\.1%/);
    assert.match(left, />75%</);
    assert.match(left, /data-view="left\+full"/);
});

test('axis: the same-axis invariant — fill and marker are comparable in BOTH modes', () => {
    const window = rateWindow('week', 25);
    const number = (html, re) => Number(re.exec(html)?.[1]);

    const used = block(provider([window]));
    const usedFill = number(used, /width:([\d.]+)%/);
    const usedLine = number(used, /left:([\d.]+)%/);
    assert.ok(usedFill < usedLine, 'using less than the clock ⇒ the fill sits LEFT of the marker');
    assert.equal(used.match(/data-over-pace="true"/) === null, true, 'and that is not "over pace"');

    const left = block(provider([window]), { mode: { axis: 'left', scale: 'full' } });
    const leftFill = number(left, /width:([\d.]+)%/);
    const leftLine = number(left, /left:([\d.]+)%/);
    assert.ok(leftFill > leftLine, 'on the left axis the same fact reads as fill RIGHT of the marker');
    assert.equal(left.match(/data-over-pace="true"/) === null, true, 'still not "over pace"');
    assert.ok(Math.abs(usedFill + leftFill - 100) < 0.001, 'fills are mirrors');
    assert.ok(Math.abs(usedLine + leftLine - 100) < 0.001, 'markers are mirrors');
});

test('axis: a window running ahead reads as fill-past-marker in usage mode, fill-short in left mode', () => {
    const window = rateWindow('week', 80);
    const used = block(provider([window]));
    const left = block(provider([window]), { mode: { axis: 'left', scale: 'full' } });
    assert.match(used, /width:80%/);
    assert.match(used, /left:42\.9%/);
    assert.match(used, /data-over-pace="true"/, 'fill (80) past the marker (42.9)');
    assert.match(left, /width:20%/);
    assert.match(left, /left:57\.1%/);
    assert.match(left, /data-over-pace="true"/, 'fill (20) short of the marker (57.1)');
});

test('axis: the row percent custom tooltip keeps both raw figures (used, elapsed, the two remainings)', () => {
    const used = block(provider([rateWindow('week', 25)]));
    const left = block(provider([rateWindow('week', 25)]), { mode: { axis: 'left', scale: 'full' } });
    const usedText = rowPercentTooltipText(rateWindow('week', 25), NOW, createTranslator('en'), { axis: 'used', scale: 'full' }, 'p');
    const leftText = rowPercentTooltipText(rateWindow('week', 25), NOW, createTranslator('en'), { axis: 'left', scale: 'full' }, 'p');
    const expected = 'Used 25% of the window; the pace line sits at 42.9%. · Full view leaves 75%; pace view leaves 41.7%.';
    assert.equal(usedText, expected);
    assert.equal(leftText, expected, 'the tooltip states both axes regardless of the drawn one');
    assert.equal(/<span class="quota-board__row-percent"[^>]*\stitle=/.test(used), false, 'no native title on percent trigger');
    assert.equal(/<span class="quota-board__row-percent"[^>]*\stitle=/.test(left), false, 'no native title on percent trigger in left axis either');
    assert.equal(used.includes('Used 25% of the window'), false, 'closed custom tooltip content is not inline in the row markup');
    const tipHtml = render(createElement(PercentTooltipContent, { text: usedText }));
    assert.match(tipHtml, /Used 25% of the window; the pace line sits at 42\.9%\./);
    assert.match(tipHtml, /Full view leaves 75%; pace view leaves 41\.7%\./);
});

test('axis: a window with no pace line draws no marker in either mode, and says why', () => {
    const noReset = { id: 'week', label: 'week', kind: 'rate', usedPercent: 40 };
    for (const mode of [{ axis: 'used', scale: 'full' }, { axis: 'left', scale: 'full' }]) {
        const html = block(provider([noReset]), { mode });
        assert.equal(html.includes('data-testid="pace-marker"'), false, `no marker on the ${mode.axis} axis`);
        assert.match(rowPercentTooltipText(noReset, NOW, createTranslator('en'), mode, 'p') ?? '', /No pace line for this window; showing the full-remaining view\./);
    }
    assert.match(block(provider([noReset])), /width:40%/);
    assert.match(block(provider([noReset]), { mode: { axis: 'left', scale: 'full' } }), /width:60%/);
});

test('folding: no-credential rows move their count and name list into the title tooltip items', () => {
    const providers = [
        { providerId: 'a', displayName: 'Alpha', status: 'ok', windows: [rateWindow('week', 10)], fetchedAtMs: NOW },
        { providerId: 'b1', displayName: 'Beta One', status: 'no-credential', credentialKind: 'none', windows: [], fetchedAtMs: NOW },
        { providerId: 'b2', displayName: 'Beta Two', status: 'no-credential', credentialKind: 'none', windows: [], fetchedAtMs: NOW },
    ];
    const html = openPanel(providers);
    assert.equal(/data-provider="b1"/.test(html), false, 'no detail row for a credential-less provider');
    assert.equal(html.includes('2 provider(s) without a credential'), false, 'count summary is removed from the panel body');
    const items = summaryItems(providers);
    assert.deepEqual(items, [{ countText: '2 provider(s) without a credential', namesText: 'Beta One, Beta Two' }]);
    const tip = render(createElement(TitleSummaryTooltipContent, { items }));
    assert.match(tip, />2 provider\(s\) without a credential</);
    assert.match(tip, />Beta One, Beta Two</);
});

test('folding: the credential tooltip name list still truncates a long list', () => {
    const providerNames = Array.from({ length: 25 }, (_unused, index) => ({ providerId: `p${String(index)}`, displayName: `Name ${String(index)}`, status: 'no-credential', credentialKind: 'none', windows: [], fetchedAtMs: NOW }));
    const html = openPanel(providerNames);
    assert.equal(html.includes('25 provider(s)'), false);
    const items = summaryItems(providerNames);
    assert.equal(items[0].countText, '25 provider(s) without a credential');
    assert.equal(TITLE_TOOLTIP_NAME_LIMIT, 10);
    assert.match(items[0].namesText ?? '', /and 15 more/, 'past the title tooltip limit the tooltip summarizes the rest');
    assert.equal((items[0].namesText ?? '').includes('Name 9'), true);
    assert.equal((items[0].namesText ?? '').includes('Name 10'), false, 'truncated tail names are not emitted unbounded');
});

test('empty-unconfigured board: hides inert reading switches and shows one compact hover-title hint instead of counts', () => {
    const providers = [
        { providerId: 'n1', displayName: 'NoCred', status: 'no-credential', windows: [], fetchedAtMs: NOW },
        { providerId: 'n2', displayName: 'NoApi', status: 'no-api', windows: [], fetchedAtMs: NOW },
    ];
    const enHtml = openPanel(providers);
    assert.match(enHtml, /No quota rows yet; hover the panel title for unconfigured providers/);
    assert.match(enHtml, /Refresh/, 'refresh remains available');
    assert.equal(enHtml.includes('class="quota-board__mode-group"'), false, 'usage/full switches are hidden when there are no rows');
    assert.equal(enHtml.includes('provider(s) without a credential'), false, 'red-box count lines stay out of the body');
    assert.equal(enHtml.includes('provider(s) without a quota API'), false);

    const zhHtml = openPanel(providers, { state: { locale: 'zh' } });
    assert.match(zhHtml, /暂无可展示的额度行，悬停标题查看未配置供应商/);
    assert.equal(zhHtml.includes('1 个供应商无凭据'), false);

    const normalHtml = openPanel([{ providerId: 'ok', displayName: 'Ok', status: 'ok', windows: [rateWindow('week', 10)], fetchedAtMs: NOW }]);
    assert.match(normalHtml, /class="quota-board__mode-group"/, 'reading switches stay when rows exist');
    assert.equal(normalHtml.includes('No quota rows yet'), false);
});

test('locale: zh renders the switches and controls in body and summary items in Chinese', () => {
    const providers = [
        { providerId: 'a', displayName: '甲', status: 'ok', windows: [rateWindow('week', 10), rateWindow('5h', 30)], fetchedAtMs: NOW },
        { providerId: 'b', displayName: '乙', status: 'no-credential', credentialKind: 'none', windows: [], fetchedAtMs: NOW },
    ];
    const html = openPanel(providers, { state: { locale: 'zh' } });
    assert.match(html, />用量</, 'the zh button reads 用量');
    assert.match(html, />刷新</);
    assert.equal(html.includes('1 个供应商无凭据'), false, 'zh body no longer prints the credential summary line');
    assert.deepEqual(summaryItems(providers, 'zh'), [{ countText: '1 个供应商无凭据', namesText: '乙' }]);
});

test('folding scope: a FAILING provider must stay on the panel with its reason', () => {
    const html = openPanel([
        {
            providerId: 'broken',
            displayName: 'Broken Provider',
            status: 'error',
            credentialKind: 'env',
            error: 'HTTP 401: bad key',
            windows: [],
            fetchedAtMs: NOW,
        },
    ]);
    assert.match(html, /data-provider="broken"/, 'a failing provider must not be folded away');
    assert.match(html, /Broken Provider/);
    assert.match(html, /HTTP 401: bad key/);
    assert.equal(/without a credential/.test(html), false);
    assert.equal(/without a quota API/.test(html), false);
});

test('folding scope: a failing provider next to placeholders is listed while they fold', () => {
    const providers = [
        { providerId: 'ok1', displayName: 'Alpha', status: 'ok', windows: [rateWindow('week', 10)], fetchedAtMs: NOW },
        { providerId: 'broken', displayName: 'Broken', status: 'error', error: 'HTTP 500: upstream', windows: [], fetchedAtMs: NOW },
        { providerId: 'nocred', displayName: 'NoCred', status: 'no-credential', credentialKind: 'none', windows: [], fetchedAtMs: NOW },
        { providerId: 'noapi', displayName: 'NoApi', status: 'no-api', windows: [], fetchedAtMs: NOW },
    ];
    const html = openPanel(providers);
    assert.match(html, /data-provider="ok1"/);
    assert.match(html, /data-provider="broken"/);
    assert.match(html, /HTTP 500: upstream/);
    assert.equal(/data-provider="nocred"/.test(html), false);
    assert.equal(/data-provider="noapi"/.test(html), false);
    assert.equal(html.includes('provider(s) without a credential'), false);
    assert.equal(html.includes('provider(s) without a quota API'), false);
    assert.deepEqual(summaryItems(providers), [
        { countText: '1 provider(s) without a credential', namesText: 'NoCred' },
        { countText: '1 provider(s) without a quota API', namesText: 'NoApi' },
    ]);
});

// ── 标题「额度面板」+ GitHub 图标 + 标题悬停汇总 tooltip ──────────────────────

test('title summary items: skip ok/error rows, keep count-only when names are blank, empty when nothing folded', () => {
    assert.deepEqual(summaryItems([
        { providerId: 'ok', displayName: 'Ok', status: 'ok', windows: [], fetchedAtMs: NOW },
        { providerId: 'err', displayName: 'Err', status: 'error', windows: [], fetchedAtMs: NOW },
    ]), []);
    assert.deepEqual(summaryItems([
        { providerId: 'api', displayName: 'NoApi', status: 'no-api', windows: [], fetchedAtMs: NOW },
        { providerId: 'cred', displayName: 'NoCred', status: 'no-credential', windows: [], fetchedAtMs: NOW },
    ], 'zh'), [
        { countText: '1 个供应商无凭据', namesText: 'NoCred' },
        { countText: '1 个供应商没有额度接口', namesText: 'NoApi' },
    ], 'credential group comes first even if providers arrive in another order');
    assert.deepEqual(summaryItems([
        { providerId: 'blank', displayName: '   ', status: 'no-api', windows: [], fetchedAtMs: NOW },
    ]), [{ countText: '1 provider(s) without a quota API' }], 'empty names omit namesText instead of emitting an empty key');
});

test('title summary tooltip content: renders red-box count lines verbatim, escapes names, uses no notice rows', () => {
    const items = [
        { countText: '7 个供应商无凭据', namesText: '甲、乙' },
        { countText: '33 个供应商没有额度接口', namesText: '<b>丙</b>' },
    ];
    const html = render(createElement(TitleSummaryTooltipContent, { items }));
    assert.match(html, />7 个供应商无凭据</);
    assert.match(html, />33 个供应商没有额度接口</);
    assert.match(html, /&lt;b&gt;丙&lt;\/b&gt;/);
    assert.equal(html.includes('<b>丙</b>'), false);
    assert.equal(html.includes('quota-board__notice'), false);
    assert.equal(html.includes('title='), false);
    assert.equal(html.includes('style='), false);
});

test('title GitHub link: text-sized svg points at the plugin repository with safe new-tab attributes', () => {
    const html = render(createElement(TitleGithubLink, { label: '在 GitHub 查看 dsh-quota-board' }));
    assert.match(html, /^<a /);
    assert.match(html, /href="https:\/\/github\.com\/lightrabbit\/dsh-quota-board"/);
    assert.equal(GITHUB_REPO_URL, 'https://github.com/lightrabbit/dsh-quota-board');
    assert.match(html, /target="_blank"/);
    assert.match(html, /rel="noopener noreferrer"/);
    assert.match(html, /aria-label="在 GitHub 查看 dsh-quota-board"/);
    assert.match(html, /<svg[^>]*class="quota-board__github-icon"[^>]*width="12"[^>]*height="12"/);
    assert.match(html, /viewBox="0 0 24 24"/, 'original full 24x24 GitHub mark viewBox restored');
    assert.equal((html.match(/<path\b/g) ?? []).length, 1, 'single silhouette path');
    assert.match(
        html,
        /d="M12 \.297c-6\.63 0-12 5\.373-12 12 [^"]*C20\.565 22\.092 24 17\.592 24 12\.297c0-6\.627-5\.373-12-12-12"/,
        'original full circle-background + cutout-cat mark path, not the cropped cat-only silhouette',
    );
    assert.equal(html.includes('1.76 4.84'), false, 'cropped cat-only viewBox removed');
    assert.match(html, /aria-hidden="true"/);
    assert.equal(html.includes('title='), false, 'link must never carry native title tooltip so custom tooltip is the sole hover tip');
});

test('github link custom tooltip content: label line plus settings-hide guidance line, escapes HTML and omits empty hint', () => {
    const label = '在 GitHub 查看 dsh-quota-board';
    const hint = createTranslator('zh')('section.githubHideHint');
    assert.equal(hint, '可在「插件 → 额度面板」设置中关闭此图标');
    assert.equal(createTranslator('en')('section.githubHideHint'), 'You can turn this icon off in Plugins → Quota panel settings');

    const html = render(createElement(GithubLinkTooltipContent, { label, hint }));
    assert.match(html, /^<div class="quota-board__github-tooltip-content">/);
    assert.match(html, /<div class="quota-board__github-tooltip-label">在 GitHub 查看 dsh-quota-board<\/div>/);
    assert.match(html, /<div class="quota-board__github-tooltip-hint">可在「插件 → 额度面板」设置中关闭此图标<\/div>/);
    assert.ok(html.indexOf('quota-board__github-tooltip-label') < html.indexOf('quota-board__github-tooltip-hint'), 'label line precedes guidance hint line');
    assert.equal(html.includes('title='), false);
    assert.equal(html.includes('style='), false);

    const noHint = render(createElement(GithubLinkTooltipContent, { label }));
    assert.match(noHint, /quota-board__github-tooltip-label/);
    assert.equal(noHint.includes('quota-board__github-tooltip-hint'), false, 'missing hint omits hint row');
    const emptyHint = render(createElement(GithubLinkTooltipContent, { label, hint: '' }));
    assert.equal(emptyHint.includes('quota-board__github-tooltip-hint'), false, 'empty hint omits hint row');

    const escaped = render(createElement(GithubLinkTooltipContent, { label: '<b>链接</b>', hint: '<script>alert(1)</script>' }));
    assert.equal(escaped.includes('<b>'), false);
    assert.equal(escaped.includes('<script>'), false);
    assert.match(escaped, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('title extras: renders no inline DOM into the section slot (portals only), so empty-section hiding is untouched', () => {
    const html = render(createElement(SectionTitleExtras, {
        githubLabel: 'GitHub',
        items: [{ countText: '1 个供应商无凭据', namesText: '乙' }],
    }));
    assert.equal(html, '');
    assert.equal(createTranslator('zh')('section.title'), '额度面板');
    assert.equal(createTranslator('en')('section.title'), 'Quota panel');
    assert.equal(createTranslator('zh')('section.githubLink') !== 'section.githubLink', true);
    assert.equal(createTranslator('en')('section.githubLink') !== 'section.githubLink', true);
});

test('last window bar marker: only the final window carries the divider-alignment modifier', () => {
    const multi = block(provider([rateWindow('5h', 12), rateWindow('week', 34)]));
    const bars = [...multi.matchAll(/<div class="(quota-board__bar(?: quota-board__bar--last)?)"/g)].map(match => match[1]);
    assert.deepEqual(bars, ['quota-board__bar', 'quota-board__bar quota-board__bar--last']);

    const rateThenBalance = block(provider([
        rateWindow('5h', 12),
        { id: 'balance', label: 'balance', kind: 'balance', remaining: 5, currency: 'USD' },
    ]));
    const lastBars = [...rateThenBalance.matchAll(/class="(quota-board__bar(?: quota-board__bar--last)?)"/g)].map(match => match[1]);
    assert.deepEqual(lastBars, ['quota-board__bar'], 'non-last rate bar keeps the normal 4px gap before the following balance row');

    const withPricing = block(provider([rateWindow('week', 12)], {
        pricing: [{ model: 'm', inputPer1M: 1, outputPer1M: 2, unit: 'USD' }],
    }));
    assert.match(withPricing, /class="quota-board__bar" role="progressbar"/, 'bar before pricing list keeps normal margin and is not block-tail aligned');

    const withMultipliers = block(provider([rateWindow('week', 12)], {
        rateMultipliers: [{ model: 'm', rate: 1.2 }],
    }));
    assert.match(withMultipliers, /class="quota-board__bar" role="progressbar"/, 'bar before multiplier list keeps normal margin');

    const blockedLast = block(provider([rateWindow('week', 100, { blocked: true })]));
    assert.match(blockedLast, /class="quota-board__bar" role="progressbar"/, 'blocked window shows error text below bar so bar is not the visual tail');
});

test('spacing and title extras stylesheet: uniform 2px block rhythm, zero trailing margins and theme tokens are locked', () => {
    assert.match(PANEL_CSS, /\.quota-board__provider\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/s, 'provider is a flex column so block bottoms are deterministic');
    const siblingRule = /\.quota-board__provider \+ \.quota-board__provider\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '';
    assert.match(siblingRule, /margin-top:\s*2px;/);
    assert.equal(/border-top|padding-top/.test(siblingRule), false, 'no internal provider hairline or extra padding competing with section dividers');
    assert.match(PANEL_CSS, /\.quota-board__bar--last\s*\{\s*margin-bottom:\s*0;\s*\}/s);
    assert.match(PANEL_CSS, /\.quota-board__provider-body > :last-child\s*\{[^}]*margin-bottom:\s*0;/s);
    assert.match(PANEL_CSS, /\.quota-board__provider-body > \.quota-board__rates:last-child \.quota-board__pricing\s*\{[^}]*margin-bottom:\s*0;/s);
    assert.match(PANEL_CSS, /\.quota-board__github-link\s*\{[^}]*z-index:\s*2;[^}]*color:\s*var\(--dsw-alias-label-tertiary\);/s);
    assert.match(PANEL_CSS, /\.quota-board__github-icon\s*\{[^}]*width:\s*12px;[^}]*height:\s*12px;/s, 'icon stays 12x12 matching title font size');
    assert.equal(/\.quota-board__github-icon\s*\{[^}]*\btop\s*:/s.test(PANEL_CSS), false, 'no hardcoded vertical offset on icon');
    assert.match(PANEL_CSS, /\.quota-board__title-tooltip\s*\{[^}]*pointer-events:\s*none;/s);
    assert.match(PANEL_CSS, /\.quota-board__title-tooltip-names\s*\{[^}]*color:\s*var\(--dsw-alias-label-secondary\);/s, 'secondary label color keeps >=4.5:1 contrast in light theme');
    assert.match(PANEL_CSS, /\.quota-board__github-tooltip\s*\{[^}]*max-width:\s*min\(280px/s);
    assert.match(PANEL_CSS, /\.quota-board__github-tooltip-label\s*\{[^}]*color:\s*var\(--dsw-alias-label-primary\);/s);
    assert.match(PANEL_CSS, /\.quota-board__github-tooltip-hint\s*\{[^}]*color:\s*var\(--dsw-alias-label-secondary\);/s, 'hint uses secondary label color, distinct from primary label line');
    assert.match(PANEL_CSS, /\.quota-board__github-link::before\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*-4px -4px -4px -1px;/s);
    assert.match(PANEL_CSS, /\.quota-board__provider-error\s*\{[^}]*display:\s*block;/s);
    assert.match(PANEL_CSS, /\.quota-board__row > \.quota-board__provider-error\s*\{[^}]*margin-bottom:\s*0;/s);
});

test('percent custom tooltip trigger: no native title, keeps exact row classes/data marks and trailing adjacency', () => {
    const withTip = render(createElement(PercentTooltip, {
        text: '窗口已用 16%，配速线在 86%。 · 完整口径剩余 84%，配速口径剩余 81.4%',
        overPace: true,
        view: 'used+full',
    }, '16%'));
    assert.equal(withTip, '<span class="quota-board__row-percent" data-over-pace="true" data-view="used+full" tabindex="0">16%</span>');
    assert.equal(withTip.includes('title='), false, 'trigger must never carry browser-native title');
    assert.equal(withTip.includes('role="tooltip"'), false);
    assert.equal(withTip.includes('窗口已用'), false, 'closed tooltip text stays out of the row markup');

    const noTip = render(createElement(PercentTooltip, { text: undefined, overPace: false, view: 'left+pace' }, '—'));
    assert.equal(noTip, '<span class="quota-board__row-percent" data-over-pace="false" data-view="left+pace">—</span>');

    const rowHtml = block(provider([rateWindow('week', 16)]));
    assert.match(rowHtml, /data-row-part="trailing"><span class="quota-board__row-percent" data-over-pace="false" data-view="used\+full" tabindex="0">16%<\/span>/);
});

test('percent custom tooltip content: splits on middle dot into lines and escapes HTML with no styles', () => {
    const html = render(createElement(PercentTooltipContent, {
        text: '窗口已用 16%，配速线在 86%。 · 完整口径剩余 84%，配速口径剩余 81.4% · <script>alert(1)</script>',
    }));
    const lines = [...html.matchAll(/<div class="quota-board__row-tooltip-line">([\s\S]*?)<\/div>/g)].map(match => match[1]);
    assert.deepEqual(lines, [
        '窗口已用 16%，配速线在 86%。',
        '完整口径剩余 84%，配速口径剩余 81.4%',
        '&lt;script&gt;alert(1)&lt;/script&gt;',
    ]);
    assert.equal(html.includes('<script'), false);
    assert.equal(html.includes('style='), false);
    assert.equal(html.includes('title='), false);
});

test('compiled percent tooltip and QuotaRow wiring: Floating UI portal/tooltip, capture Escape, no native title prop', () => {
    const percentJs = readFileSync(new URL('../dist-test/client/PercentTooltip.js', import.meta.url), 'utf8');
    for (const primitive of ['FloatingPortal', 'autoUpdate', 'offset', 'flip', 'shift', 'size', 'useHover', 'useFocus', 'useDismiss', 'useRole', 'safePolygon']) {
        assert.match(percentJs, new RegExp(`\\b${primitive}\\b`), `${primitive} wired into PercentTooltip`);
    }
    assert.match(percentJs, /role:\s*['"]tooltip['"]/);
    assert.match(percentJs, /escapeKey:\s*false/, 'Floating UI Escape disabled so custom capture Escape owns layering');
    assert.match(percentJs, /window\.addEventListener\(['"]keydown['"], onKeyDown, true\)/);
    assert.match(percentJs, /window\.removeEventListener\(['"]keydown['"], onKeyDown, true\)/);
    assert.match(percentJs, /event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*setOpen\(false\);/);
    assert.match(percentJs, /crossAxis: false/);
    assert.equal(/\btitle\s*:/.test(percentJs), false, 'no native title property emitted anywhere in PercentTooltip');
    assert.equal(percentJs.includes('dangerouslySetInnerHTML'), false);
    assert.equal(percentJs.includes('innerHTML'), false);

    const rowJs = readFileSync(new URL('../dist-test/client/QuotaRow.js', import.meta.url), 'utf8');
    assert.match(rowJs, /_jsx\(PercentTooltip, \{\s*text: tooltipText\b/, 'QuotaRow passes computed row tooltip text to PercentTooltip');
    assert.equal(rowJs.includes('title: tooltipText'), false, 'QuotaRow never passes tooltip text to native title');

    assert.match(PANEL_CSS, /\.quota-board__row-tooltip\s*\{[^}]*max-width:\s*min\(280px, calc\(100vw - 16px\)\);/s);
    assert.match(PANEL_CSS, /\.quota-board__row-percent\[tabindex="0"\]\s*\{[^}]*cursor:\s*help;/s);
});

test('compiled title extras and panel wiring: portals, clean listeners, and summaries removed from panel body', () => {
    const extrasJs = readFileSync(new URL('../dist-test/client/SectionTitleExtras.js', import.meta.url), 'utf8');
    for (const required of [
        'createPortal',
        'FloatingPortal',
        'autoUpdate',
        'offset',
        'flip',
        'shift',
        'data-session-panel-section',
        'data-section-collapse',
        'addEventListener',
        'removeEventListener',
        'cancelAnimationFrame',
        'noopener noreferrer',
    ]) {
        assert.ok(extrasJs.includes(required), `compiled SectionTitleExtras must wire ${required}`);
    }
    assert.match(extrasJs, /role: "tooltip"/);
    assert.match(extrasJs, /crossAxis: false/, 'cross-axis flip must not throw the tooltip out over the chat transcript');
    assert.match(extrasJs, /\bsize\(\{/, 'size middleware bounds tooltip width and height');
    assert.match(extrasJs, /window\.addEventListener\(['"]keydown['"], onKeyDown, true\)/, 'Escape listener runs in window capture phase so overlay panel dismissal yields');
    assert.match(extrasJs, /window\.removeEventListener\(['"]keydown['"], onKeyDown, true\)/, 'capture listener removed with matching capture flag');
    assert.match(extrasJs, /window\.addEventListener\(['"]keydown['"], onLinkKeyDown, true\)/, 'github link tooltip Escape also runs in window capture phase');
    assert.match(extrasJs, /window\.removeEventListener\(['"]keydown['"], onLinkKeyDown, true\)/, 'github link tooltip capture listener removed with matching flag');
    assert.match(extrasJs, /event\.defaultPrevented \|\| event\.isComposing/, 'already-handled or IME-composing Escape is left alone');
    assert.match(extrasJs, /event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*setOpen\(false\);/, 'Escape consumes the event before host overlay dismissal sees it');
    assert.equal(extrasJs.includes('dangerouslySetInnerHTML'), false);
    assert.equal(extrasJs.includes('innerHTML'), false);
    assert.equal(extrasJs.includes('setAttribute'), false, 'never mutates host DOM attributes');
    assert.equal(extrasJs.includes('classList.'), false, 'never mutates host DOM classes');
    assert.match(extrasJs, /showGithubLink = true/, 'showGithubLink defaults to visible');
    assert.match(extrasJs, /targets !== null && showGithubLink \?/, 'github portal is gated by showGithubLink so hiding removes only the link');
    assert.match(extrasJs, /createPortal\(_jsx\(TitleGithubLink, \{ label: githubLabel, hint: githubHint \}\), targets\.heading\)/, 'github portal passes hint guidance text to TitleGithubLink');
    assert.equal(/className: "quota-board__github-link"[^}]*\btitle\s*:/.test(extrasJs), false, 'never pass native title prop to github <a>');
    for (const primitive of ['useHover', 'useFocus', 'useDismiss', 'useRole', 'safePolygon']) {
        assert.match(extrasJs, new RegExp(`\\b${primitive}\\b`), `${primitive} wired into github link custom tooltip`);
    }
    assert.ok(extrasJs.includes('className: "quota-board__badge-tooltip quota-board__github-tooltip"'), 'github link uses custom themed tooltip surface');

    const panelJs = readFileSync(new URL('../dist-test/client/QuotaPanel.js', import.meta.url), 'utf8');
    assert.match(panelJs, /githubLabel: t\(['"]section\.githubLink['"]\)/);
    assert.match(panelJs, /githubHint: t\(['"]section\.githubHideHint['"]\)/, 'QuotaPanel passes localized settings-hide hint to github icon tooltip');
    assert.match(panelJs, /showGithubLink = true/, 'QuotaPanel defaults showGithubLink to visible');
    assert.match(panelJs, /showGithubLink: showGithubLink/, 'QuotaPanel forwards showGithubLink prop to SectionTitleExtras');
    assert.equal(panelJs.includes('panel.noCredentialCount'), false, 'credential count summary moved out of QuotaPanel body');
    assert.equal(panelJs.includes('panel.noApiCount'), false, 'no-API count summary moved out of QuotaPanel body');
});

test('v0.2.2: a qwenwork block lists multipliers in their own titled block (not as prices)', () => {
    const html = block(provider([], {
        providerId: 'qwenwork',
        displayName: 'QwenWork',
        rateMultipliers: [
            { model: '高级', rate: 1 },
            { model: '闪速', rate: 0.1 },
            { model: '体验', rate: 0 },
        ],
    }));
    assert.match(html, /quota-board__rates/);
    assert.match(html, /Model multipliers/);
    assert.match(html, /高级/);
    assert.match(html, /×1\.00/);
    assert.match(html, /×0\.10/);
    assert.match(html, /免费|free/, 'a zero multiplier reads as free, not ×0.00');
    assert.equal(/\d+ \/ \d+ USD/.test(html), false, 'no per-token price rows');
});

test('v0.2.2: multiplier rows are capped at six with the truncation stated', () => {
    const many = Array.from({ length: 10 }, (_unused, index) => ({ model: `m${String(index)}`, rate: 0.1 * (index + 1) }));
    const html = block(provider([], { providerId: 'qwenwork', displayName: 'QwenWork', rateMultipliers: many }));
    assert.equal(html.match(/quota-board__pricing-model/g)?.length, 6);
    assert.match(html, /showing first 6 of 10 models/);
});

test('v0.2.2: a provider with prices AND multipliers renders two separate blocks', () => {
    const html = block(provider([], {
        providerId: 'acme',
        displayName: 'Acme',
        pricing: [{ model: 'text-model-a', inputPer1M: 0.5, outputPer1M: 2, unit: 'USD' }],
        rateMultipliers: [{ model: '高级', rate: 1 }],
    }));
    const pricingAt = html.indexOf('quota-board__pricing');
    const ratesAt = html.indexOf('quota-board__rates');
    assert.ok(pricingAt > 0 && ratesAt > 0, 'both blocks present');
    assert.ok(pricingAt < ratesAt, 'prices first, multipliers after their own title');
});

// ── 两个独立开关：轴（用量/剩余）× 口径（完整/配速） ────────
const READING = (axis, scale) => ({ mode: { axis, scale } });
const STORED = (axis, scale) => seededStorage({
    'dsh-quota-board.display-mode.v1': JSON.stringify({ axis, scale }),
});

const FOUR = [
    ['used', 'full'],
    ['left', 'full'],
    ['used', 'pace'],
    ['left', 'pace'],
];

test('2×2: the pace scale draws NO marker on EITHER axis', () => {
    for (const axis of ['used', 'left']) {
        const html = block(provider([rateWindow('week', 25)]), READING(axis, 'pace'));
        assert.equal(html.includes('data-testid="pace-marker"'), false, `${axis}+pace must draw no marker`);
        assert.match(html, new RegExp(`data-view="${axis}\\+pace"`));
    }
    for (const axis of ['used', 'left']) {
        const html = block(provider([rateWindow('week', 25)]), READING(axis, 'full'));
        assert.match(html, /data-testid="pace-marker"/, `${axis}+full draws the marker`);
    }
});

test('2×2: the four combinations give the four expected fills (hand-computed)', () => {
    const window = rateWindow('week', 25);
    const fillOf = (axis, scale) => {
        const html = block(provider([window]), READING(axis, scale));
        return Number(/width:([\d.]+)%/.exec(html)?.[1]);
    };
    assert.equal(fillOf('used', 'full'), 25, 'used+full = consumed quota');
    assert.equal(fillOf('left', 'full'), 75, 'left+full = remaining quota');
    assert.ok(Math.abs(fillOf('used', 'pace') - 58.33) < 0.02, `used+pace got ${String(fillOf('used', 'pace'))}`);
    assert.ok(Math.abs(fillOf('left', 'pace') - 41.67) < 0.02, `left+pace got ${String(fillOf('left', 'pace'))}`);
});

test('2×2: the two pace readings are exact mirrors (they sum to 100%)', () => {
    const window = rateWindow('week', 25);
    const fillOf = (axis, scale) => Number(
        /width:([\d.]+)%/.exec(block(provider([window]), READING(axis, scale)))?.[1],
    );
    const spent = fillOf('used', 'pace');
    const remaining = fillOf('left', 'pace');
    assert.ok(Math.abs(spent + remaining - 100) < 0.05, `expected 100, got ${String(spent + remaining)}`);
});

test('2×2: a window without a pace line falls back to the full scale on BOTH axes', () => {
    const noReset = { id: 'week', label: 'week', kind: 'rate', usedPercent: 40 };
    const usedFallback = block(provider([noReset]), READING('used', 'pace'));
    assert.match(usedFallback, /width:40%/);
    assert.equal(usedFallback.includes('data-testid="pace-marker"'), false);
    assert.match(rowPercentTooltipText(noReset, NOW, createTranslator('en'), READING('used', 'pace'), 'p') ?? '', /No pace line for this window; showing the full-remaining view\./);

    const leftFallback = block(provider([noReset]), READING('left', 'pace'));
    assert.match(leftFallback, /width:60%/);
    assert.equal(leftFallback.includes('data-testid="pace-marker"'), false);
});

test('2×2 switches: each button reports and shows its own state across all four readings', () => {
    for (const [axis, scale] of FOUR) {
        const html = openPanel(
            [{ providerId: 'p', displayName: 'P', status: 'ok', windows: [], fetchedAtMs: NOW }],
            { storage: STORED(axis, scale) },
        );
        const buttons = [...html.matchAll(/<button[^>]*class="quota-board__mode-toggle"[^>]*>/g)].map(m => m[0]);
        const axisButton = buttons.find(tag => tag.includes('data-switch="axis"'));
        const scaleButton = buttons.find(tag => tag.includes('data-switch="scale"'));
        assert.match(axisButton, new RegExp(`data-value="${axis}"`), `${axis}+${scale}: axis button state`);
        assert.match(scaleButton, new RegExp(`data-value="${scale}"`), `${axis}+${scale}: scale button state`);
        assert.equal(
            axisButton.includes('data-active="true"'),
            axis === 'left',
            `${axis}+${scale}: axis active iff left`,
        );
        assert.equal(
            scaleButton.includes('data-active="true"'),
            scale === 'pace',
            `${axis}+${scale}: scale active iff pace`,
        );
    }
});

test('2×2 switches: the rows follow the switches (there is no ring left to disagree)', () => {
    const snapshot = [{
        providerId: 'kimi-coding',
        displayName: 'Kimi',
        status: 'ok',
        windows: [rateWindow('week', 25)],
        fetchedAtMs: NOW,
    }];
    const usedRow = openPanel(snapshot, { storage: STORED('used', 'full') });
    const leftRow = openPanel(snapshot, { storage: STORED('left', 'full') });
    assert.match(usedRow, /data-view="used\+full"/);
    assert.match(leftRow, /data-view="left\+full"/);
    assert.match(usedRow, /width:25%/);
    assert.match(leftRow, /width:75%/);
});

// ── 紧凑限额行：单行布局 + 全局重置时间开关 ─────────

const LOCAL_NOW = new Date(2026, 11, 20, 12, 37).getTime(); // 2026-12-20 12:37 本地时间
const LOCAL_RESET = new Date(2026, 11, 23, 0, 37).getTime(); // 2026-12-23（周三）00:37 本地时间：2 天 12 小时后

/** 从 HTML 中提取 <button class="quota-board__reset">…</button> 片段。 */
function resetButtons(html) {
    return [...html.matchAll(/<button[^>]*class="quota-board__reset"[^>]*>[\s\S]*?<\/button>/g)].map(match => match[0]);
}

/** 对纯 React 元素树做深度优先搜索（QuotaRow 不调用任何 hooks）。 */
function findResetButtonElement(node) {
    if (node === null || typeof node !== 'object') return undefined;
    if (Array.isArray(node)) {
        for (const child of node) {
            const found = findResetButtonElement(child);
            if (found !== undefined) return found;
        }
        return undefined;
    }
    if (node.type === 'button' && node.props?.className === 'quota-board__reset') return node;
    return findResetButtonElement(node.props?.children);
}

test('formatResetShort: compact MM/DD HH:mm without weekday; invalid instants are undefined', () => {
    assert.equal(formatResetShort(LOCAL_RESET), '12/23 00:37');
    assert.equal(formatResetShort(new Date(2026, 0, 5, 9, 7).getTime()), '01/05 09:07');
    assert.equal(formatResetShort(undefined), undefined);
    assert.equal(formatResetShort(Number.NaN), undefined);
    assert.equal(formatResetShort(Number.POSITIVE_INFINITY), undefined);
    assert.equal(formatResetShort(1e20), undefined, 'finite but beyond Date range is also invalid');
});

test('compact row: rate row puts label, native reset button and trailing percent on one line', () => {
    const window = rateWindow('week', 25, { resetAtMs: LOCAL_RESET, blocked: true });
    const zhAbs = render(createElement(QuotaRow, {
        window,
        providerId: 'p',
        nowMs: LOCAL_NOW,
        t: createTranslator('zh'),
        locale: 'zh',
        mode: DEFAULT_MODE,
        onToggleResetTimeMode: () => undefined,
    }));
    // 即使省略该 prop，resetTimeMode 默认也是 absolute。
    assert.equal(resetButtons(zhAbs).length, 1);
    assert.match(zhAbs, /data-kind="rate"/);
    assert.equal(zhAbs.includes('data-row-part="lines"'), false);
    assert.equal(zhAbs.includes('data-row-part="detail"'), false);
    const fullZh = formatReset(LOCAL_RESET, 'zh');
    assert.match(fullZh, /周/, 'full formatReset still carries weekday');
    assert.ok(resetButtons(zhAbs)[0].includes('title="' + fullZh + '"'), 'absolute title is the full absolute time with weekday');
    assert.match(zhAbs, />12\/23 00:37 重置</);
    assert.match(zhAbs, /data-row-part="trailing"><span class="quota-board__row-percent"/);
    assert.match(zhAbs, /role="progressbar"/);
    assert.match(zhAbs, /aria-valuenow="25"/);
    assert.match(zhAbs, /data-testid="pace-marker"/);
    assert.match(zhAbs, /窗口已用尽/, 'blocked/exhausted note stays');

    const zhRel = block(provider([window]), { nowMs: LOCAL_NOW, resetTimeMode: 'relative', t: createTranslator('zh'), locale: 'zh' });
    assert.match(zhRel, />2 天 12 小时后重置</);
    assert.ok(resetButtons(zhRel)[0].includes('title="' + fullZh + '"'), 'relative title ALSO carries full absolute time');

    const enRel = render(createElement(QuotaRow, {
        window,
        providerId: 'p',
        nowMs: LOCAL_NOW,
        t: createTranslator('en'),
        locale: 'en',
        mode: DEFAULT_MODE,
        resetTimeMode: 'relative',
        onToggleResetTimeMode: () => undefined,
    }));
    assert.match(enRel, />resets in 2 days 12 hours</);
    assert.ok(resetButtons(enRel)[0].includes('title="' + formatReset(LOCAL_RESET, 'en') + '"'));
    assert.match(resetButtons(enRel)[0], /title="[^"]*(Wed|Thu)/, 'English full absolute title includes weekday');
});

test('compact row: reset button is native, keyboard-focusable and calls the global toggle handler', () => {
    let clicks = 0;
    const props = {
        window: rateWindow('week', 25, { resetAtMs: LOCAL_RESET }),
        providerId: 'p',
        nowMs: LOCAL_NOW,
        t: createTranslator('zh'),
        locale: 'zh',
        mode: DEFAULT_MODE,
        resetTimeMode: 'absolute',
        onToggleResetTimeMode: () => { clicks += 1; },
    };
    const button = findResetButtonElement(QuotaRow(props));
    assert.ok(button !== undefined, 'reset is rendered as a <button> element');
    assert.equal(button.type, 'button');
    assert.equal(button.props.type, 'button', 'type="button" never submits an enclosing form');
    assert.equal(button.props.tabIndex, undefined, 'native tab order (no positive tabIndex)');
    assert.equal(button.props.disabled, undefined, 'not disabled');
    assert.equal(typeof button.props.onClick, 'function', 'Enter/Space on a native button fire click');
    button.props.onClick();
    assert.equal(clicks, 1, 'clicking invokes the board-level toggle callback once');
});

test('compact row: missing or invalid resetAtMs stays plain noReset text in BOTH modes (never a button)', () => {
    for (const resetAtMs of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
        for (const resetTimeMode of ['absolute', 'relative']) {
            const html = render(createElement(QuotaRow, {
                window: rateWindow('5h', 10, { resetAtMs }),
                providerId: 'p',
                nowMs: LOCAL_NOW,
                t: createTranslator('zh'),
                locale: 'zh',
                mode: DEFAULT_MODE,
                resetTimeMode,
                onToggleResetTimeMode: () => undefined,
            }));
            assert.equal(resetButtons(html).length, 0, `no button for resetAtMs=${String(resetAtMs)} in ${resetTimeMode}`);
            assert.match(html, /<span class="quota-board__reset quota-board__reset--static">无重置<\/span>/);
            assert.equal(html.includes('后重置'), false, 'no fake countdown for missing reset');
        }
    }
});

test('compact row CSS (narrow sidebar non-overflow structure): only reset text shrinks, exact spacing, unchanged font sizes', () => {
    assert.match(PANEL_CSS, /\.quota-board__row \.quota-board__window-label\s*\{[^}]*flex:\s*none/s);
    assert.match(PANEL_CSS, /\.quota-board__row-percent\s*\{[^}]*flex:\s*none/s);
    const resetRule = /\.quota-board__reset\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '';
    assert.match(resetRule, /flex:\s*0 1 auto/, 'reset text is the shrinkable flex item');
    assert.match(resetRule, /min-width:\s*0/, 'min-width:0 allows flex shrink below content width');
    assert.match(resetRule, /overflow:\s*hidden/);
    assert.match(resetRule, /text-overflow:\s*ellipsis/);
    assert.match(resetRule, /white-space:\s*nowrap/);
    // 重置文本没有会造成横向溢出的固定宽度/max-width 下限。
    assert.equal(/width\s*:/.test(resetRule.replace(/min-width\s*:/g, '')), false, 'no fixed width on reset text');
    assert.equal(PANEL_CSS.includes('@container'), false, 'v1 uses short format, no container queries');

    // 必需间距的紧凑化。
    assert.match(PANEL_CSS, /\.quota-board__bar\s*\{[^}]*margin:\s*0 6px 4px 30px;/s);
    assert.match(PANEL_CSS, /\.quota-board__provider \+ \.quota-board__provider\s*\{\s*margin-top:\s*2px;/s);

    // 字号：同样的 xs-13 分栏、七个 xxs-12 块（原有五个加
    // 紧凑徽标及其 tooltip）；caret 改用官方 14px SVG 后只剩 monogram 的 9px 原始 font-size 规则。
    assert.deepEqual(PANEL_CSS.match(/font-size:\s*[^;]+;/g), ['font-size: 9px;']);
    assert.equal((PANEL_CSS.match(/font:\s*var\(--dsw-font-xs-13\)/g) ?? []).length, 1);
    assert.equal((PANEL_CSS.match(/font:\s*var\(--dsw-font-xxs-12\)/g) ?? []).length, 7);
    // 顶部控件与底部提示保持原有的精确尺寸。
    assert.match(PANEL_CSS, /\.quota-board__meta\s*\{[^}]*min-height:\s*28px;\s*padding:\s*0 6px;/s);
    assert.match(PANEL_CSS, /\.quota-board__notice\s*\{[^}]*margin:\s*2px 6px 4px;/s);
});

test('compact panel: global mode reaches EVERY row, restores from storage and survives a simulated toggle', () => {
    // QuotaPanel 的 nowMs 来自其自身真实的 10s 心跳（Date.now()），因此把
    // 相对倒计时偏移锚定到墙上时钟并加 +10s 余量，向下取整到整分钟会
    // 把这 10 秒余量舍去（不用 mock 定时器也能让期望值精确成立）。
    const wallNow = Date.now();
    const SHORT_H = 3_600_000;
    const SHORT_DAY = 86_400_000;
    const providers = [
        {
            providerId: 'kimi-coding',
            displayName: 'Kimi',
            status: 'ok',
            fetchedAtMs: wallNow,
            windows: [
                { id: '5h', label: '5h', kind: 'rate', usedPercent: 12, windowLengthMs: 5 * SHORT_H, resetAtMs: wallNow + 2 * SHORT_H + 5 * 60_000 + 10_000, windowStartMs: wallNow - 3 * SHORT_H },
                { id: 'week', label: 'week', kind: 'rate', usedPercent: 25, windowLengthMs: 7 * SHORT_DAY, resetAtMs: wallNow + 2 * SHORT_DAY + 12 * SHORT_H + 10_000, windowStartMs: wallNow - 4 * SHORT_DAY },
                { id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY', usedPercent: 40 },
            ],
        },
        {
            providerId: 'zai',
            displayName: 'GLM',
            status: 'ok',
            fetchedAtMs: wallNow,
            windows: [
                { id: '5h', label: '5h', kind: 'rate', usedPercent: 50, windowLengthMs: 5 * SHORT_H, resetAtMs: wallNow + 45 * 60_000 + 10_000, windowStartMs: wallNow - 3 * SHORT_H },
                { id: 'week', label: 'week', kind: 'rate', usedPercent: 5, windowLengthMs: 7 * SHORT_DAY, resetAtMs: wallNow + 2 * SHORT_DAY + 12 * SHORT_H + 10_000, windowStartMs: wallNow - 4 * SHORT_DAY },
            ],
        },
    ];
    const zhOverrides = { state: { locale: 'zh', phase: 'ready' } };

    // 1. 默认（空 storage）：所有供应商的每一行都是 absolute。
    const absStorage = seededStorage({});
    const absHtml = openPanel(providers, { ...zhOverrides, storage: absStorage });
    const absButtons = resetButtons(absHtml);
    assert.equal(absButtons.length, 4, 'four rate windows render four reset buttons');
    for (const button of absButtons) {
        assert.match(button, /data-reset-mode="absolute"/);
        assert.match(button, /重置</);
    }
    assert.match(absHtml, /\d{2}\/\d{2} \d{2}:\d{2} 重置</);
    assert.equal(absHtml.includes('后重置'), false, 'default absolute mode shows no countdowns');
    assert.match(absHtml, /data-kind="balance"/);
    assert.match(absHtml, /data-row-part="detail">40%/, 'balance branch keeps its detail line untouched');
    assert.match(absHtml, /¥66\.78/);

    // 2. 切换一次（与面板点击完全相同的纯翻转 + 持久化写入），
    //    再从 storage 挂载一个新的 QuotaPanel：每个限额行都恢复为 relative。
    writeStoredResetTimeMode(absStorage, flipResetTimeMode(readStoredResetTimeMode(absStorage)));
    assert.equal(absStorage.getItem(RESET_TIME_MODE_STORAGE_KEY), '"relative"');
    const relHtml = openPanel(providers, { ...zhOverrides, storage: absStorage });
    const relButtons = resetButtons(relHtml);
    assert.equal(relButtons.length, 4);
    for (const button of relButtons) {
        assert.match(button, /data-reset-mode="relative"/);
        assert.match(button, /后重置</);
        assert.match(button, /title="[^"]*周[^"]*"/, 'relative button title still has full weekday absolute time');
    }
    assert.equal(relButtons.some(b => /\d{2}\/\d{2} \d{2}:\d{2} 重置</.test(b)), false, 'no stale absolute row left behind');
    assert.match(relHtml, />2 小时 5 分钟后重置</);
    assert.match(relHtml, />45 分钟后重置</);
    assert.match(relHtml, />2 天 12 小时后重置</);

    // 3. 再切换回来，确认全新挂载后每一行都再次恢复 absolute。
    writeStoredResetTimeMode(absStorage, flipResetTimeMode(readStoredResetTimeMode(absStorage)));
    const backHtml = openPanel(providers, { ...zhOverrides, storage: absStorage });
    assert.equal(resetButtons(backHtml).filter(b => b.includes('data-reset-mode="absolute"')).length, 4);

    // 4. 直接播种 storage 与无效的存储值。
    const seededRel = openPanel(providers, { state: { locale: 'en' }, storage: seededStorage({ [RESET_TIME_MODE_STORAGE_KEY]: '"relative"' }) });
    assert.equal(resetButtons(seededRel).filter(b => b.includes('resets in ')).length, 4, 'en relative phrases restored on all rows');
    const invalid = openPanel(providers, { storage: seededStorage({ [RESET_TIME_MODE_STORAGE_KEY]: '"nonsense"' }) });
    assert.equal(resetButtons(invalid).filter(b => b.includes('data-reset-mode="absolute"')).length, 4, 'invalid storage falls back to absolute');
});

test('wiring guard: compiled Panel toggle persists and hands callback to Block, which hands it to every Row', () => {
    // SSR 在没有 DOM 时无法触发事件，因此锁定实际编译出的生产
    // 接线（而非手工调用的模拟）：一旦开关不再写入 storage，
    // 或两处回调透传任何一处断掉，这些断言就会变红。
    const panelJs = readFileSync(new URL('../dist-test/client/QuotaPanel.js', import.meta.url), 'utf8');
    const rowJs = readFileSync(new URL('../dist-test/client/QuotaRow.js', import.meta.url), 'utf8');

    // Panel 的开关：每次点击都翻转状态并把下一个模式持久化。
    assert.match(
        panelJs,
        /const toggleResetTimeMode = useCallback\(\(\) => \{\s*setResetTimeMode\(\(current\) => \{\s*const next = flipResetTimeMode\(current\);\s*writeStoredResetTimeMode\(storage, next\);\s*return next;\s*\}\);\s*\}, \[storage\]\)/,
        'toggleResetTimeMode must writeStoredResetTimeMode(storage, next)',
    );
    // Panel → ProviderBlock：共享的回调本身被向下传递。
    assert.match(
        panelJs,
        /_jsx\(ProviderBlock, \{[^{}]*onToggleResetTimeMode: toggleResetTimeMode\b/,
        'QuotaPanel must pass toggleResetTimeMode to every ProviderBlock',
    );
    // ProviderBlock → QuotaRow：回调与模式到达每一行。
    assert.match(
        rowJs,
        /_jsx\(QuotaRow, \{[^{}]*resetTimeMode: resetTimeMode, onToggleResetTimeMode: onToggleResetTimeMode\b/,
        'ProviderBlock must forward onToggleResetTimeMode to every QuotaRow',
    );
});

// ── v2：折叠的供应商摘要 + 移除 planName 标签 ───────────────

/** 提取供应商头部的 <span data-row-part="trailing">…</span>。 */
function headTrailing(html) {
    const headAt = html.indexOf('quota-board__provider-head');
    assert.ok(headAt >= 0, 'provider header exists');
    const bodyAt = html.indexOf('<div id=', headAt);
    const headHtml = html.slice(headAt, bodyAt > headAt ? bodyAt : undefined);
    const trailingAt = headHtml.indexOf('data-row-part="trailing"');
    assert.ok(trailingAt >= 0, 'provider header has trailing part');
    return headHtml.slice(trailingAt);
}

/** 从头部 trailing 中提取所有摘要项 <span> 标签。 */
function summaryItemTags(html) {
    const trailing = headTrailing(html);
    return [...trailing.matchAll(/<span[^>]*class="quota-board__summary-item"[^>]*>[^<]*<\/span>/g)].map(m => m[0]);
}

/** 供应商头部的 <button data-row-part="body"> 开始标签。 */
function headButtonOpenTag(html) {
    const headAt = html.indexOf('quota-board__provider-head');
    assert.ok(headAt >= 0, 'provider header exists');
    const tag = /<button[^>]*data-row-part="body"[^>]*>/.exec(html.slice(headAt))?.[0];
    assert.ok(tag !== undefined, 'header button opening tag found');
    return tag;
}

test('v2 summary: two rate windows inline before caret in order; disclosure on reachable header button', () => {
    const t = createTranslator('zh');
    const windows = [
        rateWindow('5h', 7.5, { windowLengthMs: 5 * 3_600_000, resetAtMs: NOW + 2 * 3_600_000, windowStartMs: NOW - 3 * 3_600_000 }),
        rateWindow('week', 25, { resetAtMs: NOW + 4 * DAY, windowStartMs: NOW - 3 * DAY }),
    ];
    const html = block(provider(windows), { collapsed: true, t, locale: 'zh' });
    const trailing = headTrailing(html);
    assert.match(trailing, /class="quota-board__summary" aria-hidden="true"/);
    const tags = summaryItemTags(html);
    assert.equal(tags.length, 2, 'two summary values rendered');
    // 顺序遵循 `provider.windows` 的顺序（先是 5h 的 7.5%，再是 week 的 25%），而非按大小排序。
    assert.ok(tags[0].includes('>7.5%</span>'), tags[0]);
    assert.ok(tags[1].includes('>25%</span>'), tags[1]);
    // 摘要是纯视觉装饰：trailing 中任何位置都不得有无障碍工具无法触达的 title/aria-label 属性。
    assert.equal(trailing.includes('title='), false, 'trailing has no pointer-events:none-unreachable title');
    assert.equal(trailing.includes('aria-label='), false, 'trailing generic spans carry no ignored aria-label');
    // 项与项之间有紧凑分隔符，且摘要位于 caret 之前。
    assert.match(trailing, /class="quota-board__summary-sep" aria-hidden="true">·</);
    assert.ok(trailing.indexOf('quota-board__summary') < trailing.indexOf('quota-board__provider-caret'), 'summary precedes caret');
    assert.ok(trailing.includes('dsw-icon-chevron-right-outline-regular'), 'collapsed caret is official right chevron icon');
    assert.equal(trailing.includes('quota-board__summary-more'), false, 'no +N when only two values');

    // 头部按钮才是命中目标（trailing 是 pointer-events:none）与命名所有者。
    const btn = headButtonOpenTag(html);
    const expected = '展开「Provider」 · 5 小时=7.5% · 每周=25%';
    assert.ok(btn.includes(`title="${expected}"`), `button title carries expand action, name and label=value pairs: ${btn}`);
    assert.ok(btn.includes(`aria-label="${expected}"`), `button aria-label carries the same disclosure: ${btn}`);
    assert.match(btn, /aria-expanded="false"/);

    // 英文 locale 用自己的标签组合动作 + 名称 + label=value。
    const enBtn = headButtonOpenTag(block(provider(windows), { collapsed: true }));
    assert.ok(enBtn.includes('title="Expand Provider · 5-hour=7.5% · Week=25%"'), enBtn);
    assert.ok(enBtn.includes('aria-label="Expand Provider · 5-hour=7.5% · Week=25%"'), enBtn);
});

test('v2 summary: balance uses formatAmount, invalid windows are skipped without shifting valid order', () => {
    const windows = [
        { id: 'broken-bal', label: 'broken', kind: 'balance' }, // remaining 未定义 → 跳过
        { id: 'broken-rate', label: 'broken-r', kind: 'rate', usedPercent: Number.NaN, resetAtMs: NOW + DAY },
        { id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY' },
        { id: 'credits', label: 'Credits pool', kind: 'balance', remaining: 5488.8114, currency: 'credits' },
        { id: 'usd', label: 'USD pool', kind: 'balance', remaining: 12.5, currency: 'USD' },
    ];
    const html = block(provider(windows), { collapsed: true });
    const tags = summaryItemTags(html);
    assert.equal(tags.length, 2, 'skips the first two unreadable windows, takes next two valid ones');
    assert.ok(tags[0].includes('>¥66.78</span>'), tags[0]);
    assert.ok(tags[1].includes('>5,488.81 credits</span>'), tags[1]);
    assert.match(tags[0], /data-over-pace="false"/);
    // 有效数为 3 → 隐藏数为 3 - 2 = 1（而不是 windows.length - 2 = 3）。
    assert.match(headTrailing(html), /class="quota-board__summary-more"[^>]*>\+1</);
    // 按钮的展开披露列出全部 3 个有效窗口（包括被隐藏的第 3 个），且不包含任何被跳过的窗口。
    const btn = headButtonOpenTag(html);
    for (const pair of ['Balance=¥66.78', 'Credits pool=5,488.81 credits', 'USD pool=$12.5']) {
        assert.ok(btn.includes(pair), `button title/aria lists ${pair}: ${btn}`);
    }
    assert.ok(btn.includes('title="Expand Provider · Balance=¥66.78 · Credits pool=5,488.81 credits · USD pool=$12.5"'), btn);
    assert.ok(btn.includes('aria-label="Expand Provider · Balance=¥66.78 · Credits pool=5,488.81 credits · USD pool=$12.5"'), btn);
    assert.equal(btn.includes('broken'), false, 'skipped unreadable windows not in button disclosure');
});

test('v2 summary: expanded never renders summary; collapsed renders summary with accordion ARIA intact', () => {
    const windows = [rateWindow('5h', 25), rateWindow('week', 40)];
    const expanded = block(provider(windows), { collapsed: false });
    assert.equal(expanded.includes('quota-board__summary'), false, 'expanded block has no summary');
    assert.equal(expanded.includes('quota-board__summary-item'), false);
    assert.match(expanded, /aria-expanded="true"/);
    assert.match(headTrailing(expanded), /quota-board__provider-caret"[^>]*><svg[^>]*data-icon="dsw-icon-chevron-down-outline-regular"/);
    assert.equal(expanded.includes('hidden=""'), false);
    // 展开态保留原有的折叠提示与隐式可访问名称（没有 aria-label 覆盖）。
    const expBtn = headButtonOpenTag(expanded);
    assert.ok(expBtn.includes('title="Collapse Provider"'), expBtn);
    assert.equal(expBtn.includes('aria-label='), false, 'expanded header button keeps implicit accessible name');

    const collapsed = block(provider(windows), { collapsed: true });
    assert.equal(summaryItemTags(collapsed).length, 2);
    assert.match(collapsed, /aria-expanded="false"/);
    assert.match(collapsed, new RegExp(`id="${escapeRegExp(bodyIdOf(collapsed))}" hidden=""`));
    assert.match(collapsed, new RegExp(`aria-controls="${escapeRegExp(bodyIdOf(collapsed))}"`));
    assert.match(headTrailing(collapsed), /quota-board__provider-caret"[^>]*><svg[^>]*data-icon="dsw-icon-chevron-right-outline-regular"/);
});

test('v2 summary: more than two valid values append +N and button title/aria list ALL valid windows', () => {
    const windows = [
        { id: 'w-a', label: 'Alpha', kind: 'rate', usedPercent: 10, windowLengthMs: 86_400_000, resetAtMs: NOW + DAY, windowStartMs: NOW },
        { id: 'w-b', label: 'Beta', kind: 'rate', usedPercent: 20, windowLengthMs: 86_400_000, resetAtMs: NOW + DAY, windowStartMs: NOW },
        { id: 'w-c', label: 'Gamma', kind: 'rate', usedPercent: 30, windowLengthMs: 86_400_000, resetAtMs: NOW + DAY, windowStartMs: NOW },
        { id: 'w-d', label: 'Delta', kind: 'balance', remaining: 10, currency: 'USD' },
    ];
    // NOW 时刻默认 used+full 口径的期望值：10%、20%，外加 Delta=$10；Gamma(30%) 排在 +1 之后。
    const html = block(provider(windows), { collapsed: true, nowMs: NOW });
    const tags = summaryItemTags(html);
    assert.equal(tags.length, 2, 'at most two inline items');
    assert.ok(tags[0].includes('>10%</span>'));
    assert.ok(tags[1].includes('>20%</span>'));
    assert.equal(headTrailing(html).includes('>30%<'), false, 'third item not rendered inline');
    assert.match(headTrailing(html), /class="quota-board__summary-more"[^>]*>\+2</, 'four valid → +2');
    const allPairs = ['Alpha=10%', 'Beta=20%', 'Gamma=30%', 'Delta=$10'];
    // 摘要容器与 +N span 自身不携带任何无障碍无法触达的 title/aria-label。
    assert.equal(headTrailing(html).includes('title='), false);
    assert.equal(headTrailing(html).includes('aria-label='), false);
    // 头部按钮的 title 与 aria-label 列出每一个有效窗口（包括排在 +N 后面的）。
    const btn = headButtonOpenTag(html);
    for (const pair of allPairs) {
        assert.ok(btn.includes(pair), `button title/aria lists ${pair}: ${btn}`);
    }
    assert.match(btn, /title="Expand Provider · Alpha=10% · Beta=20% · Gamma=30% · Delta=\$10"/);
    assert.match(btn, /aria-label="Expand Provider · Alpha=10% · Beta=20% · Gamma=30% · Delta=\$10"/);
    // 恰好三个有效窗口 ⇒ +1，而不是 +0，也不是按原始窗口数计的 +N。
    const three = block(provider(windows.slice(0, 3)), { collapsed: true, nowMs: NOW });
    assert.match(headTrailing(three), /\+1</);
    assert.equal(three.includes('class="quota-board__summary-more"'), true);
});

test('v2 summary: rate values follow all four modes and equal expanded row rowAxisView.fillPercent', () => {
    const windows = [
        rateWindow('5h', 25, { windowLengthMs: 5 * 3_600_000, resetAtMs: NOW + 2 * 3_600_000, windowStartMs: NOW - 3 * 3_600_000 }),
        rateWindow('week', 40, { resetAtMs: NOW + 4 * DAY, windowStartMs: NOW - 3 * DAY }),
        { id: 'no-pace', label: 'No pace', kind: 'rate', usedPercent: 30, resetAtMs: NOW + DAY }, // 配速回退
        { id: 'balance', label: 'balance', kind: 'balance', remaining: 5, currency: 'USD' },
    ];
    const modes = [
        { axis: 'used', scale: 'full' },
        { axis: 'left', scale: 'full' },
        { axis: 'used', scale: 'pace' },
        { axis: 'left', scale: 'pace' },
    ];
    for (const mode of modes) {
        const collapsedHtml = block(provider(windows), { collapsed: true, mode });
        const expandedHtml = block(provider(windows), { collapsed: false, mode });
        // 展开行的尾部百分比，按原始窗口顺序排列。
        const expandedPercents = [...expandedHtml.matchAll(/<span class="quota-board__row-percent"[^>]*>([^<]+)<\/span>/g)].map(m => m[1]);
        assert.equal(expandedPercents.length, 3, 'three rate rows expanded (balance shows amount instead)');
        const summaryTexts = summaryItemTags(collapsedHtml).map(tag => />([^<]+)<\/span>$/.exec(tag)?.[1]);
        // 前两个限额窗口是 5h 与 week：摘要必须与它们的展开值一致，而不是其它窗口的。
        assert.deepEqual(summaryTexts, expandedPercents.slice(0, 2), `mode ${mode.axis}+${mode.scale} summary matches expanded first two rows`);
        // 同时与直接调用 rowAxisView(...).fillPercent 的契约逐字一致。
        for (let i = 0; i < 2; i++) {
            const expected = formatWindowPercent(windows[i], rowAxisView(windows[i], NOW, mode).fillPercent, 'p');
            assert.equal(summaryTexts[i], expected);
        }
    }
    // 合理性检查：used 与 left 必须有肉眼可见的差异，这样硬编码固定模式就无法通过。
    const usedHtml = block(provider(windows), { collapsed: true, mode: modes[0] });
    const leftHtml = block(provider(windows), { collapsed: true, mode: modes[1] });
    assert.notEqual(summaryItemTags(usedHtml)[0], summaryItemTags(leftHtml)[0]);

    // 前两个摘要槽位内的配速口径回退窗口，也必须与展开行的填充一致。
    const fallbackFirst = [
        { id: 'no-pace-a', label: 'NoPaceA', kind: 'rate', usedPercent: 30, resetAtMs: NOW + DAY },
        ...windows,
    ];
    for (const mode of modes) {
        const summary = summaryItemTags(block(provider(fallbackFirst), { collapsed: true, mode })).map(tag => />([^<]+)<\/span>$/.exec(tag)?.[1]);
        const expandedPercents = [...block(provider(fallbackFirst), { collapsed: false, mode }).matchAll(/<span class="quota-board__row-percent"[^>]*>([^<]+)<\/span>/g)].map(m => m[1]);
        assert.deepEqual(summary, expandedPercents.slice(0, 2), `pace-fallback window matches expanded under ${mode.axis}+${mode.scale}`);
    }
});

test('v2 summary: over-pace/exhausted values reuse data-over-pace hot styling on theme token', () => {
    const windows = [
        rateWindow('week', 80, { windowLengthMs: 7 * DAY, resetAtMs: NOW + 4 * DAY, windowStartMs: NOW - 3 * DAY }), // 超配速
        rateWindow('5h', 10, { windowLengthMs: 5 * 3_600_000, resetAtMs: NOW + 4 * 3_600_000, windowStartMs: NOW - 1 * 3_600_000 }), // 慢于配速
        rateWindow('month', 100), // 100% 已用尽
    ];
    const html = block(provider(windows), { collapsed: true });
    const tags = summaryItemTags(html);
    assert.equal(tags.length, 2);
    assert.match(tags[0], /data-over-pace="true"/, 'over-pace summary value is hot');
    assert.match(tags[1], /data-over-pace="false"/, 'under-pace summary value is not hot');
    const hotOnly = block(provider([windows[2]]), { collapsed: true });
    assert.match(summaryItemTags(hotOnly)[0], /data-over-pace="true"/, '100% exhausted is hot even without pace span');
    assert.match(PANEL_CSS, /\.quota-board__summary-item\[data-over-pace="true"\]\s*\{[^}]*color:\s*var\(--dsw-alias-state-error-primary\)/s);
});

test('provider caret: uses DSH official chevron sprite symbol (1px outline), never text triangles', () => {
    const expTrailing = headTrailing(block(provider([rateWindow('week', 10)]), { collapsed: false }));
    const colTrailing = headTrailing(block(provider([rateWindow('week', 10)]), { collapsed: true }));
    assert.match(expTrailing, /<span class="quota-board__provider-caret" aria-hidden="true"><svg width="14" height="14" data-icon="dsw-icon-chevron-down-outline-regular" aria-hidden="true"><use href="#dsw-icon-chevron-down-outline-regular"/);
    assert.match(colTrailing, /<span class="quota-board__provider-caret" aria-hidden="true"><svg width="14" height="14" data-icon="dsw-icon-chevron-right-outline-regular" aria-hidden="true"><use href="#dsw-icon-chevron-right-outline-regular"/);
    assert.equal(expTrailing.includes('>▾<') || expTrailing.includes('>▸<'), false, 'no text triangles');
    const caretRule = /\.quota-board__provider-caret\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '';
    assert.match(caretRule, /width:\s*16px;\s*height:\s*16px;/);
    assert.match(caretRule, /color:\s*var\(--dsw-alias-label-tertiary\);/);
    assert.equal(caretRule.includes('font-size'), false, 'caret no longer uses text font sizing');

    const rowJs = readFileSync(new URL('../dist-test/client/QuotaRow.js', import.meta.url), 'utf8');
    assert.match(rowJs, /const iconId = collapsed \? 'dsw-icon-chevron-right-outline-regular' : 'dsw-icon-chevron-down-outline-regular';/, 'compiled caret maps collapsed→right, expanded→down');
});

test('v2 summary: no readable values render no empty summary element (caret still present)', () => {
    for (const windows of [
        [],
        [{ id: '5h', label: '5h', kind: 'rate', resetAtMs: NOW + DAY }], // 无 usedPercent → 无填充
        [{ id: 'balance', label: 'b', kind: 'balance', currency: 'CNY' }, { id: 'n2', label: 'n', kind: 'balance', remaining: Number.NaN }],
    ]) {
        const html = block(provider(windows), { collapsed: true });
        assert.equal(html.includes('quota-board__summary'), false, `no summary container for ${JSON.stringify(windows)}`);
        assert.match(headTrailing(html), /quota-board__provider-caret"[^>]*><svg[^>]*data-icon="dsw-icon-chevron-right-outline-regular"/, 'caret still rendered');
        assert.match(html, /aria-expanded="false"/);
        const btn = headButtonOpenTag(html);
        assert.ok(btn.includes('title="Expand Provider"'), 'summary-less collapsed header keeps plain expand hint');
        assert.equal(btn.includes('aria-label='), false, 'summary-less collapsed header keeps implicit name');
    }
});

test('v2 planName: removed from panel header and dead CSS, but preserved in core and tool output', () => {
    const planName = 'MAX-PLAN-NOT-MODEL';
    const html = block(provider([rateWindow('week', 10)], { planName }), { collapsed: false });
    const collapsedHtml = block(provider([rateWindow('week', 10)], { planName }), { collapsed: true });
    for (const out of [html, collapsedHtml]) {
        assert.equal(out.includes(planName), false, 'planName text not rendered in panel');
        assert.equal(out.includes('quota-board__provider-plan'), false, 'plan label class gone');
    }
    assert.equal(PANEL_CSS.includes('.quota-board__provider-plan'), false, 'dead plan CSS rule removed');
    // 核心字段与 agent 工具输出必须保持 planName 不变。
    const value = buildToolValue({
        version: 1,
        generatedAtMs: NOW,
        providers: [{
            providerId: 'glm',
            displayName: 'GLM',
            status: 'ok',
            planName: 'max',
            fetchedAtMs: NOW,
            windows: [rateWindow('week', 10)],
        }],
    });
    assert.equal(value.providers[0].planName, 'max', 'core ToolProvider.planName kept');
    assert.ok(renderToolText(value).includes('套餐 max'), 'agent text output still reports plan');
});

test('v2 summary CSS (narrow sidebar): provider name shrinks/ellipsizes, summary and caret flex:none, no overflow/hex', () => {
    const trailingRule = /\.quota-board__provider-head \[data-row-part="trailing"\]\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '';
    assert.match(trailingRule, /flex:\s*none/, 'trailing does not shrink');
    assert.match(/\.quota-board__provider-caret\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '', /flex:\s*none/);
    assert.match(/\.quota-board__summary\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '', /flex:\s*none/);
    assert.match(/\.quota-board__summary\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '', /white-space:\s*nowrap/);
    assert.match(/\.quota-board__summary-item\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '', /flex:\s*none/);
    assert.match(/\.quota-board__summary-more\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '', /flex:\s*none/);
    assert.match(/\.quota-board__provider-head\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '', /overflow:\s*hidden/);
    const contentRule = /\.quota-board__provider-head \[data-row-part="content"\]\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '';
    assert.match(contentRule, /flex:\s*0 1 auto/);
    assert.match(contentRule, /min-width:\s*0/);
    assert.match(/\.quota-board__provider-name\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '', /text-overflow:\s*ellipsis/);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(PANEL_CSS), false, 'no hardcoded hex introduced');
});

test('v2 production panel: stored collapsed + mode reach header summary while expanded providers stay summary-free', () => {
    const windows = [
        { id: '5h', label: '5h', kind: 'rate', usedPercent: 20, windowLengthMs: 5 * 3_600_000, resetAtMs: NOW + 3 * 3_600_000, windowStartMs: NOW - 2 * 3_600_000 },
        { id: 'week', label: 'week', kind: 'rate', usedPercent: 40, windowLengthMs: 7 * DAY, resetAtMs: NOW + 3.5 * DAY, windowStartMs: NOW - 3.5 * DAY },
    ];
    const providers = [
        { providerId: 'p-collapsed', displayName: 'Folded', status: 'ok', windows, fetchedAtMs: NOW, planName: 'PLAN-FOLD' },
        { providerId: 'p-open', displayName: 'Open', status: 'ok', windows, fetchedAtMs: NOW, planName: 'PLAN-OPEN' },
    ];
    const storageWith = mode => seededStorage({
        [COLLAPSE_STORAGE_KEY]: JSON.stringify(['p-collapsed']),
        [DISPLAY_MODE_STORAGE_KEY]: JSON.stringify(mode),
    });
    const fullLeft = openPanel(providers, { storage: storageWith({ axis: 'left', scale: 'full' }) });
    // 按供应商根节点切分，以便逐个检查各供应商自己的头部。
    const foldStart = fullLeft.indexOf('data-provider="p-collapsed"');
    const openStart = fullLeft.indexOf('data-provider="p-open"');
    const foldPart = fullLeft.slice(foldStart, openStart);
    const openPart = fullLeft.slice(openStart);
    assert.equal(summaryItemTags(foldPart).length, 2, 'stored collapsed provider renders summary from Panel state');
    assert.equal(openPart.includes('quota-board__summary'), false, 'expanded provider in the same panel renders no summary');
    // 剩余口径：used 20 → 剩余 80%，used 40 → 剩余 60%。
    assert.ok(summaryItemTags(foldPart)[0].includes('>80%</span>'), `expected 80% left in ${summaryItemTags(foldPart)[0]}`);
    assert.ok(summaryItemTags(foldPart)[1].includes('>60%</span>'), 'expected 60% left for week');
    assert.equal(fullLeft.includes('PLAN-FOLD') || fullLeft.includes('PLAN-OPEN'), false, 'planName absent in QuotaPanel too');
    assert.match(foldPart, /aria-expanded="false"/);
    assert.match(openPart, /aria-expanded="true"/);

    const fullUsed = openPanel(providers, { storage: storageWith({ axis: 'used', scale: 'full' }) });
    const usedFold = fullUsed.slice(fullUsed.indexOf('data-provider="p-collapsed"'), fullUsed.indexOf('data-provider="p-open"'));
    assert.ok(summaryItemTags(usedFold)[0].includes('>20%</span>'), 'changing stored mode updates collapsed summary');
    assert.ok(summaryItemTags(usedFold)[1].includes('>40%</span>'));
});

test('v2 P2 guard: no press dead-zone in CSS and compiled button disclosure wiring is locked', () => {
    // 按压区域：trailing 保持 pointer-events:none，summary 绝不重新开启 pointer-events，
    // 这样 hover/指针命中的是头部按钮（经由其覆盖整行的 ::after），点击即切换该行。
    const trailingRule = /\.quota-board__provider-head \[data-row-part="trailing"\]\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '';
    assert.match(trailingRule, /pointer-events:\s*none/, 'trailing must not steal row press area');
    assert.equal(/\.quota-board__summary[^{]*\{[^}]*pointer-events\s*:\s*auto/s.test(PANEL_CSS), false, 'summary must not create a press dead zone');

    // 锁定编译后按钮上的披露接线（title、aria-label 与 aria-hidden 的 summary）。
    const rowJs = readFileSync(new URL('../dist-test/client/QuotaRow.js', import.meta.url), 'utf8');
    assert.match(rowJs, /const headerSummaryTitle = collapsed && summaryEntries\.length > 0/);
    assert.match(rowJs, /"aria-label": headerSummaryTitle, title: headerSummaryTitle \?\?/);
    assert.match(rowJs, /className: "quota-board__summary", "aria-hidden": "true"/);
});

test('provider badges: only the badge is a tooltip trigger; header title/aria stays expand/collapse + summary', () => {
    const html = block(provider([rateWindow('week', 25)], {
        badges: [
            { id: 'peak-valley', text: '峰', tooltip: '<b>官方窗口</b>\n14:00–18:00' },
            { id: 'x3', text: '×3' },
        ],
        warnings: ['aux endpoint degraded'],
    }));
    assert.match(html, /class="quota-board__badges"/);
    assert.match(html, /class="quota-board__badge"[^>]*data-badge-id="peak-valley"[^>]*>峰<\/span>/s);
    assert.match(html, /class="quota-board__badge"[^>]*data-badge-id="x3"[^>]*>×3<\/span>/s);
    // 徽标自身不带原生 title/aria tooltip；它的 tooltip 是独立的
    // 无障碍 Floating UI 浮层容器。适配器文本中的 HTML 绝不会被解释执行。
    assert.equal(html.includes('<b>官方窗口</b>'), false);
    const badgeTag = /<span class="quota-board__badge"[^>]*>/.exec(html)?.[0] ?? '';
    assert.equal(badgeTag.includes('title='), false, 'the badge must not use a native title');
    assert.equal(badgeTag.includes('aria-label='), false, 'closed tooltip leaves no tooltip label on the badge');
    assert.equal(badgeTag.includes('style='), false, 'adapters cannot inject styles');
    assert.equal(badgeTag.includes('dangerouslySetInnerHTML'), false);
    assert.match(badgeTag, /tabindex="0"/);
    assert.equal(html.includes('role="note"'), false);
    assert.match(html, /class="quota-board__provider-warning">aux endpoint degraded<\/p>/);

    // 头部按钮只包裹首字母标识 + 名称；徽标是其兄弟节点，因此
    // 按钮的 title/aria 绝不包含徽标的 tooltip 文本，且悬停
    // 徽标以外的行区域只显示基础摘要。
    const expandedButton = /<button[^>]*data-row-part="body"[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? '';
    assert.equal(expandedButton.includes('quota-board__badges'), false);
    assert.equal(expandedButton.includes('官方窗口'), false);
    const collapsed = block(provider([rateWindow('week', 25)], {
        badges: [{ id: 'peak-valley', text: '峰', tooltip: '官方窗口 14:00–18:00' }],
    }), { collapsed: true });
    const button = /<button type="button" data-row-part="body"[^>]*>/.exec(collapsed)?.[0] ?? '';
    assert.ok(button.includes('title="Expand Provider · Week=25%"'), button);
    assert.equal(button.includes('aria-label='), true);
    assert.ok(button.includes('aria-label="Expand Provider · Week=25%"'), button);
    assert.equal(button.includes('峰'), false);
});

test('badge tooltip content: semantic table + plain text only, no style/HTML injection', () => {
    const html = render(createElement(BadgeTooltipContent, {
        badge: {
            id: 'pricing-period',
            text: '谷',
            tooltip: '当前：谷\n<b>官方窗口</b>',
            table: {
                caption: '官方价格（CNY / 每百万 token）',
                columns: ['模型', '时段', '缓存未命中'],
                rows: [['Flash', '谷', '1'], ['Pro', '峰', '9']],
            },
        },
    }));
    assert.match(html, /class="quota-board__badge-tooltip-content"/);
    assert.match(html, /class="quota-board__badge-tooltip-text">当前：谷\n&lt;b&gt;官方窗口&lt;\/b&gt;<\/div>/);
    assert.match(html, /<table class="quota-board__badge-table">/);
    assert.match(html, /<caption>官方价格（CNY \/ 每百万 token）<\/caption>/);
    assert.match(html, /<th scope="col">模型<\/th><th scope="col">时段<\/th><th scope="col">缓存未命中<\/th>/);
    assert.match(html, /<td>Flash<\/td><td>谷<\/td><td>1<\/td>/);
    assert.match(html, /<td>Pro<\/td><td>峰<\/td><td>9<\/td>/);
    assert.equal(html.includes('<b>官方窗口</b>'), false);
    assert.equal(html.includes('style='), false);
    assert.equal(html.includes('role="tooltip"'), false, 'the Floating UI wrapper supplies the tooltip role');
});

test('badge CSS: compact size/padding, non-shrinking defaults, name remains ellipsized', () => {
    const badgeRule = /\.quota-board__badge\s*\{([^}]*)\}/s.exec(PANEL_CSS)?.[1] ?? '';
    assert.match(badgeRule, /(?:^|\n)\s*height:\s*16px/);
    assert.match(badgeRule, /padding:\s*0 3px/);
    assert.match(badgeRule, /font:\s*var\(--dsw-font-xxs-12\)/);
    assert.match(badgeRule, /line-height:\s*16px/);
    assert.match(PANEL_CSS, /\.quota-board__badges\s*\{[^}]*flex:\s*none/s);
    assert.match(PANEL_CSS, /\.quota-board__provider-name\s*\{[^}]*text-overflow:\s*ellipsis/s);
    assert.match(PANEL_CSS, /\.quota-board__provider-head \[data-row-part="trailing"\]\s*\{[^}]*margin-inline-start:\s*auto/s);
    assert.match(PANEL_CSS, /\.quota-board__provider-head > button\[data-row-part="body"\]\s*\{[^}]*flex:\s*0 1 auto/s);
    assert.match(PANEL_CSS, /\.quota-board__badge-tooltip\s*\{[^}]*z-index:\s*1100/s);
    assert.match(PANEL_CSS, /\.quota-board__badge-table-scroll\s*\{[^}]*overflow-x:\s*auto/s);
});
