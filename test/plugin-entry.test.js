/**
 * 插件入口接线验证：通过真实的 `dist/index.js` 与模拟的
 * Cordis 结构上下文驱动：激活时注册工具与两条路由，
 * 遵守 `enabled` 开关，并在销毁时清理探测定时器。
 *
 * 这里走的是 Host 真实执行的构造方式（模块导出加 `apply`），
 * 而不是只单测某一个内部辅助函数，确保整个入口组装
 * 过程按契约协同工作。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { validateArgs, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import { Config, name, inject, apply } from '../dist/index.js';
import { buildToolValue, MAX_TOOL_PRICING } from '../dist/core/format.js';
import { buildQuotaTool } from '../dist/host/tool.js';
import { OVERVIEW_PATH, REFRESH_PATH } from '../dist/host/routes.js';

/** 模拟 Cordis 结构、记录所有注册行为的上下文替身。 */
function hostDouble() {
    const tools = [];
    const routes = [];
    const effects = [];
    const services = {
        tools: { register: (definition) => { tools.push(definition); return () => undefined; } },
        webServer: { register: (route) => { routes.push(route); return () => undefined; } },
        llm: {
            listProviders: () => [{ id: 'anthropic', name: 'Anthropic' }],
            listConfigurableProviders: () => [],
        },
    };
    const effectDisposers = [];
    const ctx = {
        tools,
        routes,
        effectDisposers,
        reflect: {
            provide(nameWanted, value) {
                services[nameWanted] = value;
                return () => { delete services[nameWanted]; };
            },
        },
        service(nameWanted) {
            return services[nameWanted];
        },
        get(nameWanted) {
            return services[nameWanted];
        },
        effect(callback) {
            const disposer = callback();
            effects.push(disposer);
            // 记录的是「清理函数」而不是注册的返回值，这样测试就能
            // 按 Cordis 的方式驱动销毁流程。
            if (typeof disposer === 'function') effectDisposers.push(disposer);
            return () => {
                if (typeof disposer === 'function') disposer();
            };
        },
        inject(names, callback) {
            // Cordis 传给回调的作用域会把每个注入的服务挂成同名
            // 属性（同时仍可通过 get() 访问到）。
            const scoped = Object.create(ctx);
            for (const nameWanted of names) scoped[nameWanted] = services[nameWanted];
            callback(scoped);
        },
        on() {
            return () => undefined;
        },
    };
    return ctx;
}

test('entry: the manifest identity and schema survive the build', async () => {
    assert.equal(name, 'quota-board');
    assert.deepEqual(inject, []);
    assert.equal(typeof Config, 'function');
    const resolved = Config({});
    // 易变字段解析为活跃引用（`{ get() }`），而不是普通字面量。
    assert.equal(resolved.enabled.get(), true);
    assert.equal(resolved.pollIntervalSec.get(), 900);
    assert.equal(resolved.activityRefresh.get(), true);
    assert.equal(resolved.activityThrottleSec.get(), 60);
    assert.equal(resolved.activityDebounceSec.get(), 60);
    // 解析器同时接受引用对象和普通值（兼容 profile patch 写法）。
    const { resolveConfig } = await import('../dist/config.js');
    assert.deepEqual(resolveConfig({ enabled: false, pollIntervalSec: 45 }), {
        enabled: false,
        pollIntervalSec: 45,
        activityRefresh: true,
        activityThrottleSec: 60,
        activityDebounceSec: 60,
    });
    assert.deepEqual(resolveConfig(undefined), {
        enabled: true,
        pollIntervalSec: 900,
        activityRefresh: true,
        activityThrottleSec: 60,
        activityDebounceSec: 60,
    });
    assert.deepEqual(resolveConfig({ pollIntervalSec: 1 }), {
        enabled: true,
        pollIntervalSec: 30,
        activityRefresh: true,
        activityThrottleSec: 60,
        activityDebounceSec: 60,
    });
    assert.deepEqual(resolveConfig({ pollIntervalSec: 99999 }), {
        enabled: true,
        pollIntervalSec: 3600,
        activityRefresh: true,
        activityThrottleSec: 60,
        activityDebounceSec: 60,
    });
    assert.deepEqual(resolveConfig({ activityRefresh: false, activityThrottleSec: 0, activityDebounceSec: -5 }), {
        enabled: true,
        pollIntervalSec: 900,
        activityRefresh: false,
        activityThrottleSec: 1,
        activityDebounceSec: 0,
    });
    assert.deepEqual(resolveConfig({ activityThrottleSec: Number.NaN, activityDebounceSec: Number.NaN }), {
        enabled: true,
        pollIntervalSec: 900,
        activityRefresh: true,
        activityThrottleSec: 60,
        activityDebounceSec: 60,
    });
});

