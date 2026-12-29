/**
 * Cordis `quotaAdapters` 注册服务：校验/冲突 fail-closed、幂等 disposer、
 * 调用方 fiber 卸载自动注销、晚注册下一轮生效，以及根入口提供内置适配器。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import * as pluginModule from '../dist/index.js';
import { QuotaAdaptersService } from '../dist/host/quota-adapters.js';
import { QuotaService } from '../dist/host/quota-service.js';

const NOW = Date.UTC(2026, 11, 24, 12);

function makeAdapter(id, routeIds, overrides = {}) {
    return {
        apiVersion: 1,
        id,
        displayName: `Adapter ${id}`,
        match: { routeIds },
        async read() {
            return { quotas: [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 1, unit: 'USD' }] };
        },
        ...overrides,
    };
}

async function withService(run) {
    const root = new Context();
    const fiber = await root.plugin(QuotaAdaptersService);
    try {
        await run(root, root.get('quotaAdapters'));
    }
    finally {
        await fiber.dispose();
    }
}

async function withHostContext(routes, run) {
    const root = new Context();
    await root.plugin({
        name: 'test-host',
        apply(inner) {
            inner.provide('llm', {
                listProviders: () => routes.map(id => ({ id, name: id })),
                listConfigurableProviders: () => [],
            });
            inner.provide('credentials', {
                async readRecord() { return { kind: 'api-key', key: 'fixture-key' }; },
                async resolve() { return { value: 'fixture-key' }; },
            });
        },
    });
    const serviceFiber = await root.plugin(QuotaAdaptersService);
    try {
        await run(root, root.get('quotaAdapters'));
    }
    finally {
        await serviceFiber.dispose();
        await root.fiber.dispose();
    }
}

test('registry: register validates structure and returns an idempotent disposer', async () => {
    await withService(async (_root, registry) => {
        const adapter = makeAdapter('base', ['route-a'], {
            match: {
                routeIds: ['route-a'],
                familyOnlyRouteIds: ['route-a-dormant'],
                baseURLRules: [{ host: 'api.example.test', pathPrefix: '/v1' }],
            },
        });
        const dispose = registry.register(adapter);
        assert.deepEqual(registry.list().map(item => item.id), ['base']);
        assert.equal(registry.resolveAdapter('route-a'), adapter);
        assert.equal(registry.resolveAdapter('route-a-dormant'), undefined);
        assert.equal(registry.isFamilyOnlyRoute('route-a-dormant'), true);
        assert.equal(registry.familyForRoute('route-a-dormant'), 'base');
        assert.equal(registry.resolveAdapter('custom', 'https://api.example.test/v1/x'), adapter);
        assert.equal(registry.resolveAdapter('custom', 'https://api.example.test/v1x'), undefined);
        assert.equal(registry.resolveAdapter('custom', 'http://api.example.test/v1/x'), undefined);

        dispose();
        dispose();
        assert.deepEqual(registry.list(), []);
        // 移除后，同一 id/路由可以重新注册，且不带任何过期占位。
        const again = registry.register(makeAdapter('base', ['route-a']));
        assert.deepEqual(registry.list().map(item => item.id), ['base']);
        again();
    });
});

test('registry: duplicate ids and route/baseURL conflicts fail closed without mutating state', async () => {
    await withService(async (_root, registry) => {
        const base = makeAdapter('base', ['r1', 'r2'], {
            match: {
                routeIds: ['r1', 'r2'],
                familyOnlyRouteIds: ['r1-family'],
                baseURLRules: [{ host: 'api.example.test', pathPrefix: '/api' }],
            },
        });
        registry.register(base);

        const attempts = [
            [makeAdapter('base', ['r3']), /额度适配器 id 重复/],
            [makeAdapter('other', ['r1']), /路由冲突/],
            [makeAdapter('other', ['r1-family']), /路由冲突/],
            [makeAdapter('other', ['ok'], {
                match: { routeIds: ['ok'], baseURLRules: [{ host: 'api.example.test', pathPrefix: '/api/sub' }] },
            }), /baseURL 规则冲突/],
            [makeAdapter('other', ['ok'], {
                match: { routeIds: ['ok'], baseURLRules: [{ host: 'api.example.test', pathPrefix: '' }] },
            }), /baseURL 规则冲突/],
            [makeAdapter('other', ['ok'], {
                match: { routeIds: ['ok'], baseURLRules: [{ host: 'api.example.test', pathPrefix: '/apiary' }] },
            }), undefined],
        ];
        for (const [candidate, pattern] of attempts) {
            if (pattern === undefined) {
                const dispose = registry.register(candidate);
                dispose();
                continue;
            }
            assert.throws(() => registry.register(candidate), pattern);
        }
        assert.deepEqual(registry.list().map(item => item.id), ['base']);
    });
});

test('registry: invalid adapter structures are rejected fail-closed', async () => {
    await withService(async (_root, registry) => {
        const invalid = [
            null,
            {},
            { apiVersion: 2, id: 'x', displayName: 'X', match: { routeIds: ['x'] }, read() {} },
            { apiVersion: 1, id: '', displayName: 'X', match: { routeIds: ['x'] }, read() {} },
            { apiVersion: 1, id: 'x', displayName: '', match: { routeIds: ['x'] }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x'] } },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: 'x' }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x', 'x'] }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x'], familyOnlyRouteIds: ['x'] }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x'], baseURLRules: [{ host: 'https://a', pathPrefix: '' }] }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x'], baseURLRules: [{ host: 'a.test', pathPrefix: '/x/' }] }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x'], baseURLRules: [{ host: 'a.test', pathPrefix: '/x' }, { host: 'a.test', pathPrefix: '/x' }] }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x'] }, credential: { allowOAuth: 'yes' }, read() {} },
            { apiVersion: 1, id: 'x', displayName: 'X', match: { routeIds: ['x'] }, credential: { envFallback: [''] }, read() {} },
        ];
        for (const candidate of invalid) {
            assert.throws(() => registry.register(candidate), /无效的额度适配器/);
        }
        assert.deepEqual(registry.list(), []);
    });
});

test('registry: a caller plugin fiber unload automatically unregisters its adapter', async () => {
    await withService(async (root, registry) => {
        const caller = {
            name: 'external-adapter-plugin',
            inject: ['quotaAdapters'],
            apply(ctx) {
                ctx.quotaAdapters.register(makeAdapter('external', ['external-route']));
            },
        };
        const fiber = await root.plugin(caller);
        assert.deepEqual(registry.list().map(item => item.id), ['external']);
        await fiber.dispose();
        assert.deepEqual(registry.list(), [], 'unloading the registering fiber removes its adapter');
        // 重新加载同一调用方插件可行，因为占位已被释放。
        const again = await root.plugin(caller);
        assert.deepEqual(registry.list().map(item => item.id), ['external']);
        await again.dispose();
    });
});

test('late registration: newly registered adapter takes effect on the next refresh cycle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-late-'));
    try {
        await withHostContext(['late-route'], async (root, registry) => {
            const service = new QuotaService(root, {
                snapshotDir: dir,
                manual: true,
                now: () => NOW,
            });
            const first = await service.refresh(true);
            assert.equal(first.providers[0].status, 'no-api');

            const caller = {
                name: 'late-adapter-plugin',
                inject: ['quotaAdapters'],
                apply(ctx) {
                    ctx.quotaAdapters.register(makeAdapter('late', ['late-route'], {
                        async read() {
                            return {
                                planName: 'Late Plan',
                                quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 30 }],
                                badges: [{ id: 'b', text: '谷' }],
                            };
                        },
                    }));
                },
            };
            const fiber = await root.plugin(caller);
            const second = await service.refresh(true);
            assert.equal(second.providers[0].status, 'ok');
            assert.equal(second.providers[0].planName, 'Late Plan');
            assert.equal(second.providers[0].windows[0].usedPercent, 30);
            assert.equal(second.providers[0].badges[0].text, '谷');
            assert.deepEqual(registry.list().map(item => item.id), ['late']);

            await fiber.dispose();
            const third = await service.refresh(true);
            assert.equal(third.providers[0].status, 'no-api');
            service.dispose();
        });
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('registry: rowGroup is validated and unique across adapters, and released by its disposer', async () => {
    await withService(async (_root, registry) => {
        const grouped = makeAdapter('grouped', ['group-a', 'group-b'], { rowGroup: 'shared-account' });
        const dispose = registry.register(grouped);
        assert.equal(grouped.rowGroup, 'shared-account');
        assert.equal(registry.resolveAdapter('group-a'), grouped);
        assert.equal(registry.resolveAdapter('group-b'), grouped);

        for (const candidate of [
            makeAdapter('bad-empty', ['bad-1'], { rowGroup: '' }),
            makeAdapter('bad-type', ['bad-2'], { rowGroup: 42 }),
            makeAdapter('bad-null', ['bad-3'], { rowGroup: null }),
            makeAdapter('bad-padded', ['bad-4'], { rowGroup: ' padded ' }),
        ]) {
            assert.throws(() => registry.register(candidate), /rowGroup/);
        }
        assert.throws(
            () => registry.register(makeAdapter('duplicate-group', ['other-route'], { rowGroup: 'shared-account' })),
            /rowGroup 冲突/,
        );
        assert.deepEqual(registry.list().map(item => item.id), ['grouped']);

        dispose();
        assert.deepEqual(registry.list(), []);
        const reused = registry.register(makeAdapter('reused-group', ['other-route'], { rowGroup: 'shared-account' }));
        reused();
    });
});

test('root entry: provides ctx.quotaAdapters and registers all built-in adapters', async () => {
    await withHostContext([], async (root) => {
        const fiber = await root.plugin({
            name: 'quota-board-test-instance',
            apply(ctx) {
                // 模拟包入口的 Host 半，但不启动定时器。
                ctx.inject(['quotaAdapters'], (inner) => {
                    inner.quotaAdapters.register(makeAdapter('root-external', ['root-external-route']));
                });
            },
        });
        try {
            assert.ok(root.get('quotaAdapters') !== undefined);
            const ids = root.get('quotaAdapters').list().map(item => item.id);
            assert.ok(ids.includes('root-external'));
        }
        finally {
            await fiber.dispose();
        }
    });
    // 在全新上下文上跑真实包入口：service + 16 个内置项。
    const root = new Context();
    await root.plugin({
        name: 'test-host-empty',
        apply(inner) {
            inner.provide('llm', { listProviders: () => [], listConfigurableProviders: () => [] });
            inner.provide('credentials', {
                async readRecord() { return undefined; },
                async resolve() { return undefined; },
            });
        },
    });
    const fiber = await root.plugin(pluginModule, { enabled: false });
    try {
        const service = root.get('quotaAdapters');
        assert.ok(service !== undefined);
        const ids = service.list().map(item => item.id);
        assert.equal(ids.length, 15);
        for (const expected of ['deepseek', 'moonshot-cn', 'kimi-coding', 'glm-intl', 'qwenwork', 'openai-codex']) {
            assert.ok(ids.includes(expected), `missing built-in ${expected}`);
        }
        assert.equal(service.resolveAdapter('openai-codex').id, 'openai-codex');
    }
    finally {
        await fiber.dispose();
        await root.fiber.dispose();
    }
    assert.equal(root.get('quotaAdapters', false), undefined, 'service is withdrawn with the plugin fiber');
});
