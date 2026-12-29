/**
 * `query_model_quota` Web 工具卡渲染：
 * 纯视图模型（参数摘要/phase/回退）、折叠行状态、结构化正文与
 * 无 meta/错误/中止/历史窗口截断时的原始文本回退。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { buildToolValue } from '../dist/core/format.js';
import { projectToolCardMeta } from '../dist/core/tool-card.js';
import { QuotaToolRow } from '../dist-test/client/QuotaToolRow.js';
import { createTranslator } from '../dist-test/client/messages.js';
import {
    argsSummaryText,
    buildQuotaToolModel,
    formatCardTime,
    parseQuotaToolArgs,
    prettyArgs,
    summarizeMeta,
} from '../dist-test/client/quota-tool-view.js';

const NOW = Date.UTC(2026, 11, 29, 12);
const DAY = 86_400_000;

function rateWindow(id = 'week', overrides = {}) {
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

function snapshot(providers) {
    return { version: 1, generatedAtMs: NOW, providers };
}

function richSnapshot() {
    return snapshot([{
        providerId: 'kimi-coding',
        displayName: 'Kimi Coding',
        status: 'ok',
        credentialKind: 'oauth',
        planName: 'pro',
        fetchedAtMs: NOW,
        windows: [rateWindow('week', { startIsEstimate: true })],
        pricing: [{ model: 'kimi-k2', inputPer1M: 1.5, outputPer1M: 6, cacheReadPer1M: 0.2, unit: 'USD', source: 'official' }],
        rateMultipliers: [{ model: 'kimi-k2', rate: 1.5 }],
        badges: [{ id: 'peak', text: '峰', tooltip: 'peak hours' }],
    }]);
}

function metaOf(snap, options = {}) {
    return projectToolCardMeta(buildToolValue(snap, { nowMs: NOW, ...options }));
}

function resultBlock(overrides = {}) {
    const { argsRaw = '{"provider":"kimi-coding"}', ...rest } = overrides;
    const call = Object.prototype.hasOwnProperty.call(overrides, 'call')
        ? overrides.call
        : { name: 'query_model_quota', argsRaw };
    return {
        kind: 'tool-result',
        callId: 'call-1',
        name: 'query_model_quota',
        call,
        content: [{ type: 'text', text: '模型额度看板 — 共 1 个供应商' }],
        isError: false,
        subCalls: [],
        ...rest,
    };
}

const collapsed = () => ({ expanded: false, setExpanded: () => undefined, toggle: () => undefined });
const expanded = () => ({ expanded: true, setExpanded: () => undefined, toggle: () => undefined });

function renderCard(props = {}) {
    const t = props.t ?? createTranslator('zh');
    const markup = renderToStaticMarkup(createElement(QuotaToolRow, {
        phase: 'result',
        block: resultBlock(),
        useDisclosure: collapsed,
        inspect: undefined,
        locale: 'zh',
        t,
        ...props,
    }));
    // 样式表里的类名会让“未渲染某块”的断言误判，这里只校验 DOM 标记。
    return markup.replace(/<style>[\s\S]*?<\/style>/g, '');
}

test('view model: argument parsing and summaries follow the locale', () => {
    const zh = createTranslator('zh');
    const en = createTranslator('en');
    assert.deepEqual(parseQuotaToolArgs('{"provider":" kimi-coding ","refresh":true,"include_pricing":true,"include_unconfigured":true}'), {
        provider: 'kimi-coding',
        refresh: true,
        includePricing: true,
        includeUnconfigured: true,
    });
    assert.equal(parseQuotaToolArgs('not json'), undefined);
    assert.equal(parseQuotaToolArgs(''), undefined);
    assert.deepEqual(parseQuotaToolArgs('{}'), { refresh: false, includePricing: false, includeUnconfigured: false });
    assert.equal(argsSummaryText(parseQuotaToolArgs('{}'), zh), '全部供应商');
    assert.equal(argsSummaryText(parseQuotaToolArgs('{}'), en), 'All providers');
    assert.equal(
        argsSummaryText(parseQuotaToolArgs('{"provider":"kimi-coding","refresh":true,"include_pricing":true,"include_unconfigured":true}'), zh),
        'kimi-coding · 刷新 · 含价格 · 含未配置',
    );
    assert.equal(
        argsSummaryText(parseQuotaToolArgs('{"provider":"kimi-coding","include_pricing":true}'), en),
        'kimi-coding · With pricing',
    );
    assert.equal(prettyArgs('{"a":1}'), '{\n  "a": 1\n}');
    assert.equal(prettyArgs('{broken'), '{broken');
    assert.equal(prettyArgs('  '), undefined);
});

test('view model: phases, summaries and fallback decisions', () => {
    const zh = createTranslator('zh');
    assert.deepEqual(buildQuotaToolModel({ phase: 'preparing', block: {}, t: zh }), { state: 'preparing', expandable: false });

    const running = buildQuotaToolModel({
        phase: 'start',
        block: { phase: 'start', argsRaw: '{"provider":"kimi-coding","include_pricing":true}' },
        t: zh,
    });
    assert.equal(running.state, 'running');
    assert.equal(running.summary, 'kimi-coding · 含价格');
    assert.equal(running.expandable, true);
    assert.match(running.argsText, /"provider": "kimi-coding"/);

    const meta = metaOf(richSnapshot(), { provider: 'kimi-coding', includePricing: true });
    assert.equal(summarizeMeta(meta, zh), 'Kimi Coding · 1 个窗口');
    const ok = buildQuotaToolModel({
        phase: 'result',
        block: resultBlock({ meta, argsRaw: '{"provider":"kimi-coding","include_pricing":true}' }),
        t: zh,
    });
    assert.equal(ok.state, 'ok');
    assert.equal(ok.summary, 'Kimi Coding · 1 个窗口');
    assert.equal(ok.meta?.v, 1);
    assert.equal(ok.expandable, true);

    const overview = metaOf(snapshot([
        { providerId: 'a', displayName: 'A', status: 'ok', windows: [], fetchedAtMs: NOW },
        { providerId: 'b', displayName: 'B', status: 'ok', windows: [], fetchedAtMs: NOW },
    ]));
    assert.equal(summarizeMeta(overview, zh), '2 个供应商');
    assert.equal(summarizeMeta(overview, createTranslator('en')), '2 providers');

    const notFound = metaOf(richSnapshot(), { provider: 'nope' });
    assert.equal(summarizeMeta(notFound, zh), '未找到供应商');
    assert.equal(summarizeMeta(notFound, createTranslator('en')), 'Provider not found');

    const empty = metaOf(snapshot([]));
    assert.equal(summarizeMeta(empty, zh), '暂无额度读数');

    const failed = buildQuotaToolModel({
        phase: 'result',
        block: resultBlock({ isError: true, content: [{ type: 'text', text: 'HTTP 401: nope\nsecond line' }] }),
        t: zh,
    });
    assert.equal(failed.state, 'error');
    assert.equal(failed.summary, 'HTTP 401: nope');

    const stopped = buildQuotaToolModel({
        phase: 'result',
        block: resultBlock({ isError: true, error: { name: 'Error', code: 'interrupted' }, content: [] }),
        t: zh,
    });
    assert.equal(stopped.state, 'stopped');
    assert.equal(stopped.summary, '已停止');

    const noMeta = buildQuotaToolModel({ phase: 'result', block: resultBlock(), t: zh });
    assert.equal(noMeta.meta, undefined);
    assert.equal(noMeta.summary, 'kimi-coding');
    assert.equal(noMeta.expandable, true);
});

test('render: preparing row has the title, readable status and no disclosure', () => {
    const html = renderCard({ phase: 'preparing', block: { phase: 'preparing' } });
    assert.match(html, /data-tool="query_model_quota"/);
    assert.match(html, /data-state="preparing"/);
    assert.match(html, /查询模型额度/);
    assert.match(html, /准备查询模型额度/);
    assert.equal(html.includes('aria-expanded'), false);
    assert.equal(html.includes('quota-board__tool-body'), false);
    assert.match(html, /quota-board__tool-icon/);
    const withCss = renderToStaticMarkup(createElement(QuotaToolRow, {
        phase: 'preparing',
        block: { phase: 'preparing' },
        useDisclosure: collapsed,
        inspect: undefined,
        locale: 'zh',
        t: createTranslator('zh'),
    }));
    assert.match(withCss, /<style>[\s\S]*--dsw-alias-state-business-primary[\s\S]*<\/style>/, 'theme tokens ship with the card');
});

test('render: running row shows the argument summary and expands to the formatted input', () => {
    const block = { phase: 'start', argsRaw: '{"provider":"kimi-coding","include_pricing":true}' };
    const collapsedHtml = renderCard({ phase: 'start', block, useDisclosure: collapsed });
    assert.match(collapsedHtml, /data-state="running"/);
    assert.match(collapsedHtml, /kimi-coding · 含价格/);
    assert.match(collapsedHtml, /aria-expanded="false"/);
    assert.equal(collapsedHtml.includes('quota-board__tool-body'), false);

    const expandedHtml = renderCard({ phase: 'start', block, useDisclosure: expanded });
    assert.match(expandedHtml, /aria-expanded="true"/);
    assert.match(expandedHtml, /quota-board__tool-raw-section/);
    assert.match(expandedHtml, /输入/);
    assert.match(expandedHtml, /&quot;provider&quot;: &quot;kimi-coding&quot;/);
});

test('render: successful result with meta renders readings, pricing, multipliers and inspect', () => {
    const meta = metaOf(richSnapshot(), { provider: 'kimi-coding', includePricing: true });
    const html = renderCard({
        block: resultBlock({ meta, argsRaw: '{"provider":"kimi-coding","include_pricing":true}' }),
        useDisclosure: expanded,
        inspect: () => undefined,
    });
    assert.match(html, /data-state="ok"/);
    assert.match(html, /Kimi Coding · 1 个窗口/);
    assert.match(html, /aria-expanded="true"/);
    assert.match(html, /Generated|生成于/);
    assert.match(html, /Kimi Coding/);
    assert.match(html, /kimi-coding/);
    assert.match(html, /正常/);
    assert.match(html, /套餐 pro/);
    assert.match(html, /凭据 oauth/);
    assert.match(html, /每周/, 'window id is localized from the shared dictionary');
    assert.match(html, /已用 35%/);
    assert.match(html, /剩余 \$65/);
    assert.match(html, /配速 43%/);
    assert.match(html, /配速预算剩余 18%/);
    assert.match(html, /起点为估算值/);
    assert.match(html, /role="progressbar"/);
    assert.match(html, /aria-valuenow="35"/);
    assert.match(html, /quota-board__tool-pace-line/);
    assert.match(html, /模型价格（每百万 token）/);
    assert.match(html, /kimi-k2/);
    assert.match(html, /1\.5/);
    assert.match(html, /官方|official/);
    assert.match(html, /模型倍率/);
    assert.match(html, /×1\.50/);
    assert.match(html, /查看/);
    assert.match(html, /dsw-icon-chevron-down-outline-regular/);
});

test('render: over-pace, exhausted and balance windows keep the panel reading semantics', () => {
    const snap = snapshot([{
        providerId: 'p',
        displayName: 'P',
        status: 'ok',
        fetchedAtMs: NOW,
        windows: [
            rateWindow('week', {
                usedPercent: 100,
                remaining: 0,
                windowStartMs: NOW - 3.5 * DAY,
                resetAtMs: NOW + 3.5 * DAY,
            }),
            { id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY' },
        ],
    }]);
    const meta = metaOf(snap);
    const html = renderCard({ block: resultBlock({ meta, argsRaw: '{}' }), useDisclosure: expanded });
    assert.match(html, /超配速/);
    assert.match(html, /窗口已用尽/);
    assert.match(html, /data-over-pace="true"/);
    assert.match(html, /width:100%/);
    assert.match(html, /left:50%/);
    assert.match(html, /¥66\.78/);
    assert.match(html, /data-kind="balance"/);
});

test('render: notices cover hidden providers, pricing omission, truncation and no-match', () => {
    const hiddenMeta = metaOf(snapshot([
        {
            providerId: 'a',
            displayName: 'A',
            status: 'ok',
            windows: [rateWindow('week')],
            pricing: [{ model: 'm', inputPer1M: 1, outputPer1M: 2, unit: 'USD' }],
            fetchedAtMs: NOW,
        },
        { providerId: 'b', displayName: 'B', status: 'no-credential', windows: [], fetchedAtMs: NOW },
    ]));
    const hiddenHtml = renderCard({ block: resultBlock({ meta: hiddenMeta, argsRaw: '{}' }), useDisclosure: expanded });
    assert.match(hiddenHtml, /1 个无凭据或无额度接口的供应商已隐藏/);
    assert.match(hiddenHtml, /有模型价格与倍率数据可展开（参数 include_pricing）/);
    assert.equal(hiddenHtml.includes('quota-board__tool-table'), false, 'prices stay hidden until requested');

    const providers = Array.from({ length: 15 }, (_unused, index) => ({
        providerId: `p${String(index)}`,
        displayName: `P${String(index)}`,
        status: 'ok',
        windows: [],
        fetchedAtMs: NOW,
    }));
    const cappedHtml = renderCard({
        block: resultBlock({ meta: metaOf(snapshot(providers)), argsRaw: '{}' }),
        useDisclosure: expanded,
    });
    assert.match(cappedHtml, /仅显示 12 \/ 15 个供应商/);

    const missing = metaOf(richSnapshot(), { provider: 'nope' });
    const missingHtml = renderCard({
        block: resultBlock({ meta: missing, argsRaw: '{"provider":"nope"}' }),
        useDisclosure: expanded,
    });
    assert.match(missingHtml, /未找到供应商/);
    assert.match(missingHtml, /没有匹配「nope」的供应商/);

    const emptyHtml = renderCard({
        block: resultBlock({ meta: metaOf(snapshot([])), argsRaw: '{}' }),
        useDisclosure: expanded,
    });
    assert.match(emptyHtml, /暂无可用额度读数/);
});

test('render: error results fall back to raw input and output text', () => {
    const meta = metaOf(richSnapshot());
    const html = renderCard({
        block: resultBlock({
            meta,
            isError: true,
            content: [{ type: 'text', text: 'HTTP 500: upstream exploded\nmore detail' }],
            argsRaw: '{"provider":"kimi-coding"}',
        }),
        useDisclosure: expanded,
    });
    assert.match(html, /data-state="error"/);
    assert.match(html, /HTTP 500: upstream exploded/);
    assert.match(html, /模型额度查询失败/);
    assert.match(html, /quota-board__tool-raw-section/);
    assert.match(html, /data-error="true"/);
    assert.equal(html.includes('quota-board__tool-table'), false);
    assert.match(html, /quota-board__tool-raw[^>]*>[\s\S]*&quot;provider&quot;: &quot;kimi-coding&quot;/);
});

test('render: stopped, missing meta, invalid meta, omitted meta and truncated calls use the fallback', () => {
    const stoppedHtml = renderCard({
        block: resultBlock({ isError: true, error: { name: 'Error', code: 'interrupted' }, content: [] }),
        useDisclosure: expanded,
    });
    assert.match(stoppedHtml, /data-state="stopped"/);
    assert.match(stoppedHtml, /已停止/);
    assert.match(stoppedHtml, /模型额度查询已中止/);

    const meta = metaOf(richSnapshot());
    for (const badMeta of [undefined, { v: 99 }, { v: 1, omitted: true }]) {
        const html = renderCard({
            block: resultBlock({ ...(badMeta !== undefined ? { meta: badMeta } : {}) }),
            useDisclosure: expanded,
        });
        assert.match(html, /quota-board__tool-raw-section/);
        assert.equal(html.includes('quota-board__tool-provider'), false, `meta ${JSON.stringify(badMeta)} must fall back`);
    }

    const cutCallHtml = renderCard({
        block: resultBlock({ meta, call: null, argsRaw: '{"provider":"kimi-coding"}' }),
        useDisclosure: expanded,
    });
    assert.equal(cutCallHtml.includes('quota-board__tool-provider'), false);
    assert.match(cutCallHtml, /模型额度看板/);
    assert.equal(cutCallHtml.includes('quota-board__tool-raw-label">输入'), false, 'no input is invented when the call head scrolled away');

    const noInspectHtml = renderCard({ block: resultBlock({ meta }), useDisclosure: expanded });
    assert.equal(noInspectHtml.includes('quota-board__tool-inspect'), false);
});

test('render: English locale renders English labels and time/percent formats', () => {
    const en = createTranslator('en');
    const meta = metaOf(richSnapshot(), { provider: 'kimi-coding', includePricing: true });
    const html = renderCard({
        block: resultBlock({ meta, argsRaw: '{"provider":"kimi-coding","include_pricing":true}' }),
        useDisclosure: expanded,
        t: en,
        locale: 'en',
        inspect: () => undefined,
    });
    assert.match(html, /Query model quota/);
    assert.match(html, /Kimi Coding · 1 windows/);
    assert.match(html, /Generated /);
    assert.match(html, /35% used/);
    assert.match(html, /\$65 left/);
    assert.match(html, /Pace 43%/);
    assert.match(html, /18% pace budget left/);
    assert.match(html, /Start is estimated/);
    assert.match(html, /Model pricing \(per million tokens\)/);
    assert.match(html, /Model rate multipliers/);
    assert.match(html, /Inspect/);
});

test('formatCardTime: valid timestamps format and bad ones show a dash', () => {
    assert.notEqual(formatCardTime(NOW, 'zh'), '—');
    assert.notEqual(formatCardTime(NOW, 'en'), '—');
    assert.equal(formatCardTime(Number.NaN, 'zh'), '—');
});
