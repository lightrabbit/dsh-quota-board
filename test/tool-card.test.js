/**
 * `query_model_quota` 工具卡 Host 侧契约：
 * 结构化事实注入、`presentationMeta` 有界/脱敏/省略语义，
 * 以及 `parseToolCardMeta` 对坏形状的回退。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { buildToolValue, renderToolText } from '../dist/core/format.js';
import { projectToolCardMeta } from '../dist/core/tool-card.js';
import {
    parseToolCardMeta,
    TOOL_CARD_MAX_BADGES,
    TOOL_CARD_MAX_PRICING,
    TOOL_CARD_MAX_PROVIDERS,
    TOOL_CARD_MAX_WINDOWS,
} from '../dist/core/tool-card-meta.js';
import { buildQuotaTool } from '../dist/host/tool.js';

const NOW = Date.UTC(2026, 11, 29, 12);
const DAY = 86_400_000;

function rateWindow(id, overrides = {}) {
    return {
        id,
        label: id,
        kind: 'rate',
        usedPercent: 35,
        remaining: 65,
        currency: 'USD',
        windowLengthMs: 7 * DAY,
        windowStartMs: NOW - 3 * DAY,
        resetAtMs: NOW + 4 * DAY,
        ...overrides,
    };
}

function provider(overrides = {}) {
    return {
        providerId: 'kimi-coding',
        displayName: 'Kimi Coding',
        status: 'ok',
        credentialKind: 'oauth',
        planName: 'pro',
        fetchedAtMs: NOW,
        windows: [rateWindow('week')],
        ...overrides,
    };
}

function snapshot(providers) {
    return { version: 1, generatedAtMs: NOW, providers };
}

function toolService(snap) {
    return { overview: () => snap, refresh: async () => snap };
}

test('structured facts: hidden count, requested provider and pricing omission travel beside the notes', () => {
    const snap = snapshot([
        provider({
            pricing: [{ model: 'kimi-k2', inputPer1M: 1.5, outputPer1M: 6, unit: 'USD' }],
        }),
        { providerId: 'no-cred', displayName: 'No Cred', status: 'no-credential', windows: [], fetchedAtMs: NOW },
    ]);
    const hidden = buildToolValue(snap, { nowMs: NOW });
    assert.equal(hidden.hiddenProviders, 1);
    assert.equal(hidden.pricingOmitted, true);
    assert.equal(hidden.requestedProvider, undefined);
    assert.ok(hidden.notes.some(note => note.includes('已隐藏')));
    assert.ok(hidden.notes.some(note => note.includes('include_pricing:true')));

    const all = buildToolValue(snap, { nowMs: NOW, includeUnconfigured: true, includePricing: true });
    assert.equal(all.hiddenProviders, undefined);
    assert.equal(all.pricingOmitted, undefined);

    const named = buildToolValue(snap, { nowMs: NOW, provider: ' kimi-coding ' });
    assert.equal(named.requestedProvider, 'kimi-coding');
    assert.equal(named.totalProviders, 1);

    const missing = buildToolValue(snap, { nowMs: NOW, provider: 'nope' });
    assert.equal(missing.requestedProvider, 'nope');
    assert.equal(missing.totalProviders, 0);
});

test('tool definition: presentationMeta exists, meta parses, schema validates and model text is unchanged', async () => {
    const snap = snapshot([
        provider({
            windows: [rateWindow('week'), { id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY' }],
            pricing: [{ model: 'kimi-k2', inputPer1M: 1.5, outputPer1M: 6, cacheReadPer1M: 0.2, unit: 'USD', source: 'official' }],
            rateMultipliers: [{ model: 'kimi-k2', rate: 1.5 }],
        }),
    ]);
    const tool = buildQuotaTool(toolService(snap));
    assert.equal(typeof tool.output.presentationMeta, 'function');
    const value = await tool.execute({ provider: 'kimi-coding', include_pricing: true }, {});
    assert.deepEqual(validateJsonSchemaValue(tool.output.schema, JSON.parse(JSON.stringify(value)), 'value'), []);
    const meta = tool.output.presentationMeta({}, value);
    assert.equal(meta.v, 1);
    assert.equal(meta.requestedProvider, 'kimi-coding');
    assert.equal(meta.requestedMatched, true);
    assert.equal(meta.providers.length, 1);
    assert.equal(meta.providers[0].windows.length, 2);
    assert.equal(meta.providers[0].pricing.length, 1);
    assert.deepEqual(meta.providers[0].rateMultipliers, [{ model: 'kimi-k2', rate: 1.5 }]);
    assert.equal(parseToolCardMeta(meta)?.v, 1);

    const rendered = tool.output.render({}, value);
    assert.equal(rendered[0].text, renderToolText(value), 'the model-visible text still comes only from renderToolText');
});

test('projection: card arrays are capped and every truncation records shown/total', () => {
    const manyPricing = Array.from({ length: 25 }, (_unused, index) => ({
        model: `model-${String(index)}`,
        inputPer1M: 1,
        outputPer1M: 2,
        unit: 'USD',
    }));
    const manyWindows = Array.from({ length: 15 }, (_unused, index) => rateWindow(`w${String(index)}`));
    const manyBadges = Array.from({ length: 6 }, (_unused, index) => ({
        id: `b${String(index)}`,
        text: `B${String(index)}`,
    }));
    const providers = Array.from({ length: 20 }, (_unused, index) => provider({
        providerId: `p${String(index)}`,
        displayName: `P${String(index)}`,
        windows: index === 0 ? manyWindows : [rateWindow('week')],
        ...(index === 0 ? { pricing: manyPricing, badges: manyBadges } : {}),
    }));
    const value = buildToolValue(snapshot(providers), { nowMs: NOW, includePricing: true });
    const meta = projectToolCardMeta(value);
    assert.equal(meta.v, 1);
    assert.equal(meta.providers.length, TOOL_CARD_MAX_PROVIDERS);
    assert.deepEqual(meta.providersTruncated, { shown: TOOL_CARD_MAX_PROVIDERS, total: 20 });
    const first = meta.providers[0];
    assert.equal(first.windows.length, TOOL_CARD_MAX_WINDOWS);
    assert.deepEqual(first.windowsTruncated, { shown: TOOL_CARD_MAX_WINDOWS, total: 15 });
    assert.equal(first.pricing.length, TOOL_CARD_MAX_PRICING);
    assert.deepEqual(first.pricingTruncated, { shown: TOOL_CARD_MAX_PRICING, total: 25 });
    assert.equal(first.badges.length, TOOL_CARD_MAX_BADGES);
    assert.deepEqual(first.badgesTruncated, { shown: TOOL_CARD_MAX_BADGES, total: 6 });
});

test('projection: credential-shaped text in errors, warnings and badges is redacted', () => {
    const snap = snapshot([
        provider({
            providerId: 'leaky',
            displayName: 'Leaky',
            status: 'error',
            error: 'HTTP 401: sk-abcdefgh12345678',
            warnings: ['token=supersecretvalue echoed back'],
            badges: [{
                id: 'b',
                text: 'b',
                tooltip: 'Bearer abcdefghijklmnop',
                table: { columns: ['c'], rows: [['key=abcdefghij']] },
            }],
            windows: [],
        }),
    ]);
    const value = buildToolValue(snap, { nowMs: NOW });
    const meta = projectToolCardMeta(value);
    const json = JSON.stringify(meta);
    for (const secret of ['sk-abcdefgh12345678', 'supersecretvalue', 'abcdefghijklmnop', 'key=abcdefghij']) {
        assert.equal(json.includes(secret), false, `secret leaked into meta: ${secret}`);
    }
    assert.ok(json.includes('[redacted]'));
    assert.deepEqual(parseToolCardMeta(meta)?.providers[0].badges, [{
        id: 'b',
        text: 'b',
        tooltip: 'Bearer [redacted]',
        table: { columns: ['c'], rows: [['key=[redacted]']] },
    }]);
});

test('projection: oversized meta becomes the omitted marker, never undefined', () => {
    const longCell = 'x'.repeat(64);
    const badge = {
        id: 'big',
        text: 'big',
        tooltip: 't'.repeat(2000),
        table: {
            columns: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
            rows: Array.from({ length: 12 }, () => [longCell, longCell, longCell, longCell, longCell, longCell]),
        },
    };
    const providers = Array.from({ length: TOOL_CARD_MAX_PROVIDERS }, (_unused, index) => provider({
        providerId: `p${String(index)}`,
        displayName: `P${String(index)}`,
        badges: [badge, { ...badge, id: 'big2' }, { ...badge, id: 'big3' }, { ...badge, id: 'big4' }],
    }));
    const value = buildToolValue(snapshot(providers), { nowMs: NOW });
    const meta = projectToolCardMeta(value);
    assert.deepEqual(meta, { v: 1, omitted: true });
    assert.equal(parseToolCardMeta(meta), undefined);
});

test('projection: malformed values return the omitted marker instead of throwing', () => {
    const good = buildToolValue(snapshot([provider()]), { nowMs: NOW });
    assert.equal(projectToolCardMeta({ ...good, generatedAtMs: Number.NaN }).omitted, true);
    const badStatus = JSON.parse(JSON.stringify(good));
    badStatus.providers[0].status = 'weird';
    assert.equal(projectToolCardMeta(badStatus).omitted, true);
    const badKind = JSON.parse(JSON.stringify(good));
    badKind.providers[0].windows[0].kind = 'unknown';
    assert.equal(projectToolCardMeta(badKind).omitted, true);
    assert.equal(projectToolCardMeta(null).omitted, true);
});

test('parser: wrong version, omitted marker and malformed fields all fall back to undefined', () => {
    const meta = projectToolCardMeta(buildToolValue(snapshot([provider({ badges: [{ id: 'b', text: 'B' }] })]), { nowMs: NOW }));
    assert.notEqual(parseToolCardMeta(meta), undefined);
    assert.equal(parseToolCardMeta({ ...meta, v: 2 }), undefined);
    assert.equal(parseToolCardMeta({ ...meta, omitted: true }), undefined);
    assert.equal(parseToolCardMeta({ ...meta, requestedMatched: 'yes' }), undefined);
    assert.equal(parseToolCardMeta({ ...meta, providers: [{ ...meta.providers[0], status: 'weird' }] }), undefined);
    assert.equal(parseToolCardMeta({ ...meta, providers: 'nope' }), undefined);
    assert.equal(parseToolCardMeta(null), undefined);
    assert.equal(parseToolCardMeta(undefined), undefined);
    assert.equal(parseToolCardMeta({ v: 1, generatedAtMs: NOW, totalProviders: 0, providers: [], requestedMatched: false }).v, 1);
});
