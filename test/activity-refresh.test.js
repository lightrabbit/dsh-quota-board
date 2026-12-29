/**
 * 活动驱动的按供应商刷新（用户设计）：
 * - 纯 `ActivityThrottle`：持续活动期间前缘节流 10s，最后一个 hook
 *   信号之后后缘防抖 10s，运行绝不重叠；
 * - `llm/stream` 观察者：零分块改动、零额外延迟，正常结束、出错、消费方
 *   提前关闭与同步抛错都会触发落定，绝不破坏模型调用；
 * - `QuotaService` 集成：只读取匹配的供应商适配器，rowGroup 共享路由合并
 *   为一条规范行，快照合并保留其它行，长轮询 revision/waitForChange 会
 *   被唤醒，磁盘快照会持久化。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import { ActivityThrottle } from '../dist/core/activity-refresh.js';
import { installModelActivityHook, wrapActivityStream } from '../dist/host/activity-hook.js';
import { QuotaService } from '../dist/host/quota-service.js';
import * as quotaBoardPlugin from '../dist/index.js';

async function flushMicro(times = 20) {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** 小步推进 mock 定时器，步与步之间让真实 I/O（fsync）落定。 */
async function advanceTimers(t, ms, clock, step = 500) {
    let remaining = ms;
    while (remaining > 0) {
        const chunk = Math.min(step, remaining);
        if (clock !== undefined) clock.value += chunk;
        t.mock.timers.tick(chunk);
        await new Promise(resolve => setImmediate(resolve));
        await flushMicro(10);
        remaining -= chunk;
    }
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve));
    await flushMicro(20);
}

function makeThrottle(t, overrides = {}) {
    const runs = [];
    let nowMs = 100_000;
    const options = {
        throttleMs: () => 10_000,
        debounceMs: () => 10_000,
        enabled: () => true,
        resolveKey: id => (id === 'ignore' ? undefined : id),
        run: async (key) => { runs.push({ key, at: nowMs - 100_000 }); },
        now: () => nowMs,
        ...overrides,
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const scheduler = new ActivityThrottle(options);
    t.after(() => scheduler.dispose());
    const advance = async (ms) => {
        nowMs += ms;
        t.mock.timers.tick(ms);
        await flushMicro();
    };
    return { scheduler, runs, advance, setNow: (value) => { nowMs = value; } };
}

// ---------------------------------------------------------------------------
// 第 1 部分：ActivityThrottle 纯单元测试
// ---------------------------------------------------------------------------

test('ActivityThrottle: leading throttle on first poke + trailing debounce 10s after last signal', async (t) => {
    const { scheduler, runs, advance } = makeThrottle(t);
    scheduler.poke('kimi-coding');
    await flushMicro();
    assert.deepEqual(runs.map(r => r.at), [0], 'first poke triggers an immediate leading refresh');

    // 流在 1.2s 后结束：第二次 poke 不得重新触发节流（已过时间 < 10s），
    // 但会把后缘运行推到 lastSignal + 10s = 11.2s。
    await advance(1_200);
    scheduler.poke('kimi-coding');
    await advance(9_999);
    assert.equal(runs.length, 1, 'no trailing run before 10s quiet has elapsed');
    await advance(1);
    assert.deepEqual(runs.map(r => r.at), [0, 11_200], 'trailing refresh fires 10s after the last hook signal');
});

test('ActivityThrottle: continuous activity is throttled to one run per 10s, then exactly one trailing run after quiet', async (t) => {
    const { scheduler, runs, advance } = makeThrottle(t);
    // 从 t=0 到 t=24（含两端）每 2s 一次 poke。
    for (let at = 0; at <= 24_000; at += 2_000) {
        if (at > 0) await advance(2_000);
        scheduler.poke('kimi-coding');
        await flushMicro();
    }
    assert.deepEqual(runs.map(r => r.at), [0, 10_000, 20_000], 'continuous pokes produce a clean 10s cadence, never denser');

    // 最后一个信号在 t=24s：安静 10s 期间不运行，t=34s 来一次后缘运行。
    await advance(9_999);
    assert.equal(runs.length, 3);
    await advance(1);
    assert.deepEqual(runs.map(r => r.at), [0, 10_000, 20_000, 34_000]);

    // 之后保持安静：绝不会自行重复。
    await advance(60_000);
    assert.equal(runs.length, 4, 'trailing run is one-shot, does not self-perpetuate');
});

test('ActivityThrottle: slow in-flight run is never overlapped; due trailing run coalesces into one catch-up', async (t) => {
    let active = 0;
    let maxActive = 0;
    const starts = [];
    let clock = 0;
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const scheduler = new ActivityThrottle({
        throttleMs: () => 10_000,
        debounceMs: () => 10_000,
        enabled: () => true,
        resolveKey: id => id,
        now: () => clock,
        run: async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            starts.push(clock);
            if (starts.length === 1) await firstGate;
            active -= 1;
        },
    });
    t.after(() => scheduler.dispose());

    scheduler.poke('slow'); // t=0 启动第 1 次运行，保持在途状态
    await flushMicro();
    assert.equal(starts.length, 1);

    // t=10s 防抖触发时第 1 次运行还在进行：绝不允许启动并发运行。
    clock += 10_000;
    t.mock.timers.tick(10_000);
    await flushMicro();
    assert.equal(starts.length, 1, 'no overlapping run for the same key');
    assert.equal(maxActive, 1);

    // 结束第 1 次运行 → 恰好启动一次追赶运行。
    releaseFirst();
    await flushMicro();
    assert.equal(starts.length, 2, 'one catch-up trailing run runs after slow read finishes');
    assert.equal(maxActive, 1);

    // 推进到很久的安静之后：不会再有运行（追赶不会循环）。
    clock += 60_000;
    t.mock.timers.tick(60_000);
    await flushMicro();
    assert.equal(starts.length, 2);
});

