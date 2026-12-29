/**
 * 公共 `QuotaAdapter.rowGroup` 的外部生产路径：
 * - 真实 Cordis Context + 根插件注册的 `quotaAdapters` 服务；
 * - 外部插件通过 `ctx.quotaAdapters.register` 注册一个带 rowGroup 的合成适配器；
 * - 两个合成路由按 adapter.match.routeIds 顺序合并为一次 read、一行输出；
 * - 外部插件 fiber 卸载后适配器自动注销，下一轮回到 no-api 占位；
 * - 路由集合变化时旧行查找按组内路由 id 泛化，不依赖任何内置供应商特例。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import * as quotaBoardPlugin from '../dist/index.js';
import { QuotaService } from '../dist/host/quota-service.js';

const NOW = Date.UTC(2026, 11, 24, 12);

function hostContext(routesRef, credentialsRecords = undefined) {
    return {
        name: 'synthetic-rowgroup-host',
        apply(inner) {
            inner.provide('llm', {
                listProviders: () => routesRef.routes
                    .filter(route => route.live)
                    .map(route => ({ id: route.id, name: route.displayName })),
                listConfigurableProviders: () => [],
            });
            inner.provide('credentials', {
                async readRecord(key) {
                    if (credentialsRecords !== undefined) return credentialsRecords(key);
                    return { kind: 'api-key', key: 'fixture-key' };
                },
                async resolve() { return undefined; },
            });
        },
    };
}

function externalRowGroupPlugin(adapter) {
    return {
        name: 'synthetic-rowgroup-external',
        inject: ['quotaAdapters'],
        apply(ctx) {
            ctx.quotaAdapters.register(adapter);
        },
    };
}

function sharedAdapter({ readCalls, isFailing }) {
    return {
        apiVersion: 1,
        id: 'synthetic-shared',
        displayName: 'Synthetic Shared',
        // 声明顺序是 b → a，而 Host 枚举出的是 a → b。Host
        // 必须用这个声明顺序作为行 id、显示名与读取 ctx。
        rowGroup: 'synthetic-shared-account',
        match: { routeIds: ['synthetic-b', 'synthetic-a'] },
        async read(ctx) {
            readCalls.push({ routeId: ctx.route.id, credentialKind: ctx.credential.kind });
            if (isFailing?.failing === true) throw new Error('synthetic shared account unavailable');
            return {
                quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 42 }],
            };
        },
    };
}

test('external rowGroup: two synthetic routes read once and produce one stable row, then unload removes it', async () => {
    const root = new Context();
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-rowgroup-'));
    const routesRef = {
        routes: [
            { id: 'synthetic-a', displayName: 'Synthetic A', live: true },
            { id: 'synthetic-b', displayName: 'Synthetic B', live: true },
        ],
    };
    try {
        await root.plugin(hostContext(routesRef));
        const quotaFiber = await root.plugin(quotaBoardPlugin, { enabled: false });
        const readCalls = [];
        const adapter = sharedAdapter({ readCalls });
        const externalFiber = await root.plugin(externalRowGroupPlugin(adapter));

        const service = new QuotaService(root, { snapshotDir: dir, manual: true, now: () => NOW });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers.length, 1, 'two routes in one rowGroup produce one provider row');
        const row = snapshot.providers[0];
        assert.equal(readCalls.length, 1, 'the adapter read must run exactly once for the group');
        assert.equal(readCalls[0].routeId, 'synthetic-b', 'the read ctx route is the first route in match.routeIds order');
        assert.equal(readCalls[0].credentialKind, 'api-key');
        assert.equal(row.providerId, 'synthetic-b', 'the row id follows adapter.match.routeIds order, not host enumeration order');
        assert.equal(row.displayName, 'Synthetic Shared (synthetic-b / synthetic-a)');
        assert.equal(row.status, 'ok');
        assert.equal(row.windows[0].usedPercent, 42);

        await externalFiber.dispose();
        const after = await service.refresh(true);
        assert.deepEqual(
            after.providers.map(provider => [provider.providerId, provider.status]).sort(),
            [['synthetic-a', 'no-api'], ['synthetic-b', 'no-api']],
            'unloading the external fiber unregisters its rowGroup adapter',
        );
        assert.equal(readCalls.length, 1, 'the disposed adapter is not called again');
        service.dispose();
        await quotaFiber.dispose();
    }
    finally {
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});

test('external rowGroup: a changed route set keeps the previous row through generic route-id lookup', async () => {
    const root = new Context();
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-rowgroup-stale-'));
    const routesRef = {
        routes: [{ id: 'synthetic-a', displayName: 'Synthetic A', live: true }],
    };
    try {
        await root.plugin(hostContext(routesRef));
        const quotaFiber = await root.plugin(quotaBoardPlugin, { enabled: false });
        const readCalls = [];
        const failure = { failing: false };
        const adapter = sharedAdapter({ readCalls, isFailing: failure });
        const externalFiber = await root.plugin(externalRowGroupPlugin(adapter));

        let nowMs = NOW;
        const service = new QuotaService(root, { snapshotDir: dir, manual: true, now: () => nowMs });
        const first = await service.refresh(true);
        assert.equal(first.providers.length, 1);
        assert.equal(first.providers[0].providerId, 'synthetic-a', 'a one-route group is keyed by that route');
        assert.equal(first.providers[0].displayName, 'Synthetic A');
        assert.equal(first.providers[0].windows[0].usedPercent, 42);

        // 现在更高优先级的路由出现了：规范 id 变成
        // synthetic-b；探测失败的行仍须带上该账户上次的数字。
        routesRef.routes = [
            { id: 'synthetic-a', displayName: 'Synthetic A', live: true },
            { id: 'synthetic-b', displayName: 'Synthetic B', live: true },
        ];
        failure.failing = true;
        nowMs = NOW + 3_600_000;
        const second = await service.refresh(true);
        assert.equal(second.providers.length, 1);
        const row = second.providers[0];
        assert.equal(row.providerId, 'synthetic-b');
        assert.equal(row.displayName, 'Synthetic Shared (synthetic-b / synthetic-a)');
        assert.equal(row.status, 'error');
        assert.equal(row.windows.length, 1, 'the previous row follows the shared account through route-id lookup');
        assert.equal(row.windows[0].usedPercent, 42);
        assert.equal(row.fetchedAtMs, NOW, 'stale numbers keep the previous fetch time');
        assert.equal(readCalls.length, 2);

        service.dispose();
        await externalFiber.dispose();
        await quotaFiber.dispose();
    }
    finally {
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});
