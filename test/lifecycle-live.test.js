/**
 * 插件启停的近实时生命周期：注册表通知、快照即时失效、在途读取隔离、
 * 合并刷新与持久化顺序。全部使用合成路由和合成适配器，不访问真实供应商。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QuotaAdapterTable } from '../dist/core/adapter-registry.js';
import { QuotaService } from '../dist/host/quota-service.js';

const NOW = Date.UTC(2026, 11, 25, 1, 0, 0);

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function flush() {
    return new Promise(resolve => setImmediate(resolve));
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntil(predicate, message, timeoutMs = 1_000) {
    const deadline = Date.now() + timeoutMs;
    while (!(await predicate())) {
        if (Date.now() >= deadline) assert.fail(message);
        await sleep(2);
    }
}

function okQuota(usedPercent = 42) {
    return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent }] };
}

function makeAdapter(id, routeIds, read = async () => okQuota(), overrides = {}) {
    return {
        apiVersion: 1,
        id,
        displayName: `Adapter ${id}`,
        match: { routeIds },
        read,
        ...overrides,
    };
}

function hostContext(routes, table) {
    const services = {
        llm: {
            listProviders: () => routes.map(id => ({ id, name: id })),
            listConfigurableProviders: () => [],
        },
        credentials: {
            async readRecord() { return { kind: 'api-key', key: 'fixture-key' }; },
            async resolve() { return { value: 'fixture-key' }; },
        },
        quotaAdapters: table,
    };
    return { get: name => services[name] };
}

/**
 * 停机并清理临时快照目录：dispose() 只停调度、不等待已入队的串行落盘（fsync + rename）完成。
 * 先给一个宏任务周期让已解析回调入队，再有界等待 persistQueue（上限 50ms，防持久化变异体挂死测试），
 * 最后交给 fs.rm 对 ENOTEMPTY/EBUSY 的重试删除目录，兼顾正常慢 fsync 与变异体永不完成两种场景。
 */
async function cleanupService(service, dir) {
    service.dispose();
    await new Promise(resolve => setImmediate(resolve));
    await Promise.race([service.persistQueue, sleep(50)]);
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
}

async function withTempService(routes, table, options, run) {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-live-'));
    const service = new QuotaService(hostContext(routes, table), {
        snapshotDir: dir,
        now: () => NOW,
        ...options,
    });
    try {
        await run(service, dir);
    }
    finally {
        await cleanupService(service, dir);
    }
}

test('registry changes: committed notifications, no failure event, disposable and no historical queue', () => {
    const table = new QuotaAdapterTable();
    const events = [];
    const unsubscribe = table.subscribe((event) => {
        events.push(event);
        if (event.type === 'register') assert.ok(table.resolveAdapter(event.routeIds[0]));
        else assert.equal(table.resolveAdapter(event.routeIds[0]), undefined);
    });
    const dispose = table.register(makeAdapter('one', ['route-one']));
    assert.deepEqual(events, [{
        version: 1,
        type: 'register',
        adapterId: 'one',
        routeIds: ['route-one'],
    }]);
    assert.throws(() => table.register(makeAdapter('one', ['other'])), /额度适配器 id 重复/);
    assert.equal(events.length, 1, '失败注册不得发通知');

    dispose();
    dispose();
    assert.equal(events.length, 2, '幂等 disposer 只发一次注销');
    assert.equal(events[1].type, 'unregister');
    assert.equal(events[1].version, 2);

    unsubscribe();
    unsubscribe();
    table.register(makeAdapter('two', ['route-two']));
    assert.equal(events.length, 2, '退订后不得继续排队或投递');
    const lateEvents = [];
    table.subscribe(event => lateEvents.push(event));
    assert.deepEqual(lateEvents, [], '晚订阅者不重放无限历史，只接收后续变更');
});

