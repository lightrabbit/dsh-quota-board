/**
 * 刷新生命周期 + 适配器读取看门狗：
 * - Client 的 `refreshing` 由独立的手动刷新 id 管理，后台概览读取
 *   不会让「刷新中」状态卡在按钮上；
 * - 连续多次手动刷新时，只有最新的一次能清除该指示器；
 * - Client API 超时为概览 20s、手动刷新 60s，
 *   超时会上报错误并保留上一份快照；
 * - Host 为每次 `adapter.read` 与单次看门狗赛跑（默认 45s，可注入），
 *   只中止该适配器的 signal、返回 `error` 状态与过期数据、让其他
 *   供应商完成并释放 `inFlight`，同时消费迟到的 Promise 结果。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    createQuotaStore,
} from '../dist-test/client/store.js';
import {
    fetchOverview,
    fetchRefresh,
    OVERVIEW_TIMEOUT_MS,
    REFRESH_TIMEOUT_MS,
} from '../dist-test/client/api.js';
import { QuotaAdapterTable } from '../dist/core/adapter-registry.js';
import {
    DEFAULT_ADAPTER_TIMEOUT_MS,
    QuotaService,
} from '../dist/host/quota-service.js';

const NOW = Date.UTC(2026, 11, 25, 0, 0, 0);

function flush() {
    return new Promise(resolve => setImmediate(resolve));
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function snapshot(providerId) {
    return {
        version: 1,
        generatedAtMs: 1,
        providers: [{
            providerId,
            displayName: providerId,
            status: 'ok',
            windows: [],
            fetchedAtMs: 1,
        }],
    };
}

function watchdogCtx(routes, table) {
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

function makeAdapter(id, routeId, read) {
    return {
        apiVersion: 1,
        id,
        displayName: id,
        match: { routeIds: [routeId] },
        async read(ctx) {
            return read(ctx);
        },
    };
}

function okQuota(usedPercent) {
    return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent }] };
}

test('client store: background overview load during refresh still clears refreshing on resolve/reject/timeout', async () => {
    for (const mode of ['resolve', 'reject', 'timeout']) {
        let overview = deferred();
        const refresh = deferred();
        const store = createQuotaStore({
            loadOverview: () => overview.promise,
            loadRefresh: () => refresh.promise,
        });
        try {
            store.start();
            await flush();
            overview.resolve(snapshot('initial'));
            await flush();
            assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'initial');

            overview = deferred();
            const pending = store.refresh();
            await flush();
            assert.equal(store.getSnapshot().refreshing, true, `${mode}: refresh starts in refreshing state`);

            // 手动 POST 挂起期间，后台 load/open 会推进 `requestSeq` 计数。
            store.open();
            await flush();
            overview.resolve(snapshot('background'));
            await flush();
            assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'background');

            if (mode === 'resolve') refresh.resolve(snapshot('refresh'));
            else if (mode === 'reject') refresh.reject(new Error('refresh failed'));
            else refresh.reject(new Error('api/dsh-quota-board/refresh timed out after 60000ms'));
            await pending;

            const state = store.getSnapshot();
            assert.equal(state.refreshing, false, `${mode}: refreshing must clear even when requestSeq advanced`);
            assert.equal(state.snapshot.providers[0].providerId, 'background', `${mode}: the stale manual result must not overwrite a newer background snapshot`);
            assert.equal(state.phase, 'ready');
        }
        finally {
            store.dispose();
        }
    }
});

test('client store: a superseded manual refresh cannot clear the newer refresh indicator', async () => {
    for (const mode of ['resolve', 'reject']) {
        const first = deferred();
        const second = deferred();
        let calls = 0;
        const store = createQuotaStore({
            loadOverview: async () => snapshot('base'),
            loadRefresh: () => (++calls === 1 ? first.promise : second.promise),
        });
        try {
            store.start();
            await flush();
            const firstPending = store.refresh();
            const secondPending = store.refresh();
            await flush();
            assert.equal(store.getSnapshot().refreshing, true);

            if (mode === 'resolve') first.resolve(snapshot('first'));
            else first.reject(new Error('first refresh failed'));
            await firstPending;
            await flush();
            assert.equal(store.getSnapshot().refreshing, true, `${mode}: old refresh must not clear the newer pending refresh`);
            assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'base');

            second.resolve(snapshot('second'));
            await secondPending;
            await flush();
            assert.equal(store.getSnapshot().refreshing, false);
            assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'second');
            assert.equal(store.getSnapshot().phase, 'ready');
        }
        finally {
            store.dispose();
        }
    }
});

test('client API: overview uses 20s, manual refresh uses 60s, timeout keeps old UI data and reports an error', async () => {
    assert.equal(OVERVIEW_TIMEOUT_MS, 20_000);
    assert.equal(REFRESH_TIMEOUT_MS, 60_000);

    const originalTimeout = AbortSignal.timeout;
    const originalFetch = globalThis.fetch;
    try {
        const seen = [];
        AbortSignal.timeout = (ms) => {
            seen.push(ms);
            return new AbortController().signal;
        };
        globalThis.fetch = async () => new Response(JSON.stringify(snapshot('ok')), { status: 200 });
        await fetchOverview();
        await fetchRefresh();
        assert.deepEqual(seen, [20_000, 60_000]);
    }
    finally {
        AbortSignal.timeout = originalTimeout;
        globalThis.fetch = originalFetch;
    }

    const store = createQuotaStore({
        loadOverview: async () => snapshot('old'),
        loadRefresh: fetchRefresh,
    });
    try {
        store.start();
        await flush();
        assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'old');
        globalThis.fetch = async () => {
            const error = new Error('The operation was aborted due to timeout');
            error.name = 'TimeoutError';
            throw error;
        };
        await store.refresh();
        const state = store.getSnapshot();
        assert.equal(state.refreshing, false);
        assert.equal(state.phase, 'error');
        assert.match(state.error, /请求超时（60000ms）/);
        assert.equal(state.snapshot.providers[0].providerId, 'old', 'a timeout keeps the previous snapshot');
    }
    finally {
        globalThis.fetch = originalFetch;
        store.dispose();
    }
});

test('host watchdog: a never-settling adapter ignores signal, times out with error+stale, and lets other providers finish', async () => {
    assert.equal(DEFAULT_ADAPTER_TIMEOUT_MS, 45_000);
    const dir = await mkdtemp(join(tmpdir(), 'quota-watchdog-'));
    let nowMs = NOW;
    let hangCalls = 0;
    let lateResolve;
    const signals = [];
    const table = new QuotaAdapterTable();
    table.register(makeAdapter('hang', 'hang-route', (ctx) => {
        hangCalls += 1;
        signals.push(ctx.signal);
        if (hangCalls === 2) {
            return new Promise((resolve) => { lateResolve = resolve; });
        }
        return Promise.resolve(okQuota(hangCalls === 1 ? 42 : 77));
    }));
    table.register(makeAdapter('ok', 'ok-route', () => Promise.resolve(okQuota(10))));
    const service = new QuotaService(watchdogCtx(['hang-route', 'ok-route'], table), {
        snapshotDir: dir,
        manual: true,
        now: () => nowMs,
        adapterTimeoutMs: 25,
    });
    try {
        const first = await service.refresh(true);
        const firstHang = first.providers.find(row => row.providerId === 'hang-route');
        assert.equal(firstHang.status, 'ok');
        assert.equal(firstHang.windows[0].usedPercent, 42);
        assert.equal(firstHang.fetchedAtMs, NOW);

        nowMs = NOW + 3_600_000;
        const started = Date.now();
        const second = await service.refresh(true);
        assert.ok(Date.now() - started < 1_000, 'the watchdog returns well before a 45s default');
        const hang = second.providers.find(row => row.providerId === 'hang-route');
        const ok = second.providers.find(row => row.providerId === 'ok-route');
        assert.equal(hang.status, 'error');
        assert.match(hang.error, /超过 25ms 未返回/);
        assert.equal(hang.windows.length, 1, 'stale numbers are preserved on timeout');
        assert.equal(hang.windows[0].usedPercent, 42);
        assert.equal(hang.fetchedAtMs, NOW, 'stale fetch time is preserved');
        assert.equal(signals[1].aborted, true, 'the timed-out adapter signal is aborted');
        assert.equal(typeof lateResolve, 'function', 'the adapter returned a pending promise');
        assert.equal(ok.status, 'ok', 'another provider still completes normally');
        assert.equal(ok.windows[0].usedPercent, 10);

        // 看门狗超时之后才姗姗来迟的解析结果绝不能改写快照。
        lateResolve?.(okQuota(99));
        await flush();
        const afterLate = service.overview().providers.find(row => row.providerId === 'hang-route');
        assert.equal(afterLate.status, 'error');
        assert.equal(afterLate.windows[0].usedPercent, 42);

        // 在途名额已释放：下一次刷新会再次调用适配器并恢复正常。
        nowMs = NOW + 7_200_000;
        const third = await service.refresh(true);
        const recovered = third.providers.find(row => row.providerId === 'hang-route');
        assert.equal(recovered.status, 'ok');
        assert.equal(recovered.windows[0].usedPercent, 77);
        assert.equal(hangCalls, 3);
    }
    finally {
        service.dispose();
        // 有界等待串行落盘队列（防持久化变异体挂死），再以 fs.rm 重试删除临时目录消除 ENOTEMPTY。
        await new Promise(resolve => setImmediate(resolve));
        await Promise.race([service.persistQueue, new Promise(resolve => setTimeout(resolve, 50))]);
        await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
    }
});

test('host watchdog: late rejection after timeout is consumed (no unhandled rejection, no snapshot write)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-watchdog-reject-'));
    let calls = 0;
    let lateReject;
    const table = new QuotaAdapterTable();
    table.register(makeAdapter('late', 'late-route', () => {
        calls += 1;
        if (calls === 2) {
            return new Promise((_resolve, reject) => { lateReject = reject; });
        }
        return Promise.resolve(okQuota(calls === 1 ? 31 : 64));
    }));
    const service = new QuotaService(watchdogCtx(['late-route'], table), {
        snapshotDir: dir,
        manual: true,
        now: () => NOW,
        adapterTimeoutMs: 25,
    });
    const unhandled = [];
    const onUnhandled = reason => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
        const first = await service.refresh(true);
        assert.equal(first.providers[0].windows[0].usedPercent, 31);
        const second = await service.refresh(true);
        assert.equal(second.providers[0].status, 'error');
        assert.equal(second.providers[0].windows[0].usedPercent, 31);
        assert.equal(typeof lateReject, 'function', 'the adapter returned a pending promise');

        lateReject?.(new Error('late adapter rejection'));
        await flush();
        await flush();
        assert.equal(unhandled.length, 0, 'a late rejection after timeout must not become unhandled');
        const after = service.overview().providers[0];
        assert.equal(after.status, 'error');
        assert.equal(after.windows[0].usedPercent, 31);

        const third = await service.refresh(true);
        assert.equal(third.providers[0].status, 'ok');
        assert.equal(third.providers[0].windows[0].usedPercent, 64);
        assert.equal(calls, 3);
    }
    finally {
        process.off('unhandledRejection', onUnhandled);
        service.dispose();
        // 有界等待串行落盘队列（防持久化变异体挂死），再以 fs.rm 重试删除临时目录消除 ENOTEMPTY。
        await new Promise(resolve => setImmediate(resolve));
        await Promise.race([service.persistQueue, new Promise(resolve => setTimeout(resolve, 50))]);
        await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
    }
});
