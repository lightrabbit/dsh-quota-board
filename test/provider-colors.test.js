/**
 * 供应商识别色：已知族、确定性回退，以及让徽标与圆环保持一致的
 * 单一来源规则。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    hashProviderId,
    hasKnownColor,
    KNOWN_HUE_IDS,
    PROVIDER_COLOR_FALLBACK,
    providerColor,
} from '../dist-test/client/provider-colors.js';

const HEX = /^#[0-9a-f]{6}$/i;

test('colors: every known family has a well-formed hex', () => {
    assert.ok(KNOWN_HUE_IDS.length > 10);
    for (const id of KNOWN_HUE_IDS) {
        assert.match(providerColor(id), HEX, `${id} has no valid color`);
        assert.equal(hasKnownColor(id), true, `${id} should be a hand-picked family`);
    }
});

test('colors: the families the user named get exactly the requested hues', () => {
    assert.equal(providerColor('openai-codex'), '#10a37f');
    assert.equal(providerColor('deepseek'), '#4d6bfe');
    assert.equal(providerColor('kimi-coding'), '#8b5cf6');
    assert.equal(providerColor('minimax-cn'), '#ef4444');
    assert.equal(providerColor('qwenwork'), '#06b6d4');
    assert.equal(providerColor('zai'), '#6366f1');
    // 族名拼写一致，因此同一账户的色相永远不会变。
    assert.equal(providerColor('deepseek-official'), providerColor('deepseek'));
    assert.equal(providerColor('qwenwork-intl'), providerColor('qwenwork'));
    assert.equal(providerColor('zai-coding-cn'), providerColor('zai'));
});

test('colors: an unknown id gets a deterministic color from the 8-color ring', () => {
    const unknown = 'my-private-gateway';
    assert.equal(hasKnownColor(unknown), false);
    const color = providerColor(unknown);
    assert.match(color, HEX);
    assert.ok(PROVIDER_COLOR_FALLBACK.includes(color), `${color} is not from the fallback ring`);
    assert.equal(providerColor(unknown), color, 'the same id always hashes to the same hue');
    // 不是每个未知 id 都需要独立颜色，但必须用满调色板。
    const seen = new Set();
    for (let index = 0; index < 64; index += 1) seen.add(providerColor(`gateway-${String(index)}`));
    assert.ok(seen.size >= 4, `the fallback ring should spread ids, saw ${String(seen.size)} hues`);
});

test('colors: the fallback ring is exactly the documented 8 colors', () => {
    assert.equal(PROVIDER_COLOR_FALLBACK.length, 8);
    for (const color of PROVIDER_COLOR_FALLBACK) assert.match(color, HEX);
    assert.equal(new Set(PROVIDER_COLOR_FALLBACK).size, 8, 'the ring has no duplicate hue');
});

test('hash: raw, stable and bounded (normalization happens in providerColor)', () => {
    assert.equal(hashProviderId('abc'), hashProviderId('abc'));
    assert.notEqual(hashProviderId('abc'), hashProviderId('abd'));
    // providerColor 先转小写，因此大小写永远不会改变可见色相。
    assert.equal(providerColor('ABC'), providerColor('abc'));
    assert.ok(Number.isInteger(hashProviderId('')), 'an empty id still hashes');
    assert.ok(hashProviderId('x') >= 0);
});

test('colors: whitespace and case in the input do not change the result', () => {
    assert.equal(providerColor('  Kimi-Coding  '), providerColor('kimi-coding'));
});