test('unregister: immediately removes only the owned rowGroup row and aborts its in-flight read', async () => {
    const table = new QuotaAdapterTable();
    let groupedCalls = 0;
    let lateResolve;
    let inFlightSignal;
    const grouped = makeAdapter('shared', ['shared-a', 'shared-b'], (ctx) => {
        groupedCalls += 1;
        if (groupedCalls === 2) {
            inFlightSignal = ctx.signal;
            return new Promise((resolve) => { lateResolve = resolve; });
        }
        return Promise.resolve(okQuota(42));
    }, { rowGroup: 'shared-account' });
    const disposeGrouped = table.register(grouped);
    table.register(makeAdapter('other', ['other-route'], async () => okQuota(7)));

    await withTempService(['shared-a', 'shared-b', 'other-route'], table, { manual: true }, async (service) => {
        const first = await service.refresh(true);
        assert.equal(first.providers.length, 2);
        assert.equal(first.providers.find(row => row.providerId === 'shared-a').windows[0].usedPercent, 42);

        const secondPending = service.refresh(true);
        await waitUntil(() => groupedCalls === 2, '第二轮共享适配器读取未开始');
        disposeGrouped();
        assert.equal(inFlightSignal.aborted, true, '注销必须取消在途读取');
        assert.deepEqual(
            service.overview().providers.map(row => row.providerId),
            ['other-route'],
            '无需下一轮即可移除该适配器的合并行，其他供应商不受影响',
        );

        lateResolve(okQuota(99));
        await secondPending;
        assert.equal(service.overview().providers.some(row => row.providerId === 'shared-a'), false, '晚到读取不得复活已注销行');

        const third = await service.refresh(true);
        assert.deepEqual(
            third.providers.map(row => [row.providerId, row.status]).sort(),
            [['other-route', 'ok'], ['shared-a', 'no-api'], ['shared-b', 'no-api']],
            '后续轮询只生成通用 no-api 行，不恢复旧额度',
        );
    });
});

test('register: initial registrations stay idle and later registrations coalesce into one cycle', async () => {
    const table = new QuotaAdapterTable();
    const reads = [];
    table.register(makeAdapter('initial', ['initial-route'], async () => {
        reads.push('initial');
        return okQuota();
    }));
    await withTempService(
        ['initial-route', 'late-a', 'late-b', 'late-c'],
        table,
        { registryRefreshDelayMs: 10 },
        async (service) => {
            await service.start();
            await sleep(35);
            assert.deepEqual(reads, [], '服务创建前的内置注册不得各自触发刷新');

            for (const id of ['late-a', 'late-b', 'late-c']) {
                table.register(makeAdapter(id, [id], async () => {
                    reads.push(id);
                    return okQuota();
                }));
            }
            await waitUntil(() => reads.length === 4, '合并刷新未读完全部适配器');
            await sleep(35);
            assert.deepEqual(reads.sort(), ['initial', 'late-a', 'late-b', 'late-c'], '快速连续注册只应合并执行一次全量周期');
        },
    );
});

test('register while paused performs no provider request; resume performs one bounded refresh', async () => {
    const table = new QuotaAdapterTable();
    let reads = 0;
    await withTempService(['paused-route'], table, { registryRefreshDelayMs: 5 }, async (service) => {
        await service.start();
        service.pause();
        table.register(makeAdapter('paused', ['paused-route'], async () => {
            reads += 1;
            return okQuota();
        }));
        await sleep(25);
        assert.equal(reads, 0, 'enabled:false 对应的暂停态不得发供应商请求');
        service.resume();
        await waitUntil(() => reads === 1, '恢复后未执行一次刷新');
        await sleep(20);
        assert.equal(reads, 1);
    });
});

test('rapid unregister/register: ABA disposer and late old read cannot overwrite the new registration', async () => {
    const table = new QuotaAdapterTable();
    const reads = [];
    let oldResolve;
    let oldSignal;
    await withTempService(['aba-route'], table, { registryRefreshDelayMs: 5 }, async (service) => {
        await service.start();
        const oldDispose = table.register(makeAdapter('aba', ['aba-route'], (ctx) => {
            reads.push('old');
            oldSignal = ctx.signal;
            return new Promise((resolve) => { oldResolve = resolve; });
        }));
        await waitUntil(() => reads.length === 1, '旧适配器未开始读取');

        oldDispose();
        assert.equal(oldSignal.aborted, true);
        table.register(makeAdapter('aba', ['aba-route'], async () => {
            reads.push('new');
            return okQuota(88);
        }));
        oldDispose();
        await waitUntil(() => service.overview().providers[0]?.windows[0]?.usedPercent === 88, '重新注册的新适配器未生效');
        assert.deepEqual(reads, ['old', 'new']);

        oldResolve(okQuota(11));
        await flush();
        assert.equal(service.overview().providers[0].windows[0].usedPercent, 88, '旧读取晚到不得覆盖同 id 的新注册');
    });
});

