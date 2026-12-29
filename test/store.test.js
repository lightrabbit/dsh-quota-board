/**
 * Client store：轮询随 Client 半启动（首次打开 Session 面板就有数据），
 * 一次读取失败时会保留上一份正常的快照数据，
 * 直到下一次手动刷新成功后再替换它。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createQuotaStore,
    CLIENT_POLL_MS,
    CLIENT_WARMUP_POLL_MS,
    CLIENT_WARMUP_RETRIES,
} from '../dist-test/client/store.js';
import { createTranslator, pickLocale } from '../dist-test/client/messages.js';

function snapshot(providers = []) {
    return { version: 1, generatedAtMs: Date.now(), providers };
}

/** 让挂起的微任务（以及真实的立即队列）全部排空。 */
function flush() {
    return new Promise(resolve => setImmediate(resolve));
}

/** 一个允许测试动态切换语言的 locale 替身。 */
function localeDouble(active = 'en') {
    const listeners = new Set();
    return {
        getSnapshot: () => ({ active }),
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        switch(next) {
            active = next;
            for (const listener of listeners) listener();
        },
    };
}

test('store: reading starts with the client half, not with the first open', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    const store = createQuotaStore({
        loadOverview: async () => {
            calls += 1;
            return snapshot();
        },
    });
    try {
        await flush();
        assert.equal(calls, 0, 'nothing is read before the client half starts');
        store.start();
        await flush();
        assert.equal(calls, 1, 'the section has a reading before the Session panel ever opens');
        assert.equal(store.getSnapshot().phase, 'ready');
        t.mock.timers.tick(CLIENT_POLL_MS);
        await flush();
        assert.equal(calls, 2, 'the background store keeps its snapshot current');
    }
    finally {
        store.dispose();
    }
});

test('store: start is idempotent, so a re-mount cannot fork a second poll loop', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    const store = createQuotaStore({
        loadOverview: async () => {
            calls += 1;
            return snapshot();
        },
    });
    try {
        store.start();
        store.start();
        await flush();
        assert.equal(calls, 1, 'a second start joins the running loop');
        t.mock.timers.tick(CLIENT_POLL_MS);
        await flush();
        assert.equal(calls, 2, 'one timer, one read per interval');
    }
    finally {
        store.dispose();
    }
});

test('store: opening the panel re-reads immediately instead of waiting for the next tick', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    const store = createQuotaStore({
        loadOverview: async () => {
            calls += 1;
            return snapshot();
        },
    });
    try {
        store.start();
        await flush();
        assert.equal(calls, 1);
        store.open();
        await flush();
        assert.equal(calls, 2, 'the panel opening refreshes the freshness stamp');
    }
    finally {
        store.dispose();
    }
});

test('store: an empty board retries on the warm-up cadence, then settles on the normal one', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    let providers = [];
    const store = createQuotaStore({
        loadOverview: async () => {
            calls += 1;
            return snapshot(providers);
        },
    });
    try {
        store.start();
        await flush();
        assert.equal(calls, 1, 'the load-time read');
        // 页面在 Host 完成首轮探测之前就加载好了：按预热节奏提前重试，
        // 而不是留着一个空看板干等一整个正常轮询周期。
        t.mock.timers.tick(CLIENT_WARMUP_POLL_MS);
        await flush();
        assert.equal(calls, 2, 'an empty board is retried at the warm-up cadence');

        // Host 已完成首轮探测：现在快照里有读数行了。
        providers = [{ providerId: 'p', displayName: 'P', status: 'ok', windows: [], fetchedAtMs: 1 }];
        t.mock.timers.tick(CLIENT_WARMUP_POLL_MS);
        await flush();
        assert.equal(calls, 3);
        assert.equal(store.getSnapshot().snapshot.providers.length, 1);

        // 已经热起来的看板不再按预热速度重试。
        t.mock.timers.tick(CLIENT_WARMUP_POLL_MS);
        await flush();
        assert.equal(calls, 3, 'a warm board is not polled at warm-up speed');
        t.mock.timers.tick(CLIENT_POLL_MS - CLIENT_WARMUP_POLL_MS);
        await flush();
        assert.equal(calls, 4, 'it settles on the normal cadence');
    }
    finally {
        store.dispose();
    }
});

test('store: warm-up retries are bounded, so an empty profile cannot poll forever', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    const store = createQuotaStore({
        loadOverview: async () => {
            calls += 1;
            return snapshot([]);
        },
    });
    try {
        store.start();
        await flush();
        for (let attempt = 0; attempt < CLIENT_WARMUP_RETRIES; attempt += 1) {
            t.mock.timers.tick(CLIENT_WARMUP_POLL_MS);
            await flush();
        }
        assert.equal(calls, 1 + CLIENT_WARMUP_RETRIES, 'the warm-up budget is spent exactly once');
        t.mock.timers.tick(CLIENT_WARMUP_POLL_MS);
        await flush();
        assert.equal(calls, 1 + CLIENT_WARMUP_RETRIES, 'no further warm-up retry once the budget is gone');
        t.mock.timers.tick(CLIENT_POLL_MS - CLIENT_WARMUP_POLL_MS);
        await flush();
        assert.equal(calls, 2 + CLIENT_WARMUP_RETRIES, 'it falls back to the normal cadence');
    }
    finally {
        store.dispose();
    }
});

