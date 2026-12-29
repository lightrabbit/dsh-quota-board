/**
 * 从 Host 的 LLM 注册表读取 QwenWork 模型计费倍率。
 *
 * 连接器把每个模型的倍率拼在模型描述符标签里发布出来
 * （例如 `高级 · x1.00 · 默认`），所以本模块把文本解析回
 * 数字。下面用到的每种文本形状都取自
 * `dsh-qwenwork-connect/lib/models.js` 里的 `displayName()` 与 `formatRate()`。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    parseModelLabel,
    parseRateMultipliers,
    parseRateLabel,
    readQwenworkRateMultipliers,
} from '../dist/host/qwenwork-multipliers.js';

test('multipliers: the connector’s label forms parse back to numbers', () => {
    assert.equal(parseRateLabel('高级 · x1.00 · 默认'), 1);
    assert.equal(parseRateLabel('闪速 · x0.10'), 0.1);
    assert.equal(parseRateLabel('专业 · x1.10 · 推荐'), 1.1);
    assert.equal(parseRateLabel('x0.00'), 0);
    assert.equal(parseRateLabel('基础 · 免费'), 0, 'the connector renders a zero rate as 免费');
    assert.equal(parseRateLabel('视觉 · 1M · x1.00'), 1, 'the description form parses too');
});

test('multipliers: a label with no rate yields undefined (never a guessed number)', () => {
    for (const label of ['高级', '', 'x', 'x-1.00', 'xx1.00', '限时 x 优惠']) {
        assert.equal(parseRateLabel(label), undefined, `${JSON.stringify(label)} must not invent a rate`);
    }
});

test('multipliers: the model label is the segment before the rate', () => {
    assert.equal(parseModelLabel('高级 · x1.00 · 默认', 'pro'), '高级');
    assert.equal(parseModelLabel('qwen-flash · x0.10', 'flash'), 'qwen-flash');
    assert.equal(parseModelLabel(' · x1.00', 'fallback'), 'fallback');
    assert.equal(parseModelLabel('', 'fallback'), 'fallback');
});

test('multipliers: descriptors become one row each, in registry order', () => {
    const rows = parseRateMultipliers([
        { id: 'pro', name: '高级 · x1.00 · 默认', description: '视觉 · 1M · x1.00' },
        { id: 'flash', name: '闪速 · x0.10', description: '仅文本 · 1M · x0.10' },
        { id: 'free-one', name: '体验 · 免费' },
    ]);
    assert.deepEqual(rows, [
        { model: '高级', rate: 1 },
        { model: '闪速', rate: 0.1 },
        { model: '体验', rate: 0 },
    ]);
});

test('multipliers: the description is a second chance when the name omits the rate', () => {
    const rows = parseRateMultipliers([
        { id: 'm', name: '仅名称', description: '视觉 · 1M · x1.10' },
    ]);
    assert.deepEqual(rows, [{ model: '仅名称', rate: 1.1 }]);
});

test('multipliers: unusable descriptors are skipped, not guessed', () => {
    const rows = parseRateMultipliers([
        { id: 'no-rate', name: 'no rate here' },
        { name: 'x1.00' }, // 缺少 id ⇒ 没有兜底标签
        { id: 'ok', name: 'ok · x0.50' },
        { id: 'dup', name: 'ok · x9.99' }, // 重复的模型标签
        'not an object',
    ]);
    assert.deepEqual(rows, [{ model: 'ok', rate: 0.5 }]);
});

test('multipliers: reading the registry degrades to empty on every failure shape', async () => {
    // 完全没有 `llm` 服务。
    assert.deepEqual(await readQwenworkRateMultipliers({ get: () => undefined }, 'qwenwork'), []);
    // `llm` 服务存在但没有 `listModels` 方法。
    assert.deepEqual(await readQwenworkRateMultipliers({ get: () => ({}) }, 'qwenwork'), []);
    // `listModels` 抛错（连接器 `shim` 未就绪路径会从 `resolveApiKey` 抛出）。
    const throwing = { get: () => ({ listModels: async () => { throw new Error('chat shim is not ready'); } }) };
    assert.deepEqual(await readQwenworkRateMultipliers(throwing, 'qwenwork'), []);
    // `listModels` 返回非数组值。
    assert.deepEqual(await readQwenworkRateMultipliers({ get: () => ({ listModels: async () => null }) }, 'qwenwork'), []);
    // `ctx` 查询服务时抛错的场景（访问未注入的属性）。
    const hostile = { get() { throw new Error('cannot get property'); } };
    assert.deepEqual(await readQwenworkRateMultipliers(hostile, 'qwenwork'), []);
});

test('multipliers: a working registry yields rows for the requested provider only', async () => {
    const calls = [];
    const ctx = {
        get: name => (name === 'llm'
            ? {
                    listModels: async (provider) => {
                        calls.push(provider);
                        return [{ id: 'pro', name: '高级 · x1.00 · 默认' }, { id: 'flash', name: '闪速 · x0.10' }];
                    },
                }
            : undefined),
    };
    const rows = await readQwenworkRateMultipliers(ctx, 'qwenwork-intl');
    assert.deepEqual(calls, ['qwenwork-intl'], 'the provider route passed through unchanged');
    assert.deepEqual(rows, [
        { model: '高级', rate: 1 },
        { model: '闪速', rate: 0.1 },
    ]);
});
