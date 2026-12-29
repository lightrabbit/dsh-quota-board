/**
 * 徽标 tooltip 的 SSR 与编译后接线：
 * - 徽标触发元素可聚焦、没有原生 `title`，且不会把已关闭的 tooltip
 *   或 tooltip 文本泄漏进它的可访问名称；
 * - 编译后的组件接好 Floating UI 的 portal/autoUpdate/offset/flip/
 *   shift/size 与 hover/focus/Escape/role 原语（行为本身由浏览器
 *   视觉 QA 针对随包 bundle 验证）；
 * - 内容渲染器只输出纯文本与语义化表格。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
    BADGE_TOOLTIP_CLOSE_DELAY_MS,
    BADGE_TOOLTIP_OPEN_DELAY_MS,
    BadgeTooltip,
    BadgeTooltipContent,
} from '../dist-test/client/BadgeTooltip.js';

const BADGE = {
    id: 'pricing-period',
    text: '谷',
    tooltip: '当前：谷\n高峰窗口：工作日 09:00–12:00、14:00–18:00（北京时间）',
    table: {
        caption: '官方价格（CNY / 每百万 token）',
        columns: ['模型', '时段', '缓存未命中'],
        rows: [['Flash', '谷', '1'], ['Pro', '峰', '9']],
    },
};

test('badge tooltip trigger: focusable, no native title, closed SSR carries no tooltip role', () => {
    const html = renderToStaticMarkup(createElement(BadgeTooltip, { badge: BADGE }));
    assert.equal(html, '<span class="quota-board__badge" data-badge-id="pricing-period" tabindex="0">谷</span>');
    assert.equal(html.includes('title='), false);
    assert.equal(html.includes('aria-describedby'), false);
    assert.equal(html.includes('role="tooltip"'), false);
    assert.equal(html.includes('quota-board__badge-tooltip'), false);
    assert.equal(html.includes('官方价格'), false);
});

test('badge tooltip content: text + semantic table, no HTML/style/component injection', () => {
    const html = renderToStaticMarkup(createElement(BadgeTooltipContent, {
        badge: {
            ...BADGE,
            tooltip: '当前：<b>谷</b>',
            table: {
                ...BADGE.table,
                caption: '<img src=x onerror=alert(1)>',
                rows: [['<script>alert(1)</script>', '谷', '1']],
            },
        },
    }));
    assert.match(html, /class="quota-board__badge-tooltip-content"/);
    assert.match(html, /当前：&lt;b&gt;谷&lt;\/b&gt;/);
    assert.match(html, /<table class="quota-board__badge-table">/);
    assert.match(html, /<caption>&lt;img src=x onerror=alert\(1\)&gt;<\/caption>/);
    assert.match(html, /<td>&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/td>/);
    assert.equal(html.includes('<b>谷</b>'), false);
    assert.equal(html.includes('<img'), false);
    assert.equal(html.includes('<script'), false);
    assert.equal(html.includes('style='), false);
    assert.equal(html.includes('dangerouslySetInnerHTML'), false);
});

test('badge tooltip: Floating UI primitives are compiled in, not hand-rolled', () => {
    assert.equal(BADGE_TOOLTIP_OPEN_DELAY_MS, 220);
    assert.equal(BADGE_TOOLTIP_CLOSE_DELAY_MS, 100);
    const compiled = readFileSync(new URL('../dist-test/client/BadgeTooltip.js', import.meta.url), 'utf8');
    for (const primitive of [
        'FloatingPortal',
        'autoUpdate',
        'offset',
        'flip',
        'shift',
        'size',
        'useHover',
        'useFocus',
        'useDismiss',
        'useRole',
        'safePolygon',
        'whileElementsMounted',
    ]) {
        assert.match(compiled, new RegExp(`\\b${primitive}\\b`), `${primitive} must be wired in`);
    }
    assert.match(compiled, /role:\s*["']tooltip["']/);
    assert.match(compiled, /escapeKey:\s*true/);
    assert.match(compiled, /visibleOnly:\s*false/);
    assert.match(compiled, /whileElementsMounted:\s*autoUpdate/);
    assert.match(compiled, /delay:\s*\{\s*open:/);
    assert.equal(compiled.includes('dangerouslySetInnerHTML'), false);
    assert.equal(compiled.includes('innerHTML'), false);
});
