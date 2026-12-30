/**
 * 内置适配器注册、路由匹配、可信 baseURL 规则与别名折叠。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';

import { createBuiltInAdapters } from '../dist/host/builtin-adapters.js';
import { QuotaAdapterTable } from '../dist/core/adapter-registry.js';
import { foldAliasRoutes } from '../dist/core/fold.js';

const fakeCtx = { get: () => undefined };

const builtins = createBuiltInAdapters(fakeCtx);
const table = new QuotaAdapterTable();
for (const adapter of builtins.adapters) table.registerBuiltin(adapter);

test('builtins: every provider has one implementation file under core/providers', () => {
    const files = readdirSync(new URL('../src/core/providers/', import.meta.url)).sort();
    for (const expected of [
        'codex.ts',
        'deepseek.ts',
        'glm.ts',
        'kimi.ts',
        'minimax.ts',
        'moonshot.ts',
        'opencode-go.ts',
        'openrouter.ts',
        'qwenwork.ts',
        'siliconflow.ts',
        'zenmux.ts',
    ]) {
        assert.ok(files.includes(expected), `missing provider file ${expected}`);
    }
    assert.equal(files.includes('deepseek.ts'), true);
});

test('builtins: 13 generic providers + QwenWork + Codex register in one table', () => {
    assert.equal(builtins.adapters.length, 15);
    assert.deepEqual(table.list().map(adapter => adapter.id), [
        'deepseek',
        'moonshot-cn',
        'moonshot-intl',
        'kimi-coding',
        'glm-cn',
        'glm-intl',
        'opencode-go',
        'minimax-cn',
        'minimax-intl',
        'openrouter',
        'siliconflow-cn',
        'siliconflow-intl',
        'zenmux',
        'qwenwork',
        'openai-codex',
    ]);
    for (const adapter of builtins.adapters) {
        assert.equal(adapter.rowGroup, undefined, 'built-in adapters do not use rowGroup');
        assert.equal(adapter.apiVersion, 1);
        assert.equal(typeof adapter.read, 'function');
        assert.ok(adapter.id.length > 0);
        assert.ok(adapter.displayName.length > 0);
        assert.ok(Array.isArray(adapter.match.routeIds));
        assert.equal('allowedOrigins' in adapter, false, 'the removed origin-gate prototype must not return');
    }
});

test('builtins: exact routeIds win and baseURLRules infer custom ids over https only', () => {
    assert.equal(table.resolveAdapter('deepseek-official')?.id, 'deepseek');
    assert.equal(table.resolveAdapter('siliconflow')?.id, 'siliconflow-cn');
    assert.equal(table.resolveAdapter('siliconflow-cn')?.id, 'siliconflow-cn');
    assert.equal(table.resolveAdapter('qwenwork')?.id, 'qwenwork');
    assert.equal(table.resolveAdapter('qwenwork-intl')?.id, 'qwenwork');
    assert.equal(table.resolveAdapter('openai-codex')?.id, 'openai-codex');
    // 仅用于计费族归属的路由永远不会被直接探测。
    assert.equal(table.isFamilyOnlyRoute('deepseek-account'), true);
    assert.equal(table.resolveAdapter('deepseek-account'), undefined);
    assert.equal(table.familyForRoute('deepseek-account'), 'deepseek');

    // 自定义路由 id 走可信的 https baseURL 规则。
    assert.equal(table.resolveAdapter('my-kimi', 'https://api.kimi.com/coding/v1')?.id, 'kimi-coding');
    assert.equal(table.resolveAdapter('my-zai', 'https://api.z.ai/api/paas/v4')?.id, 'glm-intl');
    assert.equal(table.resolveAdapter('my-moonshot', 'https://api.moonshot.cn/v1')?.id, 'moonshot-cn');
    assert.equal(table.resolveAdapter('my-sf', 'https://api.siliconflow.com/v1')?.id, 'siliconflow-intl');
    // http 不受信任。
    assert.equal(table.resolveAdapter('my-kimi', 'http://api.kimi.com/coding/v1'), undefined);
    assert.equal(table.resolveAdapter('unknown', 'https://gateway.example.com/v1'), undefined);
    // chatgpt.com 保持缺失：Codex 只走 RPC。
    assert.equal(table.resolveAdapter('custom-codex', 'https://chatgpt.com/backend-api'), undefined);
});

test('alias folding: dormant catalog alias folds into a live route of the same family', () => {
    const folded = foldAliasRoutes([
        { id: 'my-zai', live: true, baseURL: 'https://api.z.ai/api/paas/v4' },
        { id: 'zai', live: false },
    ], table);
    assert.deepEqual(folded.map(route => route.id), ['my-zai']);

    // 同一计费族的两个活跃路由属于两个不同账户，二者都会保留。
    assert.deepEqual(foldAliasRoutes([
        { id: 'zai', live: true },
        { id: 'zai-coding', live: true },
    ], table).map(route => route.id), ['zai', 'zai-coding']);

    // 没有 `baseURL` 时自定义 id 无法判定计费族归属，因此没有路由被折叠。
    assert.equal(foldAliasRoutes([
        { id: 'my-zai', live: true },
        { id: 'zai', live: false },
    ], table).length, 2);
});

test('alias folding: a dormant family-only route folds behind its live family route', () => {
    const folded = foldAliasRoutes([
        { id: 'deepseek', live: true },
        { id: 'deepseek-account', live: false },
    ], table);
    assert.deepEqual(folded.map(route => route.id), ['deepseek']);
});

test('cleanup: disposing the built-in set releases the Codex connector handle', async () => {
    await builtins.dispose();
});