test('store: a failed read keeps the previous document and reports the error', async () => {
    let fail = false;
    const good = snapshot([{ providerId: 'p', displayName: 'P', status: 'ok', windows: [], fetchedAtMs: 1 }]);
    const store = createQuotaStore({
        loadOverview: async () => {
            if (fail) throw new Error('HTTP 403 forbidden');
            return good;
        },
        // 手动刷新路径必须返回与轮询相同的错误形态。
        loadRefresh: async () => {
            throw new Error('HTTP 403 forbidden');
        },
    });
    try {
        store.start();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(store.getSnapshot().snapshot.providers.length, 1);
        fail = true;
        await store.refresh();
        assert.equal(store.getSnapshot().phase, 'error');
        assert.match(store.getSnapshot().error, /403/);
    }
    finally {
        store.dispose();
    }
});

test('store: a manual refresh adopts the refreshed snapshot and clears refreshing', async () => {
    const store = createQuotaStore({
        loadOverview: async () => snapshot([]),
        loadRefresh: async () => snapshot([{ providerId: 'fresh', displayName: 'Fresh', status: 'ok', windows: [], fetchedAtMs: 2 }]),
    });
    try {
        await store.refresh();
        const state = store.getSnapshot();
        assert.equal(state.refreshing, false);
        assert.equal(state.phase, 'ready');
        assert.equal(state.snapshot.providers[0].providerId, 'fresh');
    }
    finally {
        store.dispose();
    }
});

test('store: an unknown locale id falls back to English, zh picks Chinese', () => {
    assert.equal(pickLocale('zh-CN'), 'zh');
    assert.equal(pickLocale('fr'), 'en');
    assert.equal(pickLocale(undefined), 'en');
});

test('store: a locale switch republishes state and the translator follows it', async () => {
    const locale = localeDouble('en');
    const store = createQuotaStore({ locale, loadOverview: async () => snapshot() });
    try {
        const seen = [];
        store.subscribe(() => seen.push(store.getSnapshot().locale));
        assert.equal(store.getSnapshot().locale, 'en');
        locale.switch('zh-CN');
        assert.equal(store.getSnapshot().locale, 'zh');
        assert.deepEqual(seen, ['zh']);
        assert.equal(createTranslator('zh')('section.title'), '额度面板');
        assert.equal(createTranslator('en')('section.title'), 'Quota panel');
        assert.equal(createTranslator('en')('panel.updated', { seconds: 12 }), 'updated 12s ago');
        assert.equal(createTranslator('zh')('panel.updated', { seconds: 12 }), '12 秒前更新');
    }
    finally {
        store.dispose();
    }
});

test('store: disposal stops listening and forgets subscribers', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    const store = createQuotaStore({
        loadOverview: async () => {
            calls += 1;
            return snapshot();
        },
    });
    store.start();
    await flush();
    assert.equal(calls, 1);
    store.dispose();
    t.mock.timers.tick(CLIENT_POLL_MS * 3);
    await flush();
    assert.equal(calls, 1, 'a disposed store must not keep polling');
});

test('translator: an unknown key renders the key itself instead of an empty string', () => {
    assert.equal(createTranslator('en')('nope.missing'), 'nope.missing');
});

test('G7: a malformed host response is rejected, not rendered', async () => {
    const { fetchOverview } = await import('../dist-test/client/api.js');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ version: 1, generatedAtMs: 1, providers: 'nope' }), { status: 200 });
    try {
        await assert.rejects(fetchOverview(), /快照数据格式异常/);
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('G7: a valid host response passes through the parser', async () => {
    const { fetchOverview } = await import('../dist-test/client/api.js');
    const originalFetch = globalThis.fetch;
    const body = {
        version: 1,
        generatedAtMs: 1,
        providers: [{ providerId: 'p', displayName: 'P', status: 'ok', windows: [], fetchedAtMs: 1 }],
    };
    globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
    try {
        const { snapshot } = await fetchOverview();
        assert.equal(snapshot.providers.length, 1);
        assert.equal(snapshot.providers[0].providerId, 'p');
    }
    finally {
        globalThis.fetch = originalFetch;
    }
});

test('G7: a slow poll response cannot overwrite a newer manual refresh', async () => {
    // `load`（轮询）与 `refresh`（按钮）是两条独立的写入路径；无论两个响应
    // 以什么先后顺序返回，较旧的那个都必须输给较新的。
    const releases = [];
    const store = createQuotaStore({
        loadOverview: async () => new Promise((resolve) => {
            releases.push(() => resolve({ version: 1, generatedAtMs: 1, providers: [{ providerId: 'old', displayName: 'Old', status: 'ok', windows: [], fetchedAtMs: 1 }] }));
        }),
        loadRefresh: async () => ({ version: 1, generatedAtMs: 2, providers: [{ providerId: 'fresh', displayName: 'Fresh', status: 'ok', windows: [], fetchedAtMs: 2 }] }),
    });
    try {
        store.start();
        // 此时轮询在途：先发起一次手动刷新，再让在途轮询返回结果。
        await new Promise(resolve => setTimeout(resolve, 10));
        await store.refresh();
        assert.equal(store.getSnapshot().snapshot.providers[0].providerId, 'fresh');
        for (const release of releases) release();
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.equal(
            store.getSnapshot().snapshot.providers[0].providerId,
            'fresh',
            'the stale poll answer is discarded',
        );
    }
    finally {
        store.dispose();
    }
});
