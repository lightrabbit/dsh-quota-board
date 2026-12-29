/**
 * Client 半入口接线：页面加载路径（`apply`）立即开始读取看板，
 * 并把额度看板贡献到 DSH 0.3.0 的 Session 面板分栏槽位——
 * 而不是旧的整框浮层。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
    apply,
    LOCALE_NAMESPACE,
    SECTION_ID,
    SECTION_ORDER,
    SECTION_SLOT,
    TOOL_VIEW_KEY,
    TOOL_VIEW_SLOT,
} from '../dist-test/client/main.js';
import { createTranslator } from '../dist-test/client/messages.js';

/** 合成的 Cordis client 上下文：locale + slots，正是 Client 半所消费的内容。 */
function clientContext(initialLocale = 'en') {
    const registrations = [];
    const disposers = [];
    let active = initialLocale;
    const ctx = {
        effect(callback) {
            const dispose = callback();
            if (typeof dispose === 'function') disposers.push(dispose);
            return () => {
                if (typeof dispose === 'function') dispose();
            };
        },
        locale: {
            register: () => () => undefined,
            getSnapshot: () => ({ active }),
            subscribe: () => () => undefined,
        },
        slots: {
            inject(_name, callback) {
                callback();
            },
            register(options, component) {
                registrations.push({ options, component });
                return () => undefined;
            },
        },
    };
    return {
        ctx,
        registrations,
        disposers,
        setLocale(next) { active = next; },
    };
}

function overviewBody(providers) {
    return JSON.stringify({ version: 1, generatedAtMs: Date.now(), providers });
}