test('ActivityThrottle: resolveKey undefined is ignored, enabled=false blocks and suppresses pending timers', async (t) => {
    let enabled = true;
    const { scheduler, runs, advance } = makeThrottle(t, { enabled: () => enabled });
    scheduler.poke('ignore');
    await advance(30_000);
    assert.equal(runs.length, 0, 'unmapped ids never schedule timers or runs');

    scheduler.poke('kimi-coding');
    await flushMicro();
    assert.equal(runs.length, 1);
    // 在防抖定时器触发之前禁用：定时器回调必须检查 enabled() 并跳过。
    enabled = false;
    await advance(30_000);
    assert.equal(runs.length, 1, 'trailing timer does not run once disabled');
    scheduler.poke('kimi-coding');
    await advance(30_000);
    assert.equal(runs.length, 1, 'pokes while disabled are ignored');
});

test('ActivityThrottle: keys are independent; cancel() aborts in-flight and keeps instance reusable; dispose() is terminal', async (t) => {
    let sawSignal;
    let finishSlow;
    const slowGate = new Promise((resolve) => { finishSlow = resolve; });
    const { scheduler, runs, advance } = makeThrottle(t, {
        run: async (key, signal) => {
            if (key === 'slow') {
                sawSignal = signal;
                await slowGate;
                return;
            }
            runs.push({ key, at: 0 });
        },
    });
    scheduler.poke('slow');
    scheduler.poke('fast');
    await flushMicro();
    assert.equal(sawSignal.aborted, false);
    assert.deepEqual(runs.map(r => r.key), ['fast'], 'key fast is unaffected by slow in-flight key');

    scheduler.cancel('slow');
    assert.equal(sawSignal.aborted, true, 'cancel aborts the in-flight signal for that key');
    assert.equal(scheduler.isPending('slow'), false);

    // cancel 之后实例仍可用：fast 还在自己的 10s 节流窗口内，
    // 所以它重新安排防抖（而非立即运行），防抖随后触发。
    scheduler.poke('fast');
    await flushMicro();
    assert.equal(runs.length, 1, 'second poke within throttleMs is throttled into debounce');
    await advance(10_000);
    assert.equal(runs.length, 2, 'debounce fires for fast after cancel(slow)');

    // dispose 会中止新的在途运行，并阻止之后所有 poke。
    sawSignal = undefined;
    scheduler.poke('slow');
    await flushMicro();
    scheduler.dispose();
    assert.equal(sawSignal.aborted, true, 'dispose aborts in-flight signal');
    scheduler.poke('fast');
    await advance(30_000);
    assert.equal(runs.length, 2, 'disposed scheduler never runs again');
    finishSlow();
    await flushMicro();
});

test('ActivityThrottle: a rejecting run is swallowed without unhandledRejection and later runs still execute', async (t) => {
    let unhandled = 0;
    const onUnhandled = () => { unhandled += 1; };
    process.on('unhandledRejection', onUnhandled);
    let calls = 0;
    try {
        const { scheduler, advance } = makeThrottle(t, {
            run: async () => {
                calls += 1;
                throw new Error('boom');
            },
        });
        scheduler.poke('k');
        await advance(10_000);
        scheduler.poke('k');
        await advance(10_000);
        assert.equal(calls, 3);
        assert.equal(unhandled, 0);
    }
    finally {
        process.removeListener('unhandledRejection', onUnhandled);
    }
});

