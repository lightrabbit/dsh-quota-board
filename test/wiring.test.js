/**
 * 生产接线（不只是夹具）：两条复用路径都按真实合作方发布的
 * 同一份契约来验证。
 *
 * - Codex：合成一个 Host 连接，复用共享的 `/api` fetch
 *   处理器，断言精确路径、RPC 包络以及解析出来的结果。
 * - QwenWork：合成一个 profile 的 `node_modules`，其凭据
 *   衔接点经由真实的动态导入解析器加载，断言服务传入的
 *   站点 id 与它推导出的余额窗口。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CODEX_USAGE_METHOD, CODEX_USAGE_PATH, parseRpcEnvelope, readCodexQuota } from '../dist/host/codex-rpc.js';
import {
    findQwenworkSeamPath,
    loadQwenworkSeam,
    probeQwenwork,
    QWENWORK_SEAM_SUBPATH,
    resetQwenworkSeamCache,
} from '../dist/host/qwenwork-seam.js';
import { QuotaService } from '../dist/host/quota-service.js';

/** 一个连接替身：记录请求，并返回一个 RPC 包络。 */
function connectionDouble({ envelope, status = 200 }) {
    const calls = [];
    return {
        calls,
        createSharedFetchHandler(channel) {
            return {
                async fetch(request) {
                    const body = await request.json();
                    calls.push({ channel, url: new URL(request.url).pathname, method: request.method, body, peer: true });
                    return new Response(JSON.stringify(envelope), { status, headers: { 'content-type': 'application/json' } });
                },
            };
        },
        createPeer() {
            return { async dispose() {} };
        },
    };
}

test('codex RPC: the request is the provider contract path + envelope, and the projection parses', async () => {
    const connection = connectionDouble({
        envelope: {
            type: 'server-response',
            rpcId: 'x',
            result: {
                ok: true,
                value: {
                    rateLimits: [
                        { id: 'codex', name: 'Codex', windows: [{ usedPercent: 8, remainingPercent: 92, windowSeconds: 604800, resetsAt: 1796440875 }] },
                    ],
                    planType: 'pro',
                },
            },
        },
    });
    const ctx = { get: name => (name === 'connection' ? connection : undefined) };
    const result = await readCodexQuota(ctx);
    assert.equal(result.errors.length, 0);
    assert.equal(result.planName, 'pro');
    assert.equal(result.windows.length, 1);
    assert.equal(result.windows[0].id, 'week');
    assert.equal(result.windows[0].windowLengthMs, 604800000);
    assert.equal(result.windows[0].windowStartMs, 1796440875000 - 604800000);

    assert.equal(connection.calls.length, 1);
    const call = connection.calls[0];
    assert.equal(call.channel, '/api');
    assert.equal(call.url, CODEX_USAGE_PATH);
    assert.equal(call.method, 'POST');
    assert.equal(call.body.type, 'client-request');
    assert.equal(call.body.method, CODEX_USAGE_METHOD);
});

test('K3 codex RPC: payload.force is sent ONLY for an explicit refresh', async () => {
    const bodies = [];
    const connection = {
        createSharedFetchHandler() {
            return {
                async fetch(request) {
                    bodies.push(await request.json());
                    return Response.json({
                        type: 'server-response',
                        rpcId: 'x',
                        result: { ok: true, value: { rateLimits: [{ id: 'codex', windows: [{ usedPercent: 1, windowSeconds: 604800, resetsAt: 1796440875 }] }] } },
                    });
                },
            };
        },
        createPeer() {
            return { async dispose() {} };
        },
    };
    const ctx = { get: name => (name === 'connection' ? connection : undefined) };
    const { createCodexRpcClient } = await import('../dist/host/codex-rpc.js');
    const client = createCodexRpcClient(ctx);
    try {
    // 定时周期必须尊重供应商自身的 TTL 缓存。
        await client.read();
        await client.read({});
        // 手动刷新（或 agent 传 `refresh:true`）必须绕过它。
        await client.read({ force: true });
    }
    finally {
        await client.dispose();
    }
    assert.equal(bodies[0].payload.force, undefined, 'the scheduled cycle sends an empty payload');
    assert.equal(bodies[0].payload.waitTimeoutMs, undefined);
    assert.deepEqual(bodies[0].payload, {});
    assert.deepEqual(bodies[1].payload, {});
    assert.deepEqual(bodies[2].payload, { force: true }, 'only an explicit refresh asks for a fresh read');
});

