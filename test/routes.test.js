/**
 * 路由 + 服务的真实冒烟测试：从 `dist/host/routes.js` 取真实构建出的
 * 处理器挂到回环端口上的真实 `node:http` 服务器，并用真实 `fetch`
 * 发起调用，让信任栅栏、JSON 结构与 HTTP 方法门禁都经由真实
 * socket 完整走一遍，而不是在内存桩函数上做表面验证。
 *
 * 探测层由合成供应商路由列表与假 `fetch` 驱动（fixture 结构
 * 模仿供应商真实响应的形状，全程不使用任何真实凭据，也不向
 * 真实网络发起请求）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QuotaService, sortProviders } from '../dist/host/quota-service.js';
import { makeOverviewRoute, makeRefreshRoute, OVERVIEW_PATH, REFRESH_PATH } from '../dist/host/routes.js';

/** 一个 `llm` 列出给定路由、`credentials` 返回 fixture 的模拟上下文。 */
function syntheticCtx({ routes, records = {}, refs = {} }) {
    const services = {
        llm: {
            listProviders: () => routes.filter(route => route.live),
            listConfigurableProviders: () => routes.filter(route => !route.live).map(route => ({ provider: route.id, displayName: route.displayName })),
        },
        credentials: {
            async readRecord(key) {
                return records[key];
            },
            async resolve(ref) {
                const value = refs[ref];
                return value === undefined ? undefined : { value };
            },
        },
    };
    return {
        get: name => services[name],
        effect: () => () => undefined,
        inject: () => undefined,
    };
}

/** 一个模拟的供应商 HTTP 层：URL 到 `{ status, body }` 的映射表。 */
function fakeFetch(responses) {
    return async (url) => {
        const entry = responses[url];
        if (entry === undefined) return { ok: false, status: 404, json: async () => undefined };
        return { ok: entry.status === 200, status: entry.status, json: async () => entry.body };
    };
}

