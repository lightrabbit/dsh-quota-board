/**
 * 通知名称摘要：折叠行的悬停提示文案。
 *
 * 要紧的性质有两个：名称数量保持紧凑；即使机器上有几十个没有凭据的
 * 供应商，也绝不能产出长度没有上限的标题。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { NOTICE_NAME_LIMIT, summarizeProviderNames } from '../dist-test/client/notices.js';

const names = count => Array.from({ length: count }, (_unused, index) => `Provider ${String(index)}`);

test('notice: names are joined with the locale separator', () => {
    assert.equal(summarizeProviderNames(['A', 'B', 'C'], 'zh'), 'A、B、C');
    assert.equal(summarizeProviderNames(['A', 'B', 'C'], 'en'), 'A, B, C');
});

test('notice: empty and blank-only lists produce an empty title', () => {
    assert.equal(summarizeProviderNames([], 'zh'), '');
    assert.equal(summarizeProviderNames(['  ', ''], 'en'), '');
});

test('notice: the limit is inclusive and the remainder is counted', () => {
    assert.equal(NOTICE_NAME_LIMIT, 20);
    const twenty = names(20);
    assert.equal(summarizeProviderNames(twenty, 'en').includes('more'), false, 'exactly the limit fits');
    const twentyOne = names(21);
    const zh = summarizeProviderNames(twentyOne, 'zh');
    assert.ok(zh.endsWith('等 1 家'), `zh truncation suffix: ${zh}`);
    assert.ok(zh.startsWith('Provider 0、Provider 1'), 'the first names survive');
    assert.equal(zh.includes('Provider 20'), false, 'the overflow name is not spelled out');
    const en = summarizeProviderNames(twentyOne, 'en');
    assert.ok(en.endsWith('and 1 more'), `en truncation suffix: ${en}`);
});

test('notice: a hundred names still yields a bounded title', () => {
    const zh = summarizeProviderNames(names(100), 'zh');
    assert.equal(zh.includes('等 80 家'), true);
    const spelled = zh.split('、').length;
    assert.ok(spelled <= NOTICE_NAME_LIMIT + 1, `too many names spelled out: ${String(spelled)}`);
    assert.ok(zh.length < 600, `title unbounded: ${String(zh.length)}`);
});

test('notice: a caller may tighten the limit, but never to zero', () => {
    assert.equal(summarizeProviderNames(['A', 'B', 'C'], 'en', 1), 'A and 2 more');
    assert.equal(summarizeProviderNames(['A', 'B'], 'en', 0), 'A and 1 more', 'a zero limit is clamped to one');
    assert.equal(summarizeProviderNames(['A', 'B'], 'en', 5), 'A, B');
});