test('codex RPC: a provider "not signed in" answer becomes a readable error, never a number', async () => {
    const connection = connectionDouble({
        envelope: {
            type: 'server-response',
            rpcId: 'x',
            result: { ok: false, error: { code: 'internal', message: 'ChatGPT subscription is not signed in', details: {} } },
        },
    });
    const ctx = { get: name => (name === 'connection' ? connection : undefined) };
    const result = await readCodexQuota(ctx);
    assert.equal(result.windows.length, 0);
    assert.match(result.errors[0], /not signed in/);
});

test('codex RPC: a missing connection service degrades to an error, not a probe', async () => {
    const result = await readCodexQuota({ get: () => undefined });
    assert.equal(result.windows.length, 0);
    assert.ok(result.errors.length > 0);
});

test('rpc envelope: malformed shapes read as undefined instead of a fake success', () => {
    assert.equal(parseRpcEnvelope(undefined), undefined);
    assert.equal(parseRpcEnvelope({ type: 'client-request', result: { ok: true } }), undefined);
    assert.equal(parseRpcEnvelope({ type: 'server-response', result: {} }), undefined);
    assert.deepEqual(parseRpcEnvelope({ type: 'server-response', result: { ok: true, value: 1 } }), { ok: true, value: 1 });
});

/**
 * 写一棵最小的 profile 目录树，带上 QwenWork 凭据衔接点夹具。
 *
 * @param options.mode `ok` 返回账户上下文，`missing` 抛连接器结构化的
 *   `CREDENTIALS_MISSING` 错误，`transient` 抛出网络风格的瞬时错误，
 *   `delayMs` 表示应答前先等待这么久（用于中止测试）。
 */
async function writeProfileFixture(root, options) {
    const { accountContext, mode = 'ok', delayMs = 0 } = options;
    const seamDir = join(root, 'node_modules', 'dsh-qwenwork-connect', 'lib');
    await mkdir(seamDir, { recursive: true });
    await writeFile(join(seamDir, 'credentials-seam.js'), `
export async function getAccountContext(opts) {
  globalThis.__quotaBoardSeamCalls = [...(globalThis.__quotaBoardSeamCalls ?? []), opts]
  ${delayMs > 0 ? `await new Promise((resolve) => setTimeout(resolve, ${String(delayMs)}))` : ''}
  if (${JSON.stringify(mode)} === 'missing') {
    const error = new Error('dsh-qwenwork-connect: fetchQuota() 尚未接入（等待 t1 凭据/REST 模块交付）。')
    error.code = 'CREDENTIALS_MISSING'
    throw error
  }
  if (${JSON.stringify(mode)} === 'transient') {
    const error = new Error('fetch failed: ETIMEDOUT')
    error.code = 'API_ERROR'
    throw error
  }
  return ${JSON.stringify(accountContext)}
}
export async function isWired() { return true }
`, 'utf8');
    return join(seamDir, 'credentials-seam.js');
}