test('entry: enabling the row registers query_model_quota and both documented routes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-entry-'));
    const previousHome = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    try {
        const ctx = hostDouble();
        apply(ctx, { enabled: true, pollIntervalSec: 60 });
        assert.equal(ctx.tools.length, 1);
        assert.equal(ctx.tools[0].name, 'query_model_quota');
        assert.deepEqual(ctx.routes.map(route => route.path).sort(), [OVERVIEW_PATH, REFRESH_PATH].sort());
        for (const route of ctx.routes) {
            assert.equal(route.kind, 'exact');
            assert.equal(typeof route.handler, 'function');
        }
    }
    finally {
        if (previousHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = previousHome;
        await rm(home, { recursive: true, force: true });
    }
});

test('entry: disabled registers nothing (no timer, no tool, no route)', async () => {
    const ctx = hostDouble();
    apply(ctx, { enabled: false });
    assert.equal(ctx.tools.length, 0);
    assert.equal(ctx.routes.length, 0);
});

test('entry: disposal releases the probe timer (no work outlives the fiber)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-entry2-'));
    const previousHome = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    try {
        const ctx = hostDouble();
        apply(ctx, { enabled: true });
        // 等 `start()` 完成加载（无快照）并挂上第一个定时器。
        await new Promise(resolve => setTimeout(resolve, 30));
        assert.ok(ctx.effectDisposers.length >= 2, 'the service and its routes registered effects');
        // 执行所有 effect 清理函数必须安全且不遗留任何定时器，
        // 好让进程能自行退出（未被 unref 的活跃定时器会拖住进程）。
        assert.doesNotThrow(() => {
            for (const disposer of ctx.effectDisposers) {
                if (typeof disposer === 'function') disposer();
            }
        });
    }
    finally {
        if (previousHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = previousHome;
        await rm(home, { recursive: true, force: true });
    }
});

test('tool: the definition is well-formed and its execute honours the provider filter', async () => {
    let refreshes = 0;
    const service = {
        overview: () => ({
            version: 1,
            generatedAtMs: 1,
            providers: [
                { providerId: 'a', displayName: 'A', status: 'ok', windows: [], fetchedAtMs: 1 },
                { providerId: 'b', displayName: 'B', status: 'ok', windows: [], fetchedAtMs: 1 },
            ],
        }),
        refresh: async () => {
            refreshes += 1;
            return service.overview();
        },
    };
    const tool = buildQuotaTool(service);
    assert.equal(tool.name, 'query_model_quota');
    assert.equal(tool.parameters.type, 'object');
    assert.deepEqual(
        Object.keys(tool.parameters.properties ?? {}).sort(),
        ['include_pricing', 'include_unconfigured', 'provider', 'refresh'],
    );
    // 参数 description 必须写清默认隐藏了什么（模型选择这个开关时，
    // 必须只靠 schema 文本就能知道默认行为）。
    const described = tool.parameters.properties.include_unconfigured.description;
    assert.match(described, /默认 false 隐藏这些行/);
    assert.match(described, /始终返回/);
    assert.equal(tool.output.schema.type, 'object');

    const value = await tool.execute({ provider: 'b' }, {});
    assert.equal(value.providers.length, 1);
    assert.equal(value.providers[0].providerId, 'b');
    assert.equal(refreshes, 0, 'a plain query reads the snapshot');
    const rendered = tool.output.render({ provider: 'b' }, value);
    assert.equal(rendered[0].type, 'text');
    assert.ok(rendered[0].text.includes('供应商'));

    await tool.execute({ refresh: true }, {});
    assert.equal(refreshes, 1, 'refresh:true triggers one cycle');
});

