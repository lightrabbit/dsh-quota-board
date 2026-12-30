/**
 * 外部适配器覆盖内置适配器的优先级、冲突边界与卸载恢复测试。
 * 全部使用合成 fixture 与离线上下文，不访问真实供应商接口。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import { QuotaAdapterTable } from '../dist/core/adapter-registry.js';
import { QuotaAdaptersService } from '../dist/host/quota-adapters.js';
import { QuotaService } from '../dist/host/quota-service.js';

const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);

function makeAdapter(id, routeIds, usedPercent = 40, overrides = {}) {
    return {
        apiVersion: 1,
        id,
        displayName: `适配器 ${id}`,
        match: { routeIds },
        async read() {
            return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent }] };
        },
        ...overrides,
    };
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntil(predicate, message, timeoutMs = 2_000) {
    const deadline = Date.now() + timeoutMs;
    while (!(await predicate())) {
        if (Date.now() >= deadline) assert.fail(message);
        await sleep(5);
    }
}

test('覆盖优先级：外部只接管重叠的路由/规则，内置其余声明继续生效，注销后完整回落', () => {
    const table = new QuotaAdapterTable();
    const builtin = makeAdapter('builtin-family', ['route-main', 'route-alt'], 11, {
        match: {
            routeIds: ['route-main', 'route-alt'],
            familyOnlyRouteIds: ['route-dormant'],
            baseURLRules: [{ host: 'api.example.test', pathPrefix: '/v1' }],
        },
    });
    table.registerBuiltin(builtin);

    // 1) 外部只声明部分 routeIds 与更窄的 baseURLRules，不改 id。
    const partial = makeAdapter('external-partial', ['route-main'], 88, {
        match: {
            routeIds: ['route-main'],
            baseURLRules: [{ host: 'api.example.test', pathPrefix: '/v1/sub' }],
        },
    });
    const disposePartial = table.register(partial);
    assert.equal(table.resolveAdapter('route-main'), partial);
    assert.equal(table.resolveAdapter('route-alt'), builtin, '内置未重叠路由不得被外部带走');
    assert.equal(table.resolveAdapter('custom', 'https://api.example.test/v1/sub/usage'), partial);
    assert.equal(table.resolveAdapter('custom', 'https://api.example.test/v1/other'), builtin);
    assert.equal(table.resolveAdapter('route-dormant'), undefined);
    assert.equal(table.isFamilyOnlyRoute('route-dormant'), true);
    assert.equal(table.familyForRoute('route-main'), 'external-partial');
    assert.equal(table.familyForRoute('route-alt'), 'builtin-family');
    assert.equal(table.adapterById('external-partial'), partial);
    assert.equal(table.adapterById('builtin-family'), builtin);

    disposePartial();
    disposePartial();
    assert.equal(table.resolveAdapter('route-main'), builtin, '外部注销后必须自动回落到内置');

    // 2) 同 id 覆盖：adapterById 与路由都指向外部；外部 familyOnly 可暂停内置 exact 路由探测。
    const sameIdPatch = makeAdapter('builtin-family', ['route-main'], 66, {
        match: { routeIds: ['route-main'], familyOnlyRouteIds: ['route-alt'] },
    });
    const disposeSameId = table.register(sameIdPatch);
    assert.equal(table.adapterById('builtin-family'), sameIdPatch);
    assert.equal(table.resolveAdapter('route-main'), sameIdPatch);
    assert.equal(table.isFamilyOnlyRoute('route-alt'), true, '外部 familyOnly 声明可覆盖内置 exact 路由');
    assert.equal(table.resolveAdapter('route-alt'), undefined);
    assert.equal(table.familyForRoute('route-alt'), 'builtin-family');
    disposeSameId();
    assert.equal(table.adapterById('builtin-family'), builtin);
    assert.equal(table.isFamilyOnlyRoute('route-alt'), false);
    assert.equal(table.resolveAdapter('route-alt'), builtin);

    // 3) 外部 exact 路由可接管内置 familyOnly 路由；卸载后恢复 familyOnly 语义。
    const takeDormant = makeAdapter('external-dormant', ['route-dormant'], 50);
    const disposeDormant = table.register(takeDormant);
    assert.equal(table.isFamilyOnlyRoute('route-dormant'), false);
    assert.equal(table.resolveAdapter('route-dormant'), takeDormant);
    disposeDormant();
    assert.equal(table.isFamilyOnlyRoute('route-dormant'), true);
    assert.equal(table.resolveAdapter('route-dormant'), undefined);
});

test('冲突边界：外部之间仍 fail-closed，rowGroup 与内置之间同样严格且失败不改状态', () => {
    const table = new QuotaAdapterTable();
    const builtin = makeAdapter('builtin-one', ['route-a'], 10, {
        match: {
            routeIds: ['route-a'],
            baseURLRules: [{ host: 'api.example.test', pathPrefix: '/api' }],
        },
    });
    table.registerBuiltin(builtin);
    const firstPatch = makeAdapter('patch-one', ['route-a'], 90, {
        match: {
            routeIds: ['route-a'],
            baseURLRules: [{ host: 'api.example.test', pathPrefix: '/api' }],
        },
    });
    table.register(firstPatch);
    table.register(makeAdapter('patch-group-holder', ['route-group-holder'], 1, { rowGroup: 'shared-group' }));
    table.registerBuiltin(makeAdapter('builtin-group-holder', ['route-builtin-group'], 1, { rowGroup: 'builtin-group' }));

    assert.throws(() => table.register(makeAdapter('patch-two', ['route-a'])), /路由冲突/);
    assert.throws(() => table.register(makeAdapter('patch-one', ['route-b'])), /额度适配器 id 重复/);
    assert.throws(() => table.register(makeAdapter('patch-three', ['route-b'], 1, {
        match: { routeIds: ['route-b'], baseURLRules: [{ host: 'api.example.test', pathPrefix: '/api/sub' }] },
    })), /baseURL 规则冲突/);

    // rowGroup 全局唯一：不能与已注册的外部或内置适配器重名。
    assert.throws(() => table.register(makeAdapter('group-clash-ext', ['route-x'], 1, {
        rowGroup: 'shared-group',
    })), /rowGroup 冲突/);
    assert.throws(() => table.register(makeAdapter('group-clash-builtin', ['route-y'], 1, {
        rowGroup: 'builtin-group',
    })), /rowGroup 冲突/);

    // 内置与内置之间仍然 fail-closed。
    assert.throws(() => table.registerBuiltin(makeAdapter('builtin-two', ['route-a'])), /路由冲突/);
    assert.throws(() => table.registerBuiltin(makeAdapter('builtin-one', ['route-z'])), /额度适配器 id 重复/);

    assert.equal(table.resolveAdapter('route-a'), firstPatch);
    assert.deepEqual(
        table.list().map(item => item.id).sort(),
        ['builtin-group-holder', 'builtin-one', 'patch-group-holder', 'patch-one'],
    );
});

test('覆盖通知：外部覆盖与卸载都发布变更，事件序号单调递增', () => {
    const table = new QuotaAdapterTable();
    table.registerBuiltin(makeAdapter('builtin-evt', ['route-evt']));
    const events = [];
    table.subscribe(event => events.push(event));

    const disposePatch = table.register(makeAdapter('patch-evt', ['route-evt']));
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'register');
    assert.equal(events[0].adapterId, 'patch-evt');
    assert.deepEqual(events[0].routeIds, ['route-evt']);

    disposePatch();
    assert.equal(events.length, 2);
    assert.equal(events[1].type, 'unregister');
    assert.equal(events[1].adapterId, 'patch-evt');
    assert.equal(events[1].version, events[0].version + 1);
});

test('Cordis + QuotaService 端到端：同 id 外部补丁热覆盖内置并在卸载 fiber 后自动恢复内置读数', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-override-'));
    const root = new Context();
    const builtinAdapter = makeAdapter('builtin-live', ['live-route'], 11);
    const patchAdapter = makeAdapter('builtin-live', ['live-route'], 99, { displayName: '本地热修补丁' });
    let service;
    try {
        await root.plugin({
            name: 'override-test-host',
            apply(inner) {
                inner.provide('llm', {
                    listProviders: () => [{ id: 'live-route', name: 'Live Route' }],
                    listConfigurableProviders: () => [],
                });
                inner.provide('credentials', {
                    async readRecord() { return { kind: 'api-key', key: 'fixture-key' }; },
                    async resolve() { return { value: 'fixture-key' }; },
                });
            },
        });
        await root.plugin(QuotaAdaptersService);
        await root.plugin({
            name: 'builtin-provider',
            inject: ['quotaAdapters'],
            apply(ctx) {
                ctx.quotaAdapters.registerBuiltin(builtinAdapter);
            },
        });

        service = new QuotaService(root, {
            snapshotDir: dir,
            now: () => NOW,
            pollIntervalSec: 3600,
            registryRefreshDelayMs: 10,
        });
        await service.start();
        await service.refresh(true);
        assert.equal(service.overview().providers[0]?.windows[0]?.usedPercent, 11, '初始读数来自内置适配器');

        const patchPlugin = {
            name: 'local-builtin-patch',
            inject: ['quotaAdapters'],
            apply(ctx) {
                ctx.quotaAdapters.register(patchAdapter);
            },
        };
        const patchFiber = await root.plugin(patchPlugin);
        assert.equal(root.get('quotaAdapters').resolveAdapter('live-route'), patchAdapter);
        await waitUntil(
            () => service.overview().providers[0]?.windows[0]?.usedPercent === 99,
            '外部补丁注册后未触发自动合并刷新',
        );

        // 卸载补丁 fiber：注册注销自动回落内置适配器，并由合并刷新恢复内置数字。
        await patchFiber.dispose();
        assert.equal(root.get('quotaAdapters').resolveAdapter('live-route'), builtinAdapter);
        await waitUntil(
            () => service.overview().providers[0]?.windows[0]?.usedPercent === 11,
            '外部补丁卸载后未自动回落到内置适配器',
        );
    }
    finally {
        if (service !== undefined) {
            service.dispose();
            await new Promise(resolve => setImmediate(resolve));
            await Promise.race([service.persistQueue, sleep(50)]);
        }
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
    }
});

test('多个外部补丁并存：分别覆盖不同内置适配器时互不干扰，卸载一个只恢复对应内置项', () => {
    const table = new QuotaAdapterTable();
    const builtinA = makeAdapter('builtin-a', ['route-a'], 10);
    const builtinB = makeAdapter('builtin-b', ['route-b'], 20);
    table.registerBuiltin(builtinA);
    table.registerBuiltin(builtinB);

    const patchA = makeAdapter('patch-a', ['route-a'], 91);
    const patchB = makeAdapter('patch-b', ['route-b'], 92);
    const disposeA = table.register(patchA);
    const disposeB = table.register(patchB);
    assert.equal(table.resolveAdapter('route-a'), patchA);
    assert.equal(table.resolveAdapter('route-b'), patchB);

    disposeA();
    assert.equal(table.resolveAdapter('route-a'), builtinA, '卸载补丁 A 只恢复内置 A');
    assert.equal(table.resolveAdapter('route-b'), patchB, '补丁 B 继续覆盖内置 B，不受卸载 A 影响');

    disposeB();
    assert.equal(table.resolveAdapter('route-b'), builtinB, '再卸载补丁 B 后内置 B 也恢复');
});

test('Cordis + QuotaService 端到端：不同 id 的外部适配器只接管指定路由，另一条内置路由不受影响', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-override-partial-'));
    const root = new Context();
    const builtinAdapter = makeAdapter('builtin-multi', ['live-a', 'live-b'], 25);
    const patchAdapter = makeAdapter('external-only-a', ['live-a'], 77);
    let service;
    try {
        await root.plugin({
            name: 'override-partial-host',
            apply(inner) {
                inner.provide('llm', {
                    listProviders: () => [{ id: 'live-a', name: 'A' }, { id: 'live-b', name: 'B' }],
                    listConfigurableProviders: () => [],
                });
                inner.provide('credentials', {
                    async readRecord() { return { kind: 'api-key', key: 'fixture-key' }; },
                    async resolve() { return { value: 'fixture-key' }; },
                });
            },
        });
        await root.plugin(QuotaAdaptersService);
        await root.plugin({
            name: 'builtin-multi-provider',
            inject: ['quotaAdapters'],
            apply(ctx) {
                ctx.quotaAdapters.registerBuiltin(builtinAdapter);
            },
        });

        service = new QuotaService(root, {
            snapshotDir: dir,
            now: () => NOW,
            pollIntervalSec: 3600,
            registryRefreshDelayMs: 10,
        });
        await service.start();
        await service.refresh(true);

        const patchFiber = await root.plugin({
            name: 'partial-route-patch',
            inject: ['quotaAdapters'],
            apply(ctx) {
                ctx.quotaAdapters.register(patchAdapter);
            },
        });
        await waitUntil(() => {
            const rows = service.overview().providers;
            return rows.find(row => row.providerId === 'live-a')?.windows[0]?.usedPercent === 77;
        }, '被覆盖路由未切到外部适配器');
        assert.equal(
            service.overview().providers.find(row => row.providerId === 'live-b')?.windows[0]?.usedPercent,
            25,
            '未覆盖的内置路由应继续由内置适配器供数',
        );

        await patchFiber.dispose();
        await waitUntil(() => {
            const rows = service.overview().providers;
            return rows.find(row => row.providerId === 'live-a')?.windows[0]?.usedPercent === 25
                && rows.length === 2;
        }, '卸载外部适配器后 live-a 未恢复内置供数');
    }
    finally {
        if (service !== undefined) {
            service.dispose();
            await new Promise(resolve => setImmediate(resolve));
            await Promise.race([service.persistQueue, sleep(50)]);
        }
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
    }
});