test('unregister during an older durable write wins both memory and on-disk ordering', async () => {
    const table = new QuotaAdapterTable();
    const dispose = table.register(makeAdapter('durable', ['durable-route']));
    await withTempService(['durable-route'], table, { manual: true }, async (service, dir) => {
        await service.refresh(true);
        const originalSave = service.store.save.bind(service.store);
        const oldWrite = deferred();
        let oldWriteStarted = false;
        const startedWrites = [];
        const completedWrites = [];
        service.store.save = async (snapshot) => {
            const providerIds = snapshot.providers.map(row => row.providerId);
            startedWrites.push(providerIds);
            if (providerIds.includes('durable-route')) {
                oldWriteStarted = true;
                await oldWrite.promise;
            }
            await originalSave(snapshot);
            completedWrites.push(providerIds);
        };

        const secondPending = service.refresh(true);
        await waitUntil(() => oldWriteStarted, '第二轮旧快照尚未进入持久化写入');
        dispose();
        assert.equal(service.overview().providers.length, 0, '注销先更新内存快照');
        const writesAtUnregister = startedWrites.length;
        oldWrite.resolve();
        await secondPending;
        await waitUntil(() => completedWrites.length === 2, '第二轮与注销后的持久化写入未完成');
        assert.equal(writesAtUnregister, 1, '旧写入未释放前，注销写入不得提前开始');
        assert.deepEqual(completedWrites.at(-1), [], '最后完成的写入必须是注销结果，不能是旧快照');
        await waitUntil(async () => {
            const disk = JSON.parse(await readFile(join(dir, 'snapshot.json'), 'utf8'));
            return disk.providers.length === 0;
        }, '磁盘快照仍保留已注销行');
        const disk = JSON.parse(await readFile(join(dir, 'snapshot.json'), 'utf8'));
        assert.deepEqual(disk.providers, [], '较旧的写入不得在最后覆盖注销结果');
    });
});

test('unregister while hydration is pending invalidates the stale loaded snapshot', async () => {
    const table = new QuotaAdapterTable();
    const dispose = table.register(makeAdapter('hydrated', ['hydrated-route']));
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-hydrate-live-'));
    const service = new QuotaService(hostContext(['hydrated-route'], table), {
        snapshotDir: dir,
        manual: true,
        now: () => NOW,
    });
    const loaded = deferred();
    service.store.load = () => loaded.promise;
    try {
        const starting = service.start();
        dispose();
        loaded.resolve({
            version: 1,
            generatedAtMs: NOW,
            providers: [{
                providerId: 'hydrated-route',
                displayName: 'stale hydrated row',
                status: 'ok',
                windows: [],
                fetchedAtMs: NOW,
            }],
        });
        await starting;
        assert.deepEqual(service.overview().providers, [], '卸载发生后完成的 hydrate 不得复活旧行');
    }
    finally {
        await cleanupService(service, dir);
    }
});

test('register while hydration is pending preserves the persisted board for the coalesced refresh', async () => {
    const table = new QuotaAdapterTable();
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-hydrate-register-'));
    const service = new QuotaService(hostContext(['persisted-route', 'late-route'], table), {
        snapshotDir: dir,
        manual: true,
        now: () => NOW,
    });
    const loaded = deferred();
    service.store.load = () => loaded.promise;
    try {
        const starting = service.start();
        table.register(makeAdapter('late', ['late-route']));
        loaded.resolve({
            version: 1,
            generatedAtMs: NOW,
            providers: [{
                providerId: 'persisted-route',
                displayName: 'persisted row',
                status: 'ok',
                windows: [],
                fetchedAtMs: NOW,
            }],
        });
        await starting;
        assert.deepEqual(
            service.overview().providers.map(row => row.providerId),
            ['persisted-route'],
            '新注册不得在水合期间把其他供应商的旧快照一并丢弃',
        );
    }
    finally {
        await cleanupService(service, dir);
    }
});