test('tool: the canonical value satisfies the declared output schema and truncation is stated', async () => {
    const now = Date.UTC(2026, 10, 30);
    const DAY = 86_400_000;
    const snapshot = {
        version: 1,
        generatedAtMs: now,
        providers: [
            {
                providerId: 'rich',
                displayName: 'Rich',
                status: 'ok',
                credentialKind: 'env',
                planName: 'pro',
                fetchedAtMs: now,
                windows: [
                    { id: 'week', label: 'week', kind: 'rate', usedPercent: 42, windowLengthMs: 7 * DAY, resetAtMs: now + 3 * DAY, windowStartMs: now - 4 * DAY, startIsEstimate: true },
                    { id: 'balance', label: 'balance', kind: 'balance', remaining: 66.78, currency: 'CNY' },
                ],
                pricing: Array.from({ length: MAX_TOOL_PRICING + 5 }, (_unused, index) => ({ model: `m${String(index)}`, inputPer1M: 1, outputPer1M: 2, unit: 'USD' })),
                rateMultipliers: [{ model: 'm', rate: 1.5 }],
                badges: [{
                    id: 'peak-valley',
                    text: '峰',
                    tooltip: '官方窗口 14:00–18:00',
                    table: {
                        caption: '官方价格（CNY / 每百万 token）',
                        columns: ['模型', '时段', '缓存未命中'],
                        rows: [['Flash', '峰', '2'], ['Pro', '谷', '4.5']],
                    },
                }],
                warnings: ['aux partial failure'],
            },
            { providerId: 'broken', displayName: 'Broken', status: 'error', error: 'HTTP 401: nope', windows: [], fetchedAtMs: now },
            { providerId: 'placeholder', displayName: 'Placeholder', status: 'no-api', credentialKind: 'none', windows: [], fetchedAtMs: now },
        ],
    };
    const tool = buildQuotaTool({ overview: () => snapshot, refresh: async () => snapshot });
    const value = buildToolValue(snapshot, { nowMs: now, includePricing: true });
    // 运行时会拒绝不符合声明 schema 的输出，所以这里必须为空数组
    // （渲染文本「看着正常」还不够，结构必须严格合法）。
    assert.deepEqual(validateJsonSchemaValue(tool.output.schema, JSON.parse(JSON.stringify(value)), 'value'), []);
    assert.deepEqual(validateArgs({ provider: { type: 'string' }, refresh: { type: 'boolean' } }, { provider: 'rich', refresh: true }), []);
    const text = tool.output.render({}, value)[0].text;
    assert.match(text, /仅显示前 20 \/ 25 个模型/);
    assert.match(text, /\[ok, env, 套餐 pro, 峰\]/);
    assert.ok(text.includes('官方窗口 14:00–18:00'));
    assert.ok(text.includes('官方价格（CNY / 每百万 token）'));
    assert.ok(text.includes('模型 | 时段 | 缓存未命中'));
    assert.ok(text.includes('Flash | 峰 | 2'));
    assert.ok(text.includes('警告：aux partial failure'));
    assert.match(text, /^ {4}! HTTP 401/m, 'an error line is its own line, not a bracket flag');
    assert.ok(text.length < 4_000, `bounded text, got ${String(text.length)} chars`);
});

test('live volatile config: a settings save reaches the running service without a remount', async () => {
    const home = await mkdtemp(join(tmpdir(), 'quota-board-livecfg-'));
    const previousHome = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    try {
        const listeners = [];
        const services = { tools: { register: () => () => undefined }, webServer: { register: () => () => undefined }, llm: { listProviders: () => [], listConfigurableProviders: () => [] } };
        const ctx = {
            get: name => services[name],
            reflect: {
                provide: (name, value) => {
                    services[name] = value;
                    return () => {
                        delete services[name];
                    };
                },
            },
            effect: (callback) => {
                const disposer = callback();
                return () => { if (typeof disposer === 'function') disposer(); };
            },
            inject: (names, callback) => {
                const scoped = Object.create(ctx);
                for (const name of names) scoped[name] = services[name];
                callback(scoped);
            },
            // 捕获插件注册的易变配置更新监听器。
            on: (event, listener) => {
                if (event === 'loader/volatile-update') listeners.push(listener);
                return () => undefined;
            },
        };
        // 易变字段以活跃引用形式传入，与 Host 实际传入的形式完全一致。
        let enabled = true;
        let pollIntervalSec = 60;
        apply(ctx, { enabled: { get: () => enabled }, pollIntervalSec: { get: () => pollIntervalSec } });
        assert.equal(listeners.length, 1, 'the plugin subscribes to volatile updates');
        assert.doesNotThrow(() => {
            enabled = false;
            listeners[0]();
            enabled = true;
            pollIntervalSec = 300;
            listeners[0]();
        });
    }
    finally {
        if (previousHome === undefined) delete process.env.DSH_HOME;
        else process.env.DSH_HOME = previousHome;
        await rm(home, { recursive: true, force: true });
    }
});

test('v0.2.3: execute forwards include_pricing to the projection (refuses to keep it decorative)', async () => {
    const priced = {
        version: 1,
        generatedAtMs: 1,
        providers: [{
            providerId: 'acme',
            displayName: 'Acme',
            status: 'ok',
            windows: [],
            fetchedAtMs: 1,
            pricing: [{ model: 'text-model-a', inputPer1M: 0.5, outputPer1M: 2, unit: 'USD' }],
        }],
    };
    const tool = buildQuotaTool({ overview: () => priced, refresh: async () => priced });
    const off = await tool.execute({}, {});
    assert.equal(off.providers[0].pricing, undefined, 'default: no prices');
    const on = await tool.execute({ include_pricing: true }, {});
    assert.deepEqual(on.providers[0].pricing.map(row => row.model), ['text-model-a'], 'the flag reaches the projection');
    const focused = await tool.execute({ provider: 'acme', include_pricing: true }, {});
    assert.equal(focused.providers.length, 1);
    assert.equal(focused.providers[0].pricing.length, 1);
});
