/**
 * 条件长轮询：ETag 不进入快照 body；Host 变更唤醒挂起 GET，304 保留客户端
 * 当前文档，Client 连续监听且在 dispose 时中止请求。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QuotaAdapterTable } from '../dist/core/adapter-registry.js';
import { QuotaService } from '../dist/host/quota-service.js';
import { makeOverviewRoute, OVERVIEW_PATH } from '../dist/host/routes.js';
import { createQuotaStore } from '../dist-test/client/store.js';
import { fetchOverview } from '../dist-test/client/api.js';

function deferred() {
    let resolve;
    const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
    return { promise, resolve };
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitUntil(predicate, message) {
    const deadline = Date.now() + 1_000;
    while (!predicate()) {
        if (Date.now() > deadline) assert.fail(message);
        await sleep(2);
    }
}

function snapshot(providerId) {
    return {
        version: 1,
        generatedAtMs: 1,
        providers: providerId === undefined ? [] : [{
            providerId,
            displayName: providerId,
            status: 'ok',
            windows: [],
            fetchedAtMs: 1,
        }],
    };
}

function makeAdapter(id, routeId) {
    return {
        apiVersion: 1,
        id,
        displayName: id,
        match: { routeIds: [routeId] },
        async read() {
            return { quotas: [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 1, unit: 'USD' }] };
        },
    };
}

function hostContext(table) {
    const services = {
        llm: { listProviders: () => [{ id: 'route', name: 'route' }], listConfigurableProviders: () => [] },
        credentials: {
            async readRecord() { return { kind: 'api-key', key: 'fixture-key' }; },
            async resolve() { return { value: 'fixture-key' }; },
        },
        quotaAdapters: table,
    };
    return { get: name => services[name] };
}

async function withService(run) {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-long-poll-'));
    const table = new QuotaAdapterTable();
    const disposeAdapter = table.register(makeAdapter('adapter', 'route'));
    const service = new QuotaService(hostContext(table), { snapshotDir: dir, manual: true, now: () => 1 });
    try {
        await run(service, table, disposeAdapter);
    }
    finally {
        service.dispose();
        // 有界等待串行落盘队列（防持久化变异体挂死），再以 fs.rm 重试删除临时目录消除 ENOTEMPTY。
        await new Promise(resolve => setImmediate(resolve));
        await Promise.race([service.persistQueue, new Promise(resolve => setTimeout(resolve, 50))]);
        await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 25 });
    }
}

test('service revision: refresh wakes a matching waiter; timeout and dispose settle cleanly', async () => {
    await withService(async (service) => {
        const initialRevision = service.revision;
        const waiting = service.waitForChange(initialRevision, 1_000);
        await service.refresh(true);
        assert.equal(await waiting, true);
        assert.ok(service.revision > initialRevision);
        assert.equal(await service.waitForChange(service.revision, 5), false);
        const disposedWait = service.waitForChange(service.revision, 1_000);
        service.dispose();
        assert.equal(await disposedWait, false);
    });
});

test('overview route: matching If-None-Match waits for unregister; the next timeout is 304', async () => {
    await withService(async (service, _table, disposeAdapter) => {
        await service.refresh(true);
        const ctx = hostContext(_table);
        const server = createServer((req, res) => {
            if ((req.url ?? '').split('?')[0] !== OVERVIEW_PATH) {
                res.writeHead(404);
                res.end();
                return;
            }
            void makeOverviewRoute(ctx, service, 20).handler(req, res);
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        try {
            const address = server.address();
            const base = `http://127.0.0.1:${String(address.port)}${OVERVIEW_PATH}`;
            const initial = await fetch(base);
            assert.equal(initial.status, 200);
            const etag = initial.headers.get('etag');
            assert.match(etag, /^"quota-\d+"$/);

            let settled = false;
            const pending = fetch(base, { headers: { 'if-none-match': etag } }).then((response) => {
                settled = true;
                return response;
            });
            await sleep(15);
            assert.equal(settled, false, '相同 revision 的请求应保持挂起');
            disposeAdapter();
            const changed = await pending;
            assert.equal(changed.status, 200);
            assert.notEqual(changed.headers.get('etag'), etag);
            assert.deepEqual((await changed.json()).providers, [], '注销变更应立即唤醒并返回新快照');

            const notModified = await fetch(base, { headers: { 'if-none-match': changed.headers.get('etag') } });
            assert.equal(notModified.status, 304);
            assert.equal(notModified.headers.get('etag'), changed.headers.get('etag'));
            assert.equal(await notModified.text(), '');
        }
        finally {
            await new Promise(resolve => server.close(resolve));
        }
    });
});

test('client store: ETag drives continuous long polls, 304 keeps data, dispose aborts the active request', async () => {
    const calls = [];
    const pending = [];
    const store = createQuotaStore({
        loadOverview: (options) => {
            calls.push(options);
            const next = deferred();
            pending.push(next);
            return next.promise;
        },
    });
    store.start();
    await waitUntil(() => pending.length === 1, '首次 overview 未开始');
    pending[0].resolve({ snapshot: snapshot('one'), etag: '"quota-1"' });
    await waitUntil(() => pending.length === 2, '首份 ETag 响应后未立即建立长轮询');
    assert.equal(calls[1].ifNoneMatch, '"quota-1"');

    pending[1].resolve({ snapshot: undefined, etag: '"quota-1"' });
    await waitUntil(() => pending.length === 3, '304 后未继续下一次长轮询');
    assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'one', '304 不得清空现有快照');
    assert.equal(calls[2].ifNoneMatch, '"quota-1"');

    const activeSignal = calls[2].signal;
    assert.equal(activeSignal.aborted, false);
    store.dispose();
    assert.equal(activeSignal.aborted, true, 'dispose 必须中止挂起请求');
});

test('client API: conditional headers and 304 transport metadata preserve the v1 body contract', async () => {
    const originalFetch = globalThis.fetch;
    const seen = [];
    try {
        globalThis.fetch = async (_path, init) => {
            seen.push(init);
            return new Response(null, { status: 304, headers: { etag: '"quota-7"' } });
        };
        const controller = new AbortController();
        const result = await fetchOverview({ ifNoneMatch: '"quota-7"', signal: controller.signal });
        assert.equal(result.snapshot, undefined);
        assert.equal(result.etag, '"quota-7"');
        assert.equal(seen[0].headers['if-none-match'], '"quota-7"');
        assert.equal(seen[0].headers.accept, 'application/json');
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('client API/store: a 304 without ETag remains not-modified and never replaces the board', async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;
    try {
        globalThis.fetch = async () => new Response(null, { status: 304 });
        const result = await fetchOverview();
        assert.equal(Object.hasOwn(result, 'snapshot'), true, '304 必须显式携带 snapshot 判别字段');
        assert.equal(result.snapshot, undefined);

        const store = createQuotaStore({
            loadOverview: async () => {
                calls += 1;
                return calls === 1 ? { snapshot: snapshot('keep'), etag: '"quota-1"' } : result;
            },
        });
        try {
            store.start();
            await waitUntil(() => calls === 2, '未发起后续条件请求');
            assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'keep');
            assert.equal(store.getSnapshot().phase, 'ready');
            assert.equal(store.getSnapshot().error, undefined);
        }
        finally {
            store.dispose();
        }
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});