// ---------------------------------------------------------------------------
// 第 2 部分：llm/stream 包装器与安装器
// ---------------------------------------------------------------------------

function chunkStream(items, hooks = {}) {
    return (async function* () {
        try {
            for (const item of items) {
                if (item instanceof Error) throw item;
                yield item;
            }
        }
        finally {
            hooks.onClose?.();
        }
    })();
}

test('llm/stream hook: notifies at start and settle, yields chunks unchanged, returns iterable synchronously', async () => {
    let listener;
    let listenerOptions;
    const fakeCtx = {
        on(event, fn, opts) {
            if (event === 'llm/stream') {
                listener = fn;
                listenerOptions = opts;
            }
            return () => undefined;
        },
    };
    const calls = [];
    installModelActivityHook(fakeCtx, provider => calls.push(provider));
    assert.deepEqual(listenerOptions, { global: true }, 'listener is global so child-scope llm calls are observed');

    const seen = [];
    const result = listener({ provider: 'kimi-coding' }, () => {
        assert.equal(calls.length, 1, 'onActivity(start) fires synchronously before next() is consumed');
        return chunkStream(['a', 'b', 'c']);
    });
    assert.equal(typeof result.then, 'undefined', 'waterfall listener returns AsyncIterable synchronously, not Promise');
    for await (const item of result) seen.push(item);
    assert.deepEqual(seen, ['a', 'b', 'c']);
    assert.deepEqual(calls, ['kimi-coding', 'kimi-coding'], 'start + settle each notify once with options.provider');
});

test('llm/stream hook: settle fires on upstream error, early consumer break (closes upstream) and sync next() throw', async () => {
    const t = { calls: 0 };
    const fakeCtx = {
        on: (_e, fn) => {
            t.listener = fn;
            return () => undefined;
        },
    };
    installModelActivityHook(fakeCtx, () => { t.calls += 1; });

    // 1. 上游在流中途抛错：错误仍会到达消费方，并通知落定。
    let count = 0;
    const boom = new Error('stream failed');
    const iter1 = t.listener({ provider: 'p1' }, () => chunkStream(['x', boom]));
    await assert.rejects(async () => {
        for await (const c of iter1) {
            void c;
            count += 1;
        }
    }, /stream failed/);
    assert.equal(count, 1);
    assert.equal(t.calls, 2, 'error stream fired start + settle (2 calls)');

    // 2. 消费方提前 break：上游 iterator.return() 执行其 finally，落定触发。
    t.calls = 0;
    let upstreamClosed = false;
    const iter2 = t.listener({ provider: 'p2' }, () => chunkStream(['a', 'b'], { onClose: () => { upstreamClosed = true; } }));
    for await (const c of iter2) {
        void c;
        break;
    }
    assert.equal(upstreamClosed, true, 'early break closes the upstream model stream cleanly');
    assert.equal(t.calls, 2);

    // 3. next() 同步抛错：开始与落定都已通知，抛错原样保留。
    t.calls = 0;
    assert.throws(() => t.listener({ provider: 'p3' }, () => { throw new Error('sync fail'); }), /sync fail/);
    assert.equal(t.calls, 2);
});

test('llm/stream hook: throwing onActivity callback never harms model stream; empty provider and disposer work', async () => {
    let disposed = false;
    let listener;
    const fakeCtx = {
        on: (_event, fn) => {
            listener = fn;
            return () => {
                disposed = true;
            };
        },
    };
    const off = installModelActivityHook(fakeCtx, () => { throw new Error('quota hook exploded'); });
    const result = listener({ provider: 'kimi-coding' }, () => chunkStream(['only']));
    const seen = [];
    for await (const item of result) seen.push(item);
    assert.deepEqual(seen, ['only'], 'callback exceptions never escape into model completion');

    let nextCalled = 0;
    const passthrough = listener({ provider: '' }, () => {
        nextCalled += 1;
        return chunkStream([]);
    });
    for await (const item of passthrough) void item;
    assert.equal(nextCalled, 1, 'empty provider bypasses observation without throwing');

    off();
    assert.equal(disposed, true, 'returned disposer unregisters the listener');
    void wrapActivityStream;
});

// ---------------------------------------------------------------------------
// 第 3 部分：QuotaService 定向刷新 + rowGroup + 长轮询集成
// ---------------------------------------------------------------------------