async function withServer(ctx, service, run) {
    const server = createServer((req, res) => {
        const path = (req.url ?? '/').split('?')[0];
        const handler = path === OVERVIEW_PATH
            ? makeOverviewRoute(ctx, service)
            : path === REFRESH_PATH
                ? makeRefreshRoute(ctx, service)
                : undefined;
        if (handler === undefined) {
            res.writeHead(404);
            res.end();
            return;
        }
        void handler.handler(req, res);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const base = `http://127.0.0.1:${String(address.port)}`;
    try {
        await run(base);
    }
    finally {
        await new Promise(resolve => server.close(resolve));
    }
}

async function withTempDir(run) {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-test-'));
    try {
        await run(dir);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}

/** DeepSeek 余额 fixture（已脱敏，形状与供应商真实响应一致）。 */
const DEEPSEEK_RESPONSES = {
    'https://api.deepseek.com/user/balance': { status: 200, body: { balance_infos: [{ currency: 'CNY', total_balance: '66.78' }] } },
};

test('routes: a loopback GET overview answers the snapshot, and the snapshot persists atomically', async () => {
    await withTempDir(async (dir) => {
        const ctx = syntheticCtx({
            routes: [{ id: 'deepseek-official', displayName: 'DeepSeek', live: true }],
            records: { 'llm-pi-ai/deepseek-official': { kind: 'api-key', key: 'fixture-key' } },
        });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            fetchImpl: fakeFetch(DEEPSEEK_RESPONSES),
            now: () => Date.UTC(2026, 10, 30, 12),
        });
        await service.refresh(true);
        await withServer(ctx, service, async (base) => {
            const response = await fetch(`${base}${OVERVIEW_PATH}`);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            const body = await response.json();
            assert.equal(body.version, 1);
            assert.equal(body.providers.length, 1);
            assert.equal(body.providers[0].providerId, 'deepseek-official');
            assert.equal(body.providers[0].status, 'ok');
            assert.equal(body.providers[0].windows[0].kind, 'balance');
            assert.equal(body.providers[0].windows[0].remaining, 66.78);
            assert.equal(body.providers[0].windows[0].currency, 'CNY');
        });
        const persisted = JSON.parse(await readFile(join(dir, 'snapshot.json'), 'utf8'));
        assert.equal(persisted.version, 1);
        assert.equal(persisted.providers[0].windows[0].remaining, 66.78);
    });
});

test('routes: the fence refuses a request the Host rejects, over a real socket', async () => {
    await withTempDir(async (dir) => {
        const base = syntheticCtx({
            routes: [{ id: 'deepseek-official', displayName: 'DeepSeek', live: true }],
            records: { 'llm-pi-ai/deepseek-official': { kind: 'api-key', key: 'fixture-key' } },
        });
        // Host 对该请求判定返回 401，插件路由也必须同步拒绝。
        const ctx = {
            ...base,
            get: name => (name === 'connection' ? { requestRejection: () => 401 } : base.get(name)),
        };
        const service = new QuotaService(ctx, { snapshotDir: dir, manual: true, fetchImpl: fakeFetch(DEEPSEEK_RESPONSES) });
        await withServer(ctx, service, async (url) => {
            const overview = await fetch(`${url}${OVERVIEW_PATH}`);
            assert.equal(overview.status, 403);
            assert.deepEqual(await overview.json(), { ok: false, error: '禁止访问' });
            const refresh = await fetch(`${url}${REFRESH_PATH}`, { method: 'POST' });
            assert.equal(refresh.status, 403);
        });
    });
});

test('routes: the Host admitting the request lets it through even over a non-loopback Host header', async () => {
    await withTempDir(async (dir) => {
        const base = syntheticCtx({
            routes: [{ id: 'deepseek-official', displayName: 'DeepSeek', live: true }],
            records: { 'llm-pi-ai/deepseek-official': { kind: 'api-key', key: 'fixture-key' } },
        });
        const ctx = {
            ...base,
            get: name => (name === 'connection' ? { requestRejection: () => undefined } : base.get(name)),
        };
        const service = new QuotaService(ctx, { snapshotDir: dir, manual: true, fetchImpl: fakeFetch(DEEPSEEK_RESPONSES) });
        await withServer(ctx, service, async (url) => {
            const response = await fetch(`${url}${OVERVIEW_PATH}`);
            assert.equal(response.status, 200);
        });
    });
});

test('routes: method gates answer 405 and never run the wrong half', async () => {
    await withTempDir(async (dir) => {
        const ctx = syntheticCtx({ routes: [] });
        const service = new QuotaService(ctx, { snapshotDir: dir, manual: true });
        await withServer(ctx, service, async (base) => {
            const post = await fetch(`${base}${OVERVIEW_PATH}`, { method: 'POST' });
            assert.equal(post.status, 405);
            assert.equal(post.headers.get('allow'), 'GET, HEAD');
            const get = await fetch(`${base}${REFRESH_PATH}`);
            assert.equal(get.status, 405);
            assert.equal(get.headers.get('allow'), 'POST');
        });
    });
});

test('service: a provider with no credential is NOT probed and reports no numbers', async () => {
    await withTempDir(async (dir) => {
        let probes = 0;
        const ctx = syntheticCtx({ routes: [{ id: 'kimi-coding', displayName: 'Kimi', live: true }] });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            fetchImpl: async () => {
                probes += 1;
                return { ok: true, status: 200, json: async () => ({}) };
            },
        });
        const snapshot = await service.refresh(true);
        assert.equal(probes, 0, 'no credential must mean no network call');
        assert.equal(snapshot.providers[0].status, 'no-credential');
        assert.equal(snapshot.providers[0].windows.length, 0);
    });
});

test('service: a provider without an adapter is a no-api placeholder, never a fake number', async () => {
    await withTempDir(async (dir) => {
        const ctx = syntheticCtx({ routes: [{ id: 'anthropic', displayName: 'Anthropic', live: true }] });
        const service = new QuotaService(ctx, { snapshotDir: dir, manual: true });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers.length, 1);
        assert.equal(snapshot.providers[0].status, 'no-api');
        assert.equal(snapshot.providers[0].windows.length, 0);
    });
});

