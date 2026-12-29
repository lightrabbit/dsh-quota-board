/**
 * 热路径命名空间 / 路由索引的性能与安全守护：
 * - 对带有在线 Loader 的 Host 调 `readNamespace` 时，绝不能调用 `settings.describe()`
 *   （它会重新读取并解析全部 profile YAML 补丁并投影每个 schema），也不能调用
 *   `configEditor.configuration()`；它只读内存里的 `entry.fiber.effectiveConfig`。
 * - 绝不能访问 `ctx.root` / `ctx.loader` 属性 getter（未注入时 Cordis
 *   代理会抛出权限错误）；抛错的 `root` getter
 *   也绝不能中断回退到 `settings.describe` 的路径。
 * - `piAiProfile` / `listProviderRoutes` 在每轮枚举中只读一次配置节，而不是每条
 *   路由查一次命名空间；`resolveActivityKey` 在 `llm/stream` 同步路径上走 O(1) 缓存
 *   索引，而不是每次 `poke` 都跑一遍 `collectRouteGroups()`。
 * - 被打码隐藏的 `apiKeyEnv` 值仍会被拒绝（保持 G8 不变量成立）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import { readNamespace, piAiProfile, deepseekApiKeyEnv } from '../dist/host/namespace.js';
import { QuotaService } from '../dist/host/quota-service.js';
import * as quotaBoardPlugin from '../dist/index.js';

function volatile(value) {
    return { [Symbol.for('cosmokit.volatile.write')]: true, get: () => value };
}

function throwingRootMock(getMap) {
    return {
        get root() { throw new Error('cannot get property "root" without inject'); },
        get loader() { throw new Error('cannot get property "loader" without inject'); },
        get(name) { return getMap[name]; },
    };
}

test('readNamespace prefers in-memory Loader effectiveConfig and never touches settings.describe or ctx.root', () => {
    let describeCalls = 0;
    let editorCalls = 0;
    const nonVolatileGet = { get: () => 'must-not-be-called' };
    const aMap = new Map([['k', 'v']]);
    const loader = {
        entries() {
            return [
                // 核心 @deepseek-ai/dsh-llm 的 entry id 恰好是 'llm' 且排在 llm-pi-ai 前面，绝不能被误当 pi-ai 配置
                { options: { id: 'llm', name: '@deepseek-ai/dsh-llm' }, fiber: { config: {}, effectiveConfig: {} } },
                {
                    options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: {} },
                    fiber: {
                        config: {},
                        effectiveConfig: {
                            providers: {
                                'kimi-coding': { apiKeyEnv: volatile('KIMI_REF'), baseURL: volatile('https://api.kimi.example/v1') },
                            },
                            extraMap: aMap,
                            extraGet: nonVolatileGet,
                        },
                    },
                },
                {
                    options: { id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek-api-key', config: {} },
                    fiber: { config: {}, effectiveConfig: { apiKeyEnv: 'DEEPSEEK_REF', baseURL: 'https://api.deepseek.example' } },
                },
            ];
        },
    };
    const ctx = throwingRootMock({
        loader,
        settings: { describe: () => { describeCalls += 1; return []; } },
        configEditor: { configuration: () => { editorCalls += 1; return []; } },
    });

    const section = readNamespace(ctx, 'llm-pi-ai');
    assert.ok(section.providers['kimi-coding']);
    assert.equal(piAiProfile(ctx, 'kimi-coding').apiKeyEnv, 'KIMI_REF');
    assert.equal(piAiProfile(ctx, 'kimi-coding').baseURL, 'https://api.kimi.example/v1');
    assert.equal(section.extraMap, aMap, 'Map instances must never be passed through .get()');
    assert.equal(section.extraGet.get, nonVolatileGet.get, 'non-volatile get() method must not be invoked/unwrapped');
    assert.equal(deepseekApiKeyEnv(ctx), 'DEEPSEEK_REF');
    assert.equal(describeCalls, 0, 'settings.describe must never be called when loader entry exists');
    assert.equal(editorCalls, 0, 'configEditor.configuration must never be called when loader entry exists');
});

test('readNamespace on a real Cordis child Context falls back to settings.describe without being killed by ctx.root guard', async (t) => {
    const root = new Context();
    t.after(() => root.fiber.dispose());
    let describeCount = 0;
    let describeImpl = (opts) => {
        assert.equal(opts, undefined);
        return [{ ns: 'llm-pi-ai', value: { providers: { 'kimi-coding': { apiKeyEnv: 'KIMI_REF' } } } }];
    };
    root.provide('settings', {
        describe: (opts) => {
            describeCount += 1;
            return describeImpl(opts);
        },
    });
    let childCtx;
    await root.plugin({
        name: 'namespace-child-probe',
        apply(inner) { childCtx = inner; },
    });
    // 真实子上下文上直接访问 ctx.root 确实抛 inject 错误 —— 确认测试前提真实。
    assert.throws(() => childCtx.root, /inject/);

    assert.equal(piAiProfile(childCtx, 'kimi-coding')?.apiKeyEnv, 'KIMI_REF');
    assert.equal(describeCount, 1, 'fallback called settings.describe once when loader absent');

    // 再给真实根上下文 provide('loader')，同一子上下文应改为读内存 loader 且不再走 describe。
    describeImpl = () => [{ ns: 'llm-pi-ai', value: { providers: {} } }];
    describeCount = 0;
    root.provide('loader', {
        entries: () => [{
            options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' },
            fiber: { effectiveConfig: { providers: { 'kimi-coding': { apiKeyEnv: 'LOADER_REF', baseURL: 'https://loader.example/v1' } } } },
        }],
    });
    assert.equal(piAiProfile(childCtx, 'kimi-coding')?.apiKeyEnv, 'LOADER_REF');
    assert.equal(describeCount, 0);
});

test('QuotaService activity hot path never calls settings.describe and keeps O(1) route lookup with cache invalidation', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-hotpath-'));
    const root = new Context();
    t.after(async () => {
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    });

    let describeCalls = 0;
    let listProvidersCalls = 0;
    const routes = ['alpha', 'beta', 'gamma'];
    const alphaAdapter = {
        apiVersion: 1,
        id: 'ad-alpha',
        displayName: 'Alpha',
        match: { routeIds: ['alpha'] },
        async read() { return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 42 }] }; },
    };
    const gammaAdapter = {
        apiVersion: 1,
        id: 'ad-gamma',
        displayName: 'Gamma',
        match: { routeIds: ['gamma'] },
        async read() { return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 77 }] }; },
    };

    await root.plugin(quotaBoardPlugin, { enabled: false });
    root.provide('loader', {
        entries: () => [
            {
                options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: {} },
                fiber: {
                    config: {},
                    effectiveConfig: {
                        providers: {
                            beta: { apiKeyEnv: 'BETA_REF', baseURL: 'https://beta.example.test/v1' },
                        },
                    },
                },
            },
        ],
    });
    const provided = root;
    provided.provide('llm', {
        listProviders: () => { listProvidersCalls += 1; return routes.map(id => ({ id, name: id })); },
        listConfigurableProviders: () => [],
    });
    provided.provide('settings', {
        describe: () => { describeCalls += 1; return []; },
    });
    provided.provide('credentials', {
        async readRecord(key) {
            const s = String(key?.key ?? key ?? '');
            if (s.includes('beta')) return undefined;
            return { kind: 'api-key', key: 'fixture-key' };
        },
        async resolve() { return { value: 'resolved-env-secret' }; },
    });

    const disposable = root.quotaAdapters.register(alphaAdapter);
    t.after(() => disposable());

    const service = new QuotaService(root, { snapshotDir: dir, manual: true });
    t.after(() => service.dispose());
    await service.refresh(true);
    assert.equal(describeCalls, 0, 'full poll must not call settings.describe when loader is present');

    const routeList = service.listProviderRoutes();
    assert.equal(routeList.find(r => r.id === 'beta')?.baseURL, 'https://beta.example.test/v1');
    assert.equal(routeList.find(r => r.id === 'alpha')?.baseURL, undefined, 'route without pi-ai baseURL stays undefined');
    listProvidersCalls = 0;

    for (let i = 0; i < 40; i += 1) {
        service.pokeActivity('alpha');
        service.pokeActivity('no-adapter-route');
    }
    assert.equal(describeCalls, 0);
    assert.ok(listProvidersCalls <= 1, `expected O(1) cached lookup, got listProviders x${listProvidersCalls}`);

    const dispBeta = root.quotaAdapters.register({ ...gammaAdapter, match: { routeIds: ['beta'] }, id: 'ad-beta', displayName: 'Beta' });
    t.after(() => dispBeta());
    const betaRow = await service.refreshRoute('beta');
    assert.equal(betaRow?.status, 'ok');
    assert.equal(betaRow?.credentialKind, 'env', 'beta resolved via piAiSection apiKeyEnv fallback');

    const dispGamma = root.quotaAdapters.register(gammaAdapter);
    t.after(() => dispGamma());
    const gammaRow = await service.refreshRoute('gamma');
    assert.equal(gammaRow?.windows[0]?.usedPercent, 77);
    assert.equal(describeCalls, 0, 'still zero settings.describe calls after targeted refreshes');

    // llm/adapters-updated 事件立即清空路由索引缓存，下一次解析立即重读 listProviders。
    listProvidersCalls = 0;
    root.emit('llm/adapters-updated');
    await service.refreshRoute('alpha');
    assert.ok(listProvidersCalls >= 1, 'llm/adapters-updated must invalidate cached route index immediately');
});

test('readNamespace falls back to settings.describe even when loader.entries() throws', () => {
    let describeCalls = 0;
    const ctx = throwingRootMock({
        loader: { entries: () => { throw new Error('loader entries exploded'); } },
        settings: {
            describe: () => {
                describeCalls += 1;
                return [{ ns: 'llm-pi-ai', value: { providers: { 'kimi-coding': { apiKeyEnv: 'FALLBACK_REF', baseURL: 'https://fallback.example/v1' } } } }];
            },
        },
    });
    assert.equal(piAiProfile(ctx, 'kimi-coding')?.apiKeyEnv, 'FALLBACK_REF');
    assert.equal(describeCalls, 1);
});

async function flushRealIoUntil(predicate, timeoutMs = 2_000) {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
        if (Date.now() >= deadline) break;
        await new Promise(resolve => setImmediate(resolve));
    }
}

test('start boot retry: compensates boot-time no-credential once when credentials store hydrates late, then resumes 300s cadence', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-boot-retry-'));
    const root = new Context();
    t.after(async () => {
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    });
    let credsReady = false;
    let reads = 0;
    await root.plugin(quotaBoardPlugin, { enabled: false });
    root.provide('loader', {
        entries: () => [{
            options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' },
            fiber: { effectiveConfig: { providers: { alpha: { apiKeyEnv: 'ALPHA_REF' } } } },
        }],
    });
    root.provide('llm', { listProviders: () => [{ id: 'alpha', name: 'Alpha' }], listConfigurableProviders: () => [] });
    root.provide('credentials', {
        async readRecord() { return credsReady ? { kind: 'api-key', key: 'fixture-key' } : undefined; },
        async resolve() { return credsReady ? { value: 'fixture-key' } : undefined; },
    });
    const disp = root.quotaAdapters.register({
        apiVersion: 1,
        id: 'ad-alpha',
        displayName: 'Alpha',
        match: { routeIds: ['alpha'] },
        async read() { reads += 1; return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 55 }] }; },
    });
    t.after(() => disp());

    t.mock.timers.enable({ apis: ['setTimeout'] });
    const service = new QuotaService(root, { snapshotDir: dir, pollIntervalSec: 300 });
    t.after(() => service.dispose());
    await service.start();
    t.mock.timers.tick(2_000);
    await flushRealIoUntil(() => service.overview().providers[0]?.status === 'no-credential' && service.inFlight === undefined);
    assert.equal(service.overview().providers[0]?.status, 'no-credential', 'boot poll before credentials ready marks no-credential');
    assert.equal(reads, 0);

    credsReady = true;
    t.mock.timers.tick(15_000);
    await flushRealIoUntil(() => service.overview().providers[0]?.status === 'ok' && service.inFlight === undefined);
    assert.equal(service.overview().providers[0]?.status, 'ok');
    assert.equal(reads, 1, 'boot retry ran exactly one compensating probe');

    t.mock.timers.tick(299_000);
    await flushRealIoUntil(() => false, 20);
    assert.equal(reads, 1, 'no extra read before next 300s interval');
    t.mock.timers.tick(1_000);
    await flushRealIoUntil(() => reads === 2 && service.inFlight === undefined);
    assert.equal(reads, 2, 'next fixed 300s background poll runs on schedule');
});

test('start boot retry: pause() cancels the pending boot compensation', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-boot-retry-pause-'));
    const root = new Context();
    t.after(async () => {
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    });
    let credsReady = false;
    let reads = 0;
    await root.plugin(quotaBoardPlugin, { enabled: false });
    root.provide('loader', {
        entries: () => [{
            options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' },
            fiber: { effectiveConfig: { providers: { alpha: { apiKeyEnv: 'ALPHA_REF' } } } },
        }],
    });
    root.provide('llm', { listProviders: () => [{ id: 'alpha', name: 'Alpha' }], listConfigurableProviders: () => [] });
    root.provide('credentials', {
        async readRecord() { return credsReady ? { kind: 'api-key', key: 'fixture-key' } : undefined; },
        async resolve() { return credsReady ? { value: 'fixture-key' } : undefined; },
    });
    const disp = root.quotaAdapters.register({
        apiVersion: 1,
        id: 'ad-alpha',
        displayName: 'Alpha',
        match: { routeIds: ['alpha'] },
        async read() { reads += 1; return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 55 }] }; },
    });
    t.after(() => disp());

    t.mock.timers.enable({ apis: ['setTimeout'] });
    const service = new QuotaService(root, { snapshotDir: dir, pollIntervalSec: 300 });
    t.after(() => service.dispose());
    await service.start();
    t.mock.timers.tick(2_000);
    await flushRealIoUntil(() => service.overview().providers[0]?.status === 'no-credential' && service.inFlight === undefined);
    service.pause();
    credsReady = true;
    t.mock.timers.tick(30_000);
    await flushRealIoUntil(() => false, 30);
    assert.equal(reads, 0, 'paused service never runs boot retry or provider reads');
    assert.equal(service.overview().providers[0]?.status, 'no-credential');
});