async function setupService(t, { routes, adapters, options = {} }) {
    const dir = await mkdtemp(join(tmpdir(), 'quota-activity-'));
    const root = new Context();
    const fiberHandles = [];
    const counts = Object.fromEntries(adapters.map(a => [a.id, 0]));

    const hostPlugin = {
        name: 'activity-test-host',
        apply(inner) {
            inner.provide('llm', {
                listProviders: () => routes.map(id => ({ id, name: id })),
                listConfigurableProviders: () => [],
            });
            inner.provide('credentials', {
                async readRecord() { return { kind: 'api-key', key: 'fixture-key' }; },
                async resolve() { return undefined; },
            });
        },
    };

    const registerExternal = adapterList => ({
        name: `external-${adapterList[0].id}`,
        inject: ['quotaAdapters'],
        apply(ctx) {
            for (const adapter of adapterList) ctx.quotaAdapters.register(adapter);
        },
    });

    t.after(async () => {
        for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve));
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    });

    await root.plugin(hostPlugin);
    await root.plugin(quotaBoardPlugin, { enabled: false });
    for (const adapter of adapters) {
        const handle = await root.plugin(registerExternal([adapter]));
        fiberHandles.push(handle);
    }

    const clock = { value: 1_700_000_000_000 };
    const service = new QuotaService(root, {
        snapshotDir: dir,
        manual: true, // 关掉后台整看板定时器噪音；refresh(true)/refreshRoute/pokeActivity 仍可用
        now: () => clock.value,
        ...options,
    });
    t.after(() => service.dispose());
    return { root, service, dir, clock, counts, fiberHandles, registerExternal, wrapReads: (originals) => {
        for (const adapter of adapters) {
            const orig = originals.get(adapter.id);
            adapter.read = async (ctx) => {
                counts[adapter.id] += 1;
                return orig(ctx);
            };
        }
    } };
}

test('QuotaService.refreshRoute: refreshes ONLY the matching adapter, preserves other rows, wakes long-poll and persists', async (t) => {
    const originals = new Map();
    let betaPercent = 50;
    const adapters = [
        { apiVersion: 1, id: 'ad-alpha', displayName: 'Alpha', match: { routeIds: ['alpha'] }, async read() { return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 10 }] }; } },
        { apiVersion: 1, id: 'ad-beta', displayName: 'Beta', match: { routeIds: ['beta'] }, async read() { return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: betaPercent }] }; } },
    ];
    for (const adapter of adapters) originals.set(adapter.id, adapter.read);
    const env = await setupService(t, { routes: ['alpha', 'beta', 'anthropic'], adapters });
    env.wrapReads(originals);

    const initial = await env.service.refresh(true);
    assert.equal(env.counts['ad-alpha'], 1);
    assert.equal(env.counts['ad-beta'], 1);
    const alphaBefore = initial.providers.find(p => p.providerId === 'alpha');
    const revBefore = env.service.revision;
    const longPoll = env.service.waitForChange(revBefore, 10_000);

    betaPercent = 67;
    const row = await env.service.refreshRoute('beta');
    assert.equal(row.providerId, 'beta');
    assert.equal(row.windows[0].usedPercent, 67);
    assert.equal(env.counts['ad-beta'], 2, 'target provider read again');
    assert.equal(env.counts['ad-alpha'], 1, 'non-target provider NOT read');
    assert.equal(await longPoll, true, 'targeted commit wakes long-poll waitForChange');

    const after = env.service.overview();
    assert.equal(after.providers.find(p => p.providerId === 'beta').windows[0].usedPercent, 67);
    assert.equal(after.providers.find(p => p.providerId === 'alpha'), alphaBefore, 'other provider row untouched by identity');

    // 磁盘上持久化的快照已经反映了这次定向行合并。
    const onDisk = JSON.parse(await readFile(join(env.dir, 'snapshot.json'), 'utf8'));
    assert.equal(onDisk.providers.find(p => p.providerId === 'beta').windows[0].usedPercent, 67);
    assert.equal(onDisk.providers.find(p => p.providerId === 'alpha').windows[0].usedPercent, 10);

    // 没有适配器的路由（no-api）是空操作。
    const miss = await env.service.refreshRoute('anthropic');
    assert.equal(miss, undefined);
    assert.equal(env.counts['ad-alpha'], 1);
});