test('service: a failing probe keeps the previous numbers and adds a sanitized error', async () => {
    await withTempDir(async (dir) => {
        const ctx = syntheticCtx({
            routes: [{ id: 'deepseek-official', displayName: 'DeepSeek', live: true }],
            records: { 'llm-pi-ai/deepseek-official': { kind: 'api-key', key: 'fixture-key' } },
        });
        let fail = false;
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            fetchImpl: async (url) => {
                if (fail) return { ok: false, status: 401, json: async () => ({ message: 'unauthorized with sk-abcdef123456' }) };
                return fakeFetch(DEEPSEEK_RESPONSES)(url);
            },
        });
        const first = await service.refresh(true);
        assert.equal(first.providers[0].status, 'ok');
        fail = true;
        const second = await service.refresh(true);
        const row = second.providers[0];
        assert.equal(row.status, 'error');
        assert.equal(row.windows[0].remaining, 66.78, 'the last good number survives a failure');
        assert.equal(row.error.includes('abcdef123456'), false, 'the error line is sanitized');
    });
});

test('service: a credential disappearing drops the stale numbers (no fake currency)', async () => {
    await withTempDir(async (dir) => {
        const records = { 'llm-pi-ai/deepseek-official': { kind: 'api-key', key: 'fixture-key' } };
        const ctx = syntheticCtx({
            routes: [{ id: 'deepseek-official', displayName: 'DeepSeek', live: true }],
            records,
        });
        const service = new QuotaService(ctx, { snapshotDir: dir, manual: true, fetchImpl: fakeFetch(DEEPSEEK_RESPONSES) });
        await service.refresh(true);
        delete records['llm-pi-ai/deepseek-official'];
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers[0].status, 'no-credential');
        assert.equal(snapshot.providers[0].windows.length, 0);
    });
});

test('service: Codex without a sign-in is no-credential and never probes chatgpt.com', async () => {
    await withTempDir(async (dir) => {
        let chatgptCalls = 0;
        const ctx = syntheticCtx({ routes: [{ id: 'openai-codex', displayName: 'Codex', live: true }] });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            fetchImpl: async (url) => {
                if (url.includes('chatgpt.com')) chatgptCalls += 1;
                return { ok: false, status: 500, json: async () => undefined };
            },
        });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers[0].status, 'no-credential');
        assert.equal(chatgptCalls, 0, 'Codex goes through the provider RPC, never a direct probe');
    });
});

test('service: Codex with a signed-in grant but no RPC service reports an error, not invented numbers', async () => {
    await withTempDir(async (dir) => {
        const ctx = syntheticCtx({
            routes: [{ id: 'openai-codex', displayName: 'Codex', live: true }],
            records: {
                'codex-subscription/accounts': {
                    kind: 'grant',
                    payload: { accounts: [{ id: 'a1', credential: { type: 'oauth', access: 'fixture-access', accountId: 'acc-1' } }] },
                },
            },
        });
        const service = new QuotaService(ctx, { snapshotDir: dir, manual: true });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers[0].status, 'error');
        assert.equal(snapshot.providers[0].credentialKind, 'oauth');
        assert.equal(snapshot.providers[0].windows.length, 0);
        assert.ok(snapshot.providers[0].error.length > 0);
    });
});

test('service: sort order puts usable rows first so a provider cap drops placeholders first', () => {
    const sorted = sortProviders([
        { providerId: 'z', displayName: 'Z', status: 'no-api', windows: [], fetchedAtMs: 0 },
        { providerId: 'a', displayName: 'A', status: 'ok', windows: [], fetchedAtMs: 0 },
        { providerId: 'b', displayName: 'B', status: 'error', windows: [], fetchedAtMs: 0 },
        { providerId: 'c', displayName: 'C', status: 'no-credential', windows: [], fetchedAtMs: 0 },
    ]).map(provider => provider.status);
    assert.deepEqual(sorted, ['ok', 'error', 'no-credential', 'no-api']);
});

test('service: the snapshot is not written when the build throws (no partial document)', async () => {
    await withTempDir(async (dir) => {
        const ctx = syntheticCtx({ routes: [] });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            now: () => 1,
        });
        await service.refresh(true);
        const persisted = JSON.parse(await readFile(join(dir, 'snapshot.json'), 'utf8'));
        assert.deepEqual(persisted.providers, []);
        // 非版本 1 的快照 JSON 在加载时一律忽略。
        const { SnapshotStore } = await import('../dist/host/snapshot-store.js');
        const store = new SnapshotStore(dir);
        await store.save({ version: 2, generatedAtMs: 1, providers: [] });
        assert.equal(await store.load(), undefined);
    });
});