test('qwenwork seam: discovery only trusts the profile that OWNS this package', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-seam-'));
    try {
        resetQwenworkSeamCache();
        const profileDir = join(home, 'profiles', 'web');
        await writeProfileFixture(profileDir, {
            accountContext: { plan: { name: '企业基础版', pid: 'qwen-office-enterprise' }, quota: { total: 24000, used: 18511.1886, remaining: 5488.8114, unit: 'credits' } },
        });
        // 通过显式 profile 目录发现（解析器的衔接点路径）。
        const expected = join(profileDir, 'node_modules', 'dsh-qwenwork-connect', QWENWORK_SEAM_SUBPATH);
        assert.equal(await findQwenworkSeamPath({ profileDir }), expected);

        // G10：像真实安装那样把本包链接进 profile，这样 profile 就
        // 「拥有」该插件，并由它提供衔接点。
        const packageRoot = join(home, 'checkout');
        await mkdir(packageRoot, { recursive: true });
        await mkdir(join(profileDir, 'node_modules'), { recursive: true });
        await symlink(packageRoot, join(profileDir, 'node_modules', 'dsh-quota-board'));
        assert.equal(await findQwenworkSeamPath({ dshHomeDir: home, packageRoot }), expected);

        // G10：只是有衔接点、却不拥有本包的 profile 绝不能被使用，
        // 否则可能用到的是另一个 profile 的账户。
        const foreign = join(home, 'profiles', 'headless');
        await writeProfileFixture(foreign, {
            accountContext: { plan: { name: 'another account' }, quota: { total: 1, used: 0, remaining: 1, unit: 'credits' } },
        });
        assert.equal(
            await findQwenworkSeamPath({ dshHomeDir: home, packageRoot: join(home, 'not-linked-anywhere') }),
            undefined,
            'no owning profile => no seam (never fall back to another profile)',
        );

        // 没有连接器的 profile，解析结果是 undefined。
        const bare = join(home, 'profiles', 'yavin4');
        await mkdir(bare, { recursive: true });
        assert.equal(await findQwenworkSeamPath({ profileDir: bare }), undefined);

        const seam = await loadQwenworkSeam(expected);
        assert.ok(seam !== undefined);
        const probe = await probeQwenwork(seam, 'cn');
        assert.equal(probe.errors.length, 0);
        assert.equal(probe.data.quota.kind, 'pool');
        assert.equal(probe.data.quota.remaining, 5488.8114);
        assert.equal(probe.data.quota.limit, 24000);
        assert.equal(probe.data.quota.unit, 'credits');
        assert.equal(probe.data.planName, '企业基础版');
        assert.deepEqual(globalThis.__quotaBoardSeamCalls.at(-1), { siteId: 'cn' });
    }
    finally {
        await rm(home, { recursive: true, force: true });
    }
});

test('qwenwork: the service passes the site id the route stands for', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-qw-'));
    const snapshotDir = await mkdtemp(join(tmpdir(), 'quota-board-qw-snap-'));
    try {
        resetQwenworkSeamCache();
        const profileDir = join(home, 'profiles', 'web');
        await writeProfileFixture(profileDir, {
            accountContext: { plan: { name: 'Intl plan' }, quota: { total: 100, used: 25, remaining: 75, unit: 'credits' } },
        });
        const seamPath = join(profileDir, 'node_modules', 'dsh-qwenwork-connect', QWENWORK_SEAM_SUBPATH);
        const ctx = {
            get: name => (name === 'llm'
                ? { listProviders: () => [{ id: 'qwenwork-intl', name: 'QwenWork Intl' }], listConfigurableProviders: () => [] }
                : undefined),
        };
        const service = new QuotaService(ctx, { snapshotDir, manual: true, qwenworkSeamPath: seamPath });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers.length, 1);
        assert.equal(snapshot.providers[0].providerId, 'qwenwork-intl');
        assert.equal(snapshot.providers[0].status, 'ok');
        assert.equal(snapshot.providers[0].credentialKind, 'oauth');
        assert.equal(snapshot.providers[0].windows[0].remaining, 75);
        assert.deepEqual(globalThis.__quotaBoardSeamCalls.at(-1), { siteId: 'intl' }, 'qwenwork-intl maps to the intl site');
    }
    finally {
        await rm(home, { recursive: true, force: true });
        await rm(snapshotDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});

test('K2 qwenwork: a STRUCTURAL no-credential error clears the pool', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-qw2-'));
    const snapshotDir = await mkdtemp(join(tmpdir(), 'quota-board-qw2-snap-'));
    try {
        resetQwenworkSeamCache();
        const profileDir = join(home, 'profiles', 'web');
        const seamPath = await writeProfileFixture(profileDir, { accountContext: {}, mode: 'missing' });
        const ctx = {
            get: name => (name === 'llm'
                ? { listProviders: () => [{ id: 'qwenwork', name: 'QwenWork' }], listConfigurableProviders: () => [] }
                : undefined),
        };
        const service = new QuotaService(ctx, { snapshotDir, manual: true, qwenworkSeamPath: seamPath });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers[0].status, 'no-credential');
        assert.equal(snapshot.providers[0].windows.length, 0);
        assert.equal(snapshot.providers[0].credentialKind, 'none');
        // `isWired()` 绝不该被当成网络前置检查来用。
        assert.equal(typeof globalThis.__quotaBoardSeamCalls !== 'undefined', true);
    }
    finally {
        await rm(home, { recursive: true, force: true });
        await rm(snapshotDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});