test('client entry: the board is read as soon as the client half loads', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (input) => {
        calls.push(String(input));
        return new Response(
            overviewBody([{ providerId: 'kimi-coding', displayName: 'Kimi', status: 'ok', windows: [], fetchedAtMs: 1 }]),
            { status: 200, headers: { 'content-type': 'application/json' } },
        );
    };
    try {
        const { ctx, registrations, disposers } = clientContext();
        apply(ctx);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(registrations.length, 2, 'the quota section and the tool view each mount once');
        const section = registrations.find(entry => entry.options.name === SECTION_SLOT);
        assert.ok(section !== undefined, 'the quota section registration exists');
        assert.equal(section.options.id, SECTION_ID);
        assert.equal(section.options.order, SECTION_ORDER);
        assert.notEqual(SECTION_SLOT, 'shell.overlay', 'the old frame-wide overlay seat is gone');
        // 整条页面加载路径：无点击、无浮层、无刷新 POST。
        assert.deepEqual(calls, ['api/dsh-quota-board/overview'], 'one overview read on load');
        for (const dispose of disposers) dispose();
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('client entry: applies cleanly without window and wires localStorage-backed showGithubLink to panel and settings', () => {
    const { ctx, disposers, registrations } = clientContext();
    apply(ctx);
    try {
        const section = registrations.find(entry => entry.options.name === SECTION_SLOT);
        assert.equal(typeof section?.component, 'function');
        assert.equal(typeof window, 'undefined', 'Node test has no window so storage sync listener safely no-ops');
    }
    finally {
        for (const dispose of disposers) dispose();
    }

    const mainJs = readFileSync(new URL('../dist-test/client/main.js', import.meta.url), 'utf8');
    assert.match(mainJs, /createShowGithubLinkPreference\(storage\)/, 'shared preference store created from browser storage');
    assert.match(mainJs, /useSyncExternalStore\(githubLinkPref\.subscribe, githubLinkPref\.getSnapshot, githubLinkPref\.getSnapshot\)/, 'Section subscribes to shared preference');
    assert.match(mainJs, /showGithubLink: showGithubLink/, 'Section passes live showGithubLink into QuotaPanel');
    assert.match(mainJs, /registerQuotaSettings\(inner, LOCALE_NAMESPACE, settingsLabel, githubLinkPref\)/, 'same preference instance is passed to settings card');
    assert.match(mainJs, /window\.addEventListener\(['"]storage['"], onStorage\)/, 'cross-tab storage listener attached');
    assert.match(mainJs, /window\.removeEventListener\(['"]storage['"], onStorage\)/, 'cross-tab storage listener removed on dispose');
});

test('client entry: the section label follows the active locale', () => {
    const { ctx, registrations, disposers, setLocale } = clientContext('en');
    try {
        apply(ctx);
        const section = registrations.find(entry => entry.options.name === SECTION_SLOT);
        const label = section.options.label;
        assert.equal(typeof label, 'function', 'the label is a function so the panel re-resolves it on locale change');
        assert.equal(label(), 'Quota panel');
        setLocale('zh-CN');
        assert.equal(label(), '额度面板');
    }
    finally {
        for (const dispose of disposers) dispose();
    }
});

test('client entry: the registered component renders a Session panel section, not a floating entry', async () => {
    const originalFetch = globalThis.fetch;
    const now = Date.now();
    const DAY = 86_400_000;
    globalThis.fetch = async () => new Response(
        overviewBody([
            {
                providerId: 'kimi-coding',
                displayName: 'Kimi',
                status: 'ok',
                windows: [{
                    id: 'week',
                    label: 'week',
                    kind: 'rate',
                    usedPercent: 25,
                    windowLengthMs: 7 * DAY,
                    windowStartMs: now - 3 * DAY,
                    resetAtMs: now + 4 * DAY,
                }],
                fetchedAtMs: now,
            },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
    );
    try {
        const { ctx, registrations, disposers } = clientContext();
        apply(ctx);
        await new Promise(resolve => setImmediate(resolve));
        const section = registrations.find(entry => entry.options.name === SECTION_SLOT);
        const Section = section.component;
        const html = renderToStaticMarkup(createElement(Section));
        assert.match(html, /class="quota-board__section"/, 'the section body renders');
        assert.match(html, /data-session-panel-row/, 'rows use the Session panel row marks');
        assert.match(html, /data-provider="kimi-coding"/);
        assert.match(html, /Kimi/, 'the host snapshot is already rendered on first paint');
        assert.equal(html.includes('quota-board__fab'), false, 'no floating trigger remains');
        assert.equal(html.includes('role="dialog"'), false, 'no separate popover remains');
        for (const dispose of disposers) dispose();
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('client entry: query_model_quota is registered as a keyed tool view with the shared locale namespace', () => {
    const { ctx, disposers, registrations } = clientContext();
    apply(ctx);
    try {
        const toolView = registrations.find(entry => entry.options.name === TOOL_VIEW_SLOT);
        assert.ok(toolView !== undefined, 'tool.call.toolview registration exists');
        assert.equal(toolView.options.key, TOOL_VIEW_KEY);
        assert.equal(toolView.options.locale, LOCALE_NAMESPACE);
        assert.equal(typeof toolView.component, 'function');
    }
    finally {
        for (const dispose of disposers) dispose();
    }
});

test('client entry: the tool view wrapper injects the active locale and renders the card', () => {
    const { ctx, disposers, registrations, setLocale } = clientContext('zh-CN');
    apply(ctx);
    try {
        const toolView = registrations.find(entry => entry.options.name === TOOL_VIEW_SLOT);
        const props = {
            phase: 'preparing',
            block: { phase: 'preparing' },
            useDisclosure: () => ({ expanded: false, setExpanded: () => undefined, toggle: () => undefined }),
            t: createTranslator('zh'),
        };
        const zhHtml = renderToStaticMarkup(createElement(toolView.component, props));
        assert.match(zhHtml, /查询模型额度/);
        assert.match(zhHtml, /data-tool="query_model_quota"/);
        setLocale('en-US');
        const enHtml = renderToStaticMarkup(createElement(toolView.component, { ...props, t: createTranslator('en') }));
        assert.match(enHtml, /Query model quota/);
    }
    finally {
        for (const dispose of disposers) dispose();
    }
});