test('QuotaService activity: shared rowGroup coalesces route ids to one canonical row and throttles/debounces per group', async (t) => {
    let calls = 0;
    let percent = 11;
    const shared = {
        apiVersion: 1,
        id: 'ad-shared',
        displayName: 'Shared',
        rowGroup: 'shared-acct',
        match: { routeIds: ['sb', 'sa'] }, // 按声明顺序，规范行 id 为 sb
        async read(ctx) {
            calls += 1;
            return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: percent }], ...(ctx.route.id ? {} : {}) };
        },
    };
    const solo = {
        apiVersion: 1,
        id: 'ad-solo',
        displayName: 'Solo',
        match: { routeIds: ['solo'] },
        async read() { return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 33 }] }; },
    };
    const env = await setupService(t, {
        routes: ['sa', 'sb', 'solo'],
        adapters: [shared, solo],
        options: { activityThrottleMs: () => 10_000, activityDebounceMs: () => 10_000 },
    });
    await env.service.refresh(true);
    assert.equal(calls, 1, 'baseline group read ran once for two routes');
    const soloCallsBefore = shared.calls;
    void soloCallsBefore;
    t.mock.timers.enable({ apis: ['setTimeout'] });

    // sa（组内非首位路由 id）上的活动会解析到规范行 sb。
    env.service.pokeActivity('sa');
    await advanceTimers(t, 100, env.clock);
    assert.equal(calls, 2, 'activity on sa triggered the shared group read');

    // 之后每隔 2s poke 一次：t=2s、4s、6s、8s 没有新运行；t=10s 触达节流间隔 → 运行。
    for (let i = 0; i < 5; i += 1) {
        await advanceTimers(t, 2_000, env.clock);
        env.service.pokeActivity(i % 2 === 0 ? 'sb' : 'sa');
        await flushMicro(30);
    }
    const beforeQuiet = calls;
    assert.equal(beforeQuiet, 3, 'throttled reads are leading t≈0.1s + t≈10.1s on top of baseline');

    // poke 停止后（最后一次在 t≈10.1s），安静 10s 后落地一次后缘读取。
    percent = 77;
    await advanceTimers(t, 10_200, env.clock);
    assert.equal(calls, beforeQuiet + 1, 'exactly one trailing group read after 10s quiet');
    const overview = env.service.overview();
    const sharedRows = overview.providers.filter(p => p.providerId === 'sb');
    assert.equal(sharedRows.length, 1, 'still one canonical row (sb), not duplicated by sa/sb pokes');
    assert.equal(sharedRows[0].windows[0].usedPercent, 77);
    assert.equal(sharedRows[0].windows[0].usedPercent !== undefined, true);
    // solo 供应商从未被活动 poke 触碰。
    assert.ok(overview.providers.find(p => p.providerId === 'solo').windows[0].usedPercent === 33);
});

test('QuotaService activity: pause(), pauseActivity() and dispose() stop pending timers; activityEnabled=false blocks only hook-driven runs', async (t) => {
    let enabledFlag = true;
    let soloCalls = 0;
    const solo = {
        apiVersion: 1,
        id: 'ad-solo',
        displayName: 'Solo',
        match: { routeIds: ['solo'] },
        async read() { soloCalls += 1; return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 20 }] }; },
    };
    const env = await setupService(t, {
        routes: ['solo'],
        adapters: [solo],
        options: { activityEnabled: () => enabledFlag, activityThrottleMs: () => 10_000, activityDebounceMs: () => 10_000 },
    });
    await env.service.refresh(true);
    assert.equal(soloCalls, 1);
    t.mock.timers.enable({ apis: ['setTimeout'] });

    // 待触发的后缘防抖被 pauseActivity 取消：定时器前进但不发生读取。
    soloCalls = 0; // 只干净地统计新读取：基线在上面已读过，初次读取后重置计数
    env.service.pokeActivity('solo');
    await advanceTimers(t, 1_000, env.clock);
    const afterLeading = soloCalls;
    assert.equal(afterLeading, 1, 'leading activity read ran');
    env.service.pauseActivity();
    await advanceTimers(t, 30_000, env.clock);
    assert.equal(soloCalls, 1, 'pauseActivity cancelled the trailing timer');

    // activityEnabled=false 抑制 poke，而显式 refreshRoute 仍然可用。
    enabledFlag = false;
    env.service.pokeActivity('solo');
    await advanceTimers(t, 30_000, env.clock);
    assert.equal(soloCalls, 1, 'activityEnabled=false ignores hook pokes');
    await env.service.refreshRoute('solo');
    assert.equal(soloCalls, 2, 'explicit refreshRoute is independent of activityRefresh switch');

    // pause() 抑制活动；dispose() 阻止销毁后的一切活动。
    enabledFlag = true;
    env.service.pause();
    env.service.pokeActivity('solo');
    await advanceTimers(t, 30_000, env.clock);
    assert.equal(soloCalls, 2);
    env.service.dispose();
    env.service.pokeActivity('solo');
    await advanceTimers(t, 30_000, env.clock);
    assert.equal(soloCalls, 2);
});