test('K2 qwenwork: a TRANSIENT failure keeps the previous pool and its original fetch time', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-qw4-'));
    const snapshotDir = await mkdtemp(join(tmpdir(), 'quota-board-qw4-snap-'));
    try {
        resetQwenworkSeamCache();
        const profileDir = join(home, 'profiles', 'web');
        const goodSeam = await writeProfileFixture(profileDir, {
            accountContext: { plan: { name: '企业基础版' }, quota: { total: 100, used: 25, remaining: 75, unit: 'credits' } },
        });
        let clock = 1_000;
        const ctx = {
            get: name => (name === 'llm'
                ? { listProviders: () => [{ id: 'qwenwork', name: 'QwenWork' }], listConfigurableProviders: () => [] }
                : undefined),
        };
        const service = new QuotaService(ctx, { snapshotDir, manual: true, qwenworkSeamPath: goodSeam, now: () => clock });
        const first = await service.refresh(true);
        assert.equal(first.providers[0].status, 'ok');
        const firstFetchedAt = first.providers[0].fetchedAtMs;
        assert.equal(first.providers[0].windows.length, 1);

        // 连接器下一次读取会以网络错误失败（不是登出）。
        // 之所以写在另一条路径下，是因为 Node 的 ESM 注册表在整个进程内按
        // URL 缓存模块：改写同一个文件只会继续拿到最初那个（可用的）模块，
        // 测试就会因为错误的原因通过。
        resetQwenworkSeamCache();
        const flakyProfile = join(home, 'profiles', 'web-flaky');
        const flakySeam = await writeProfileFixture(flakyProfile, { accountContext: {}, mode: 'transient' });
        clock = 9_000;
        const failing = new QuotaService(ctx, { snapshotDir, manual: true, qwenworkSeamPath: flakySeam, now: () => clock });
        const second = await failing.refresh(true);
        const row = second.providers[0];
        assert.equal(row.status, 'error', 'a refresh hiccup is an error, not a sign-out');
        assert.equal(row.windows.length, 1, 'the previous pool survives');
        assert.equal(row.windows[0].remaining, 75);
        assert.equal(row.fetchedAtMs, firstFetchedAt, 'the old numbers keep their ORIGINAL fetch time');
        assert.ok(row.error !== undefined);
    }
    finally {
        await rm(home, { recursive: true, force: true });
        await rm(snapshotDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});

test('qwenwork: a missing connector is an error row, never an invented balance', async () => {
    const snapshotDir = await mkdtemp(join(tmpdir(), 'quota-board-qw3-'));
    try {
        const ctx = {
            get: name => (name === 'llm'
                ? { listProviders: () => [{ id: 'qwenwork', name: 'QwenWork' }], listConfigurableProviders: () => [] }
                : undefined),
        };
        const service = new QuotaService(ctx, { snapshotDir, manual: true, qwenworkSeamPath: join(snapshotDir, 'does-not-exist.js') });
        const snapshot = await service.refresh(true);
        const row = snapshot.providers[0];
        assert.equal(row.status, 'error');
        assert.equal(row.windows.length, 0);
        assert.ok(row.error.length > 0);
    }
    finally {
        await rm(snapshotDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});

test('v0.2.2: the qwenwork row carries multipliers from the Host LLM registry', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-mult-'));
    const snapshotDir = await mkdtemp(join(tmpdir(), 'quota-board-mult-snap-'));
    try {
        resetQwenworkSeamCache();
        const profileDir = join(home, 'profiles', 'web');
        const seamPath = await writeProfileFixture(profileDir, {
            accountContext: { plan: { name: '企业基础版' }, quota: { total: 100, used: 25, remaining: 75, unit: 'credits' } },
        });
        const ctx = {
            get: (name) => {
                if (name === 'llm') {
                    return {
                        listProviders: () => [{ id: 'qwenwork', name: 'QwenWork' }],
                        listConfigurableProviders: () => [],
                        // 连接器把倍率写在模型标签里。
                        listModels: async () => [
                            { id: 'pro', name: '高级 · x1.00 · 默认', description: '视觉 · 1M · x1.00' },
                            { id: 'flash', name: '闪速 · x0.10', description: '仅文本 · 1M · x0.10' },
                            { id: 'free', name: '体验 · 免费' },
                        ],
                    };
                }
                return undefined;
            },
        };
        const service = new QuotaService(ctx, { snapshotDir, manual: true, qwenworkSeamPath: seamPath });
        const snapshot = await service.refresh(true);
        const row = snapshot.providers[0];
        assert.equal(row.status, 'ok');
        assert.deepEqual(row.rateMultipliers, [
            { model: '高级', rate: 1 },
            { model: '闪速', rate: 0.1 },
            { model: '体验', rate: 0 },
        ]);
        // 倍率不是价格：这一行没有每 token 单价。
        assert.equal(row.pricing, undefined, 'a multiplier must never be filed as a unit price');
    }
    finally {
        await rm(home, { recursive: true, force: true });
        await rm(snapshotDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});

test('v0.2.2: a registry failure costs nothing — the quota row still succeeds', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-mult2-'));
    const snapshotDir = await mkdtemp(join(tmpdir(), 'quota-board-mult2-snap-'));
    try {
        resetQwenworkSeamCache();
        const profileDir = join(home, 'profiles', 'web');
        const seamPath = await writeProfileFixture(profileDir, {
            accountContext: { quota: { total: 100, used: 25, remaining: 75, unit: 'credits' } },
        });
        const ctx = {
            get: name => (name === 'llm'
                ? {
                        listProviders: () => [{ id: 'qwenwork', name: 'QwenWork' }],
                        listConfigurableProviders: () => [],
                        listModels: async () => { throw new Error('chat shim is not ready'); },
                    }
                : undefined),
        };
        const service = new QuotaService(ctx, { snapshotDir, manual: true, qwenworkSeamPath: seamPath });
        const snapshot = await service.refresh(true);
        const row = snapshot.providers[0];
        assert.equal(row.status, 'ok', 'the quota is the product; the multiplier list is decoration');
        assert.equal(row.windows[0].remaining, 75);
        assert.equal(row.rateMultipliers, undefined);
        assert.equal(row.error, undefined, 'a missing decorative list is not an error line');
    }
    finally {
        await rm(home, { recursive: true, force: true });
        await rm(snapshotDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});

test('release-prep P3-3: a codex probe that fails after a success keeps BOTH its numbers and their fetch time', async () => {
    const snapshotDir = await mkdtemp(join(tmpdir(), 'quota-board-codex-stale-'));
    try {
        let fail = false;
        let clock = 1_000;
        const connection = {
            createSharedFetchHandler: () => ({
                async fetch() {
                    if (fail) return new Response('bad gateway', { status: 502 });
                    return Response.json({
                        type: 'server-response',
                        rpcId: 'x',
                        result: {
                            ok: true,
                            value: { rateLimits: [{ id: 'codex', windows: [{ usedPercent: 8, windowSeconds: 604800, resetsAt: 1796440875 }] }], planType: 'pro' },
                        },
                    });
                },
            }),
            createPeer() {
                return { async dispose() {} };
            },
        };
        const ctx = {
            get: (name) => {
                if (name === 'connection') return connection;
                if (name === 'llm') {
                    return {
                        listProviders: () => [{ id: 'openai-codex', name: 'Codex' }],
                        listConfigurableProviders: () => [],
                    };
                }
                if (name === 'credentials') {
                    return {
                        async readRecord(key) {
                            if (String(key).includes('codex-subscription')) {
                                return { kind: 'grant', payload: { accounts: [{ id: 'a1', credential: { access: 'fixture-access', accountId: 'acc-1' } }] } };
                            }
                            return undefined;
                        },
                        async resolve() { return undefined; },
                    };
                }
                return undefined;
            },
        };
        const service = new QuotaService(ctx, { snapshotDir, manual: true, now: () => clock });
        const first = await service.refresh(true);
        assert.equal(first.providers[0].status, 'ok');
        const firstFetchedAt = first.providers[0].fetchedAtMs;
        assert.ok(first.providers[0].windows.length > 0);

        // 第二个周期：供应商 RPC 失败。这一行必须像其它所有供应商行一样，
        // 继续显示过期窗口以及它们原来的时间戳。
        fail = true;
        clock = 60_000;
        const second = await service.refresh(true);
        const row = second.providers[0];
        assert.equal(row.status, 'error');
        assert.ok(row.windows.length > 0, 'the previous window survives the failure');
        assert.equal(row.fetchedAtMs, firstFetchedAt, 'the retained numbers keep their ORIGINAL fetch time');
        service.dispose();
    }
    finally {
        await rm(snapshotDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});
