/**
 * 第二轮评审回归测试（lead 的 G 批次与 Kimi 评审的 K 批次），
 * 全部通过真实的构建产物执行验证。
 *
 * 测试按评审发现项的编号分组，方便后续读者把每条断言
 * 准确追溯到它所守护的那一条评审问题。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QuotaService, withStaleNumbers } from '../dist/host/quota-service.js';
import { buildToolValue, renderToolText, MAX_TOOL_TEXT_CHARS } from '../dist/core/format.js';
import { MAX_TOOL_PROVIDERS } from '../dist/core/format.js';
import { parseSnapshot, parseProviderRow } from '../dist/core/types.js';
import { QuotaAdapterTable } from '../dist/core/adapter-registry.js';
import { foldAliasRoutes } from '../dist/core/fold.js';
import { createBuiltInAdapters } from '../dist/host/builtin-adapters.js';

const NOW = Date.UTC(2026, 10, 30, 12);
const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
const DEEPSEEK_URL = 'https://api.deepseek.com/user/balance';

const builtIns = createBuiltInAdapters({ get: () => undefined });
const builtInTable = new QuotaAdapterTable();
for (const adapter of builtIns.adapters) builtInTable.register(adapter);

/** 构造一个 ctx：含一条 LLM 路由列表、凭据替身与可选的 settings。 */
function ctxWith({ routes, credentialKey = 'fixture-key', resolveRecord = undefined, settings = {}, connection = undefined }) {
    const services = {
        llm: {
            listProviders: () => routes.map(id => ({ id, name: id })),
            listConfigurableProviders: () => [],
        },
        credentials: {
            async readRecord(key) {
                if (resolveRecord !== undefined) return resolveRecord(key);
                return { kind: 'api-key', key: credentialKey };
            },
            async resolve(_ref) {
                return { value: credentialKey };
            },
        },
        settings: { get: ns => settings[ns] },
        ...(connection === undefined ? {} : { connection }),
    };
    return { get: name => services[name] };
}

async function withTempDir(run) {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-r2-'));
    try {
        await run(dir);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}

const KIMI_BODY = {
    limits: [
        { detail: { name: 'Five hours', used: 7, remaining: 93, limit: 100, resetTime: NOW + 2 * HOUR }, window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' } },
        { detail: { name: 'Weekly', used: 32, remaining: 68, limit: 100, resetTime: NOW + 3 * 24 * HOUR }, window: { duration: 10080, timeUnit: 'TIME_UNIT_MINUTE' } },
    ],
};

// ── K1：所有错误路径都经过同一个脱敏出口 ────────────────────────────────────
test('K1: an unprefixed custom key shape is redacted by literal replacement on every path', async () => {
    await withTempDir(async (dir) => {
    // 没有已知前缀：只有精确的字面量替换能抓住这一例。
        const secret = 'tfk_CUSTOM0123456789abcdefghij';
        const ctx = ctxWith({ routes: ['kimi-coding'], credentialKey: secret });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
            fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: `bad credential ${secret} for this plan` }) }),
        });
        const snapshot = await service.refresh(true);
        const row = snapshot.providers[0];
        assert.equal(row.status, 'error');
        assert.equal(row.error.includes(secret), false);
        assert.equal((await readFile(service.snapshotPath, 'utf8')).includes(secret), false);
    });
});

test('K1: a long message whose secret straddles the truncation point is still redacted', async () => {
    await withTempDir(async (dir) => {
        const secret = 'tfk_LONG0123456789abcdefghijklmnop';
        const padding = 'x'.repeat(90);
        const ctx = ctxWith({ routes: ['kimi-coding'], credentialKey: secret });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
            fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ message: `${padding} ${secret} trailing words` }) }),
        });
        const snapshot = await service.refresh(true);
        // 秘密串起点在 120 字符摘要截断点之后；截断必须发生在脱敏之
        // 后，否则残留的前缀会造成泄漏。
        assert.equal(snapshot.providers[0].error.includes(secret.slice(0, 20)), false);
        assert.equal((await readFile(service.snapshotPath, 'utf8')).includes(secret.slice(0, 20)), false);
    });
});

// ── K5：中止/销毁必须阻止一轮刷新提交结果 ──────────────────────────────────
test('K5: disposing mid-cycle aborts the probes and commits nothing', async () => {
    await withTempDir(async (dir) => {
        const ctx = ctxWith({ routes: ['kimi-coding'] });
        let releaseProbe;
        const gate = new Promise((resolve) => { releaseProbe = resolve; });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
            fetchImpl: async () => {
                await gate;
                return { ok: true, status: 200, json: async () => KIMI_BODY };
            },
        });
        const cycle = service.refresh(true);
        // 让这轮刷新先启动探测，随后销毁服务。
        await new Promise(resolve => setTimeout(resolve, 20));
        service.dispose();
        releaseProbe();
        const returned = await cycle;
        // 没有任何内容被提交：内存中的快照仍然是初始的空快照，
        // 磁盘上也没有写出任何文件。
        assert.deepEqual(returned.providers, []);
        assert.deepEqual(service.overview().providers, []);
        await assert.rejects(readFile(service.snapshotPath, 'utf8'));
    });
});

test('K5: the abort signal is handed to the seam, so a slow read stops early', async () => {
    await withTempDir(async (dir) => {
        const seen = [];
        const ctx = ctxWith({ routes: ['qwenwork'] });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            qwenworkSeam: {
                async getAccountContext(opts) {
                    seen.push(opts);
                    // 按真实衔接点的方式响应 signal。
                    await new Promise((resolve, reject) => {
                        const timer = setTimeout(resolve, 500);
                        opts?.signal?.addEventListener('abort', () => {
                            clearTimeout(timer);
                            reject(new Error('aborted'));
                        }, { once: true });
                    });
                    return { quota: { total: 10, used: 1, remaining: 9, unit: 'credits' } };
                },
            },
        });
        const cycle = service.refresh(true);
        await new Promise(resolve => setTimeout(resolve, 20));
        service.dispose();
        const snapshot = await cycle;
        assert.equal(snapshot.providers.length, 0, 'an aborted cycle commits nothing');
    });
});

test('K5: the snapshot temp file name is unique per write', async () => {
    const { writeJsonAtomic } = await import('../dist/host/snapshot-store.js');
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-tmp-'));
    try {
        const target = join(dir, 'x.json');
        // 同一毫秒内的两次写入不得在临时文件名上相撞。
        await Promise.all([writeJsonAtomic(target, { a: 1 }), writeJsonAtomic(target, { a: 2 })]);
        const text = await readFile(target, 'utf8');
        assert.ok(text.includes('"a"'));
        const leftovers = (await import('node:fs/promises')).readdir;
        const files = await leftovers(dir);
        assert.deepEqual(files, ['x.json'], 'no temp file outlives a write');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});

// ── K6：parseSnapshot 按白名单重建，丢弃非法行 ─────────────────────────────
test('K6: a provider row without a windows array is dropped, not trusted', () => {
    const parsed = parseSnapshot({
        version: 1,
        generatedAtMs: 1,
        providers: [{}, { providerId: 1 }, { providerId: 'ok', status: 'ok', windows: [] }],
    });
    assert.ok(parsed !== undefined);
    assert.equal(parsed.providers.length, 1, 'only the well-formed row survives');
    assert.equal(parsed.providers[0].providerId, 'ok');
    // 评审者遇到的确切崩溃：对 `providers:[{}]` 调用 buildToolValue。
    const value = buildToolValue({ version: 1, generatedAtMs: 1, providers: [{}] });
    assert.deepEqual(value.providers, []);
    assert.doesNotThrow(() => renderToolText(value));
});

test('K6: an unknown secret-shaped field cannot survive the parse', () => {
    const row = parseProviderRow({
        providerId: 'p',
        displayName: 'P',
        status: 'ok',
        windows: [],
        fetchedAtMs: 1,
        credentialValue: 'sk-must-not-survive',
        apiKey: 'sk-must-not-survive',
        _token: 'sk-must-not-survive',
    });
    assert.ok(row !== undefined);
    assert.equal(JSON.stringify(row).includes('must-not-survive'), false);
    assert.deepEqual(Object.keys(row).sort(), ['displayName', 'fetchedAtMs', 'providerId', 'status', 'windows']);
});

test('K6: invalid windows are dropped while valid siblings are kept', () => {
    const row = parseProviderRow({
        providerId: 'p',
        displayName: 'P',
        status: 'ok',
        fetchedAtMs: 1,
        windows: [
            { id: 'week', label: 'week', kind: 'rate', usedPercent: 42 },
            { id: 'x', label: 'x', kind: 'nonsense' },
            'not an object',
            { id: 'balance', label: 'balance', kind: 'balance', remaining: 5, currency: 'CNY' },
        ],
    });
    assert.ok(row !== undefined);
    assert.deepEqual(row.windows.map(window => window.id), ['week', 'balance']);
});

test('K6: a v1 document round-trips (no over-strict rejection of a healthy snapshot)', () => {
    const original = {
        version: 1,
        generatedAtMs: NOW,
        providers: [{
            providerId: 'kimi-coding',
            displayName: 'Kimi',
            planName: 'pro',
            status: 'ok',
            credentialKind: 'env',
            fetchedAtMs: NOW,
            windows: [{ id: 'week', label: 'week', kind: 'rate', usedPercent: 32, resetAtMs: NOW + WEEK, windowLengthMs: WEEK, windowStartMs: NOW, startIsEstimate: true }],
            pricing: [{ model: 'text-model-a', inputPer1M: 1, outputPer1M: 2, unit: 'USD', source: 'custom' }],
        }],
    };
    const parsed = parseSnapshot(original);
    assert.ok(parsed !== undefined);
    assert.deepEqual(parsed, original);
});

test('K6: out-of-range percents are clamped and non-finite numbers dropped', () => {
    const row = parseProviderRow({
        providerId: 'p',
        displayName: 'P',
        status: 'ok',
        fetchedAtMs: 1,
        windows: [{ id: 'w', label: 'w', kind: 'rate', usedPercent: 400, remaining: Number.POSITIVE_INFINITY, resetAtMs: Number.NaN }],
    });
    assert.ok(row !== undefined);
    const window = row.windows[0];
    assert.equal(window.usedPercent, 100);
    assert.equal(window.remaining, undefined);
    assert.equal(window.resetAtMs, undefined);
});

// ── K8：文本在快照/工具边界处设上限 ────────────────────────────────────────
test('K8: one pathological display name cannot bloat the tool output', () => {
    const huge = 'N'.repeat(50_000);
    const value = buildToolValue({
        version: 1,
        generatedAtMs: NOW,
        providers: [{
            providerId: 'p',
            displayName: huge,
            status: 'ok',
            fetchedAtMs: NOW,
            windows: [{ id: 'w', label: huge, kind: 'rate', usedPercent: 10 }],
            pricing: [{ model: huge, inputPer1M: 1, outputPer1M: 2, unit: 'USD' }],
            error: huge,
        }],
    });
    const text = renderToolText(value);
    assert.ok(text.length <= MAX_TOOL_TEXT_CHARS, `bounded text, got ${String(text.length)}`);
    assert.ok(value.providers[0].displayName.length < 200);
    assert.ok(value.providers[0].windows[0].label.length < 200);
});

test('K8: at the row caps, long-but-legal fields still hit the TEXT cap', () => {
    // 每个字段都在各自的单字段上限（80 字符）之内，但总量会达到约 7 万
    // 字符：单靠行级上限约束不住输出大小。
    const wide = 'W'.repeat(80);
    const providers = Array.from({ length: MAX_TOOL_PROVIDERS }, (_unused, index) => ({
        providerId: `p${String(index)}`,
        displayName: `P${String(index)} ${wide}`,
        status: 'ok',
        fetchedAtMs: NOW,
        windows: Array.from({ length: 12 }, (_w, wi) => ({ id: `w${String(wi)}`, label: wide, kind: 'rate', usedPercent: 50, resetAtMs: NOW + WEEK })),
    }));
    const text = renderToolText(buildToolValue({ version: 1, generatedAtMs: NOW, providers }));
    assert.ok(text.length <= MAX_TOOL_TEXT_CHARS, `bounded text, got ${String(text.length)}`);
    assert.match(text, /文本已截断/, 'the truncation is stated');
});

test('K8: truncation cuts the DATA section only — the framing (header + footer) survives it', () => {
    // 页脚（`… showing N of M providers`）只有在供应商数量上限真正生效时
    // 才会出现，所以本例必须超过 MAX_TOOL_PROVIDERS：恰好等于上限时
    // `providersTruncated` 是 undefined，页脚被丢掉也没人会发现（这正是
    // QA 找到的缺口）。
    const wide = 'W'.repeat(80);
    const total = MAX_TOOL_PROVIDERS + 10;
    const providers = Array.from({ length: total }, (_unused, index) => ({
        providerId: `p${String(index)}`,
        displayName: `P${String(index)} ${wide}`,
        status: 'ok',
        fetchedAtMs: NOW,
        windows: Array.from({ length: 12 }, (_w, wi) => ({ id: `w${String(wi)}`, label: wide, kind: 'rate', usedPercent: 50, resetAtMs: NOW + WEEK })),
    }));
    const text = renderToolText(buildToolValue({ version: 1, generatedAtMs: NOW, providers }));

    assert.ok(text.length <= MAX_TOOL_TEXT_CHARS, `bounded text, got ${String(text.length)}`);
    assert.match(text, /文本已截断/, 'the truncation is stated');
    // ① 页眉属于框架而非数据：它必须是最前面的第一行。
    assert.ok(text.startsWith('模型额度看板'), 'the header must survive the truncation');
    // ② 供应商数量上限的说明必须仍然可读：它告诉模型存在上千个供应商，
    // 而这里只展示了四十个。
    assert.ok(
        text.includes(`… 仅显示 ${String(MAX_TOOL_PROVIDERS)} / ${String(total)} 个供应商`),
        `the footer must survive the truncation, got tail: ${text.slice(-200)}`,
    );
});

// ── G5：过期数字保留其原始抓取时间 ─────────────────────────────────────────
test('G5: a failed probe keeps the previous windows AND their original fetchedAtMs', () => {
    const previous = {
        providerId: 'p',
        displayName: 'P',
        status: 'ok',
        windows: [{ id: 'week', label: 'week', kind: 'rate', usedPercent: 10 }],
        pricing: [{ model: 'm', inputPer1M: 1, outputPer1M: 2, unit: 'USD' }],
        fetchedAtMs: 1_000,
    };
    const failed = { providerId: 'p', displayName: 'P', status: 'error', error: 'HTTP 401', windows: [], fetchedAtMs: 9_000 };
    const merged = withStaleNumbers(failed, previous);
    assert.equal(merged.status, 'error');
    assert.equal(merged.windows.length, 1);
    assert.equal(merged.pricing.length, 1);
    assert.equal(merged.fetchedAtMs, 1_000, 'the old numbers must not wear a fresh timestamp');
});

test('G5: a service cycle surfaces the older fetch time after a failure', async () => {
    await withTempDir(async (dir) => {
        let clock = 1_000;
        let fail = false;
        const ctx = ctxWith({ routes: ['kimi-coding'] });
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            now: () => clock,
            fetchImpl: async () => {
                if (fail) return { ok: false, status: 401, json: async () => ({ message: 'expired' }) };
                return { ok: true, status: 200, json: async () => KIMI_BODY };
            },
        });
        const first = await service.refresh(true);
        const firstFetchedAt = first.providers[0].fetchedAtMs;
        fail = true;
        clock = 60_000;
        const second = await service.refresh(true);
        assert.equal(second.providers[0].status, 'error');
        assert.ok(second.providers[0].windows.length > 0, 'numbers survive');
        assert.equal(second.providers[0].fetchedAtMs, firstFetchedAt);
    });
});

// ── G8：settings 经「脱敏版」describe 读取 ─────────────────────────────────
test('G8: readNamespace asks for the default (redacted) describe', async () => {
    const { readNamespace, looksRedacted, piAiProfile } = await import('../dist/host/namespace.js');
    const calls = [];
    const ctx = {
        get: name => (name === 'settings'
            ? {
                    describe: (options) => {
                        calls.push(options);
                        return [{ ns: 'llm-pi-ai', value: { providers: { 'kimi-coding': { apiKeyEnv: 'KIMI_KEY', baseURL: 'https://api.kimi.com/coding/v1' } } } }];
                    },
                }
            : undefined),
    };
    assert.ok(readNamespace(ctx, 'llm-pi-ai') !== undefined);
    assert.deepEqual(calls, [undefined], 'no redactSecrets:false is ever requested');
    // 被打码的值不是可用事实。
    assert.equal(looksRedacted('[redacted]'), true);
    assert.equal(looksRedacted('***'), true);
    assert.equal(looksRedacted('KIMI_KEY'), false);
    const maskedCtx = {
        get: name => (name === 'settings'
            ? { describe: () => [{ ns: 'llm-pi-ai', value: { providers: { p: { apiKeyEnv: '[redacted]' } } } }] }
            : undefined),
    };
    assert.equal(piAiProfile(maskedCtx, 'p'), undefined, 'a redacted reference reads as absent, never as a real name');
});

test('G8: the DeepSeek env fallback ignores a masked apiKeyEnv and uses the default', async () => {
    const { deepseekApiKeyEnv } = await import('../dist/host/namespace.js');
    const ctx = {
        get: name => (name === 'settings' ? { get: () => ({ apiKeyEnv: '***' }) } : undefined),
    };
    assert.equal(deepseekApiKeyEnv(ctx), 'DEEPSEEK_API_KEY');
});

// ── G9：Codex peer 只创建一次，随客户端一起释放 ────────────────────────────
test('G9: one Codex client reuses ONE owner peer across reads and disposes it', async () => {
    const peers = [];
    let disposals = 0;
    const connection = {
        createSharedFetchHandler: () => ({
            async fetch() {
                return Response.json({
                    type: 'server-response',
                    rpcId: 'x',
                    result: { ok: true, value: { rateLimits: [{ id: 'codex', windows: [{ usedPercent: 1, windowSeconds: 604800, resetsAt: 1796440875 }] }] } },
                });
            },
        }),
        createPeer() {
            const peer = { id: peers.length, async dispose() { disposals += 1; } };
            peers.push(peer);
            return peer;
        },
    };
    const { createCodexRpcClient } = await import('../dist/host/codex-rpc.js');
    const client = createCodexRpcClient({ get: name => (name === 'connection' ? connection : undefined) });
    await client.read();
    await client.read();
    await client.read();
    assert.equal(peers.length, 1, 'one owner peer per client, not one per cycle');
    await client.dispose();
    assert.equal(disposals, 1);
    const after = await client.read();
    assert.equal(after.windows.length, 0, 'a disposed client refuses silently');
});

test('G9: the quota service disposes its Codex peer with itself', async () => {
    await withTempDir(async (dir) => {
        let disposals = 0;
        const connection = {
            createSharedFetchHandler: () => ({
                async fetch() {
                    return Response.json({
                        type: 'server-response',
                        rpcId: 'x',
                        result: { ok: true, value: { rateLimits: [{ id: 'codex', windows: [{ usedPercent: 1, windowSeconds: 604800, resetsAt: 1796440875 }] }] } },
                    });
                },
            }),
            createPeer: () => ({ async dispose() { disposals += 1; } }),
        };
        const ctx = ctxWith({
            routes: ['openai-codex'],
            resolveRecord: key => (String(key).includes('codex-subscription')
                ? { kind: 'grant', payload: { accounts: [{ id: 'a', credential: { access: 'a', accountId: 'acct' } }] } }
                : undefined),
            connection,
        });
        const service = new QuotaService(ctx, { snapshotDir: dir, manual: true, now: () => NOW });
        const snapshot = await service.refresh(true);
        assert.equal(snapshot.providers[0].status, 'ok');
        service.dispose();
        await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(disposals, 1, 'the peer is released with the service');
    });
});

// ── G11：折叠解析计费族的方式与探测一致 ────────────────────────────────────
test('G11: a live custom-id route folds the dormant catalog alias of its family', () => {
    const routes = [
        { id: 'my-zai', live: true, baseURL: 'https://api.z.ai/api/paas/v4' },
        { id: 'zai', live: false },
    ];
    assert.equal(builtInTable.resolveAdapter('my-zai', routes[0].baseURL), builtInTable.resolveAdapter('zai'), 'the probe would resolve it');
    assert.deepEqual(foldAliasRoutes(routes, builtInTable).map(route => route.id), ['my-zai']);
});

test('G11: two live routes of one family both survive (two real accounts)', () => {
    const routes = [
        { id: 'zai', live: true },
        { id: 'zai-coding', live: true },
    ];
    assert.deepEqual(foldAliasRoutes(routes, builtInTable).map(route => route.id), ['zai', 'zai-coding']);
});

test('G11: the host fills baseURL before folding (a custom id does not double the row)', () => {
    // 纯折叠层从不接触 Context；baseURL 由宿主提供。
    const withoutBaseUrl = foldAliasRoutes([
        { id: 'my-zai', live: true },
        { id: 'zai', live: false },
    ], builtInTable);
    assert.equal(withoutBaseUrl.length, 2, 'without a baseURL the family is unknown — a documented limit');
    const withBaseUrl = foldAliasRoutes([
        { id: 'my-zai', live: true, baseURL: 'https://api.z.ai/api/paas/v4' },
        { id: 'zai', live: false },
    ], builtInTable);
    assert.equal(withBaseUrl.length, 1);
});

// ── G5/P3-1：DeepSeek 回退限定在计费族内（否定方向） ────────────────────────────
// QA 发现这里没有守护：把 `routeBaseUrl`/`resolveCredential` 放宽回所有路由，
// 208 个测试依然全绿——因为没有任何断言要求外部路由
// 不得继承 DeepSeek 的端点或 key。

/** llm-deepseek 插件自身的默认端点。 */
const DEEPSEEK_BASE = 'https://api.deepseek.com/anthropic';

/**
 * 让单条路由走一遍真实的 QuotaService，记录解析了哪些凭据引用、
 * 抓取了哪些 URL。
 *
 * @param routeId 要枚举的单条供应商路由。
 * @param opts.deepseekNamespace 是否配置了 `llm-deepseek`。
 * @param opts.fetchBody 每次探测应答的响应体。
 */
async function probeFamily(routeId, { deepseekNamespace = { baseURL: DEEPSEEK_BASE }, fetchBody = { success: true, data: { level: 'pro', limits: [] } } } = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-family-'));
    const resolvedRefs = [];
    const fetchedUrls = [];
    try {
        const ctx = {
            get(name) {
                if (name === 'llm') {
                    return { listProviders: () => [{ id: routeId, name: routeId }], listConfigurableProviders: () => [] };
                }
                if (name === 'credentials') {
                    return {
                        async readRecord() {
                            return undefined;
                        },
                        async resolve(ref) {
                            resolvedRefs.push(String(ref));
                            return { value: 'fixture-key' };
                        },
                    };
                }
                if (name === 'settings') {
                    return {
                        get(ns) {
                            // 该路由没有 pi-ai 配置档：这条链路自身没有凭据可用。
                            if (ns === 'llm-pi-ai') return { providers: {} };
                            if (ns === 'llm-deepseek') return deepseekNamespace;
                            return undefined;
                        },
                    };
                }
                return undefined;
            },
        };
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
            fetchImpl: async (url) => {
                fetchedUrls.push(String(url));
                return { ok: true, status: 200, json: async () => fetchBody };
            },
        });
        const snapshot = await service.refresh(true);
        return { snapshot, resolvedRefs, fetchedUrls, row: snapshot.providers[0] };
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}

test('P3-1: the DeepSeek family is recognised by route id, a look-alike id is not', () => {
    for (const id of ['deepseek', 'deepseek-official', 'deepseek-account']) {
        assert.equal(builtInTable.familyForRoute(id), 'deepseek', `${id} belongs to the DeepSeek family`);
    }
    for (const id of ['zai-coding-cn', 'kimi-coding', 'my-deepseek-fork', 'deepseekx']) {
        assert.notEqual(builtInTable.familyForRoute(id), 'deepseek', `${id} must NOT be treated as the DeepSeek family`);
    }
});

test('P3-1: a foreign route cannot infer the DeepSeek adapter from the DeepSeek baseURL', async () => {
    // `my-deepseek-fork` 匹配不到任何适配器 id。若 `routeBaseUrl` 把
    // DeepSeek 的 URL 递给它，`resolveRouteAdapter` 就会从 origin 推断出
    // DEEPSEEK，这一行就会被打到别人的账户端点上去探测。
    const { row, fetchedUrls, resolvedRefs } = await probeFamily('my-deepseek-fork');
    assert.equal(row.status, 'no-api', 'no adapter can be inferred without a baseURL of its own');
    assert.equal(row.windows.length, 0);
    assert.equal(
        fetchedUrls.some(url => url.includes('api.deepseek.com')),
        false,
        `a foreign route must never be probed against the DeepSeek endpoint (fetched: ${fetchedUrls.join(', ')})`,
    );
    assert.equal(resolvedRefs.includes('DEEPSEEK_API_KEY'), false);
});

test('P3-1: a foreign route that DOES resolve an adapter still never gets DEEPSEEK_API_KEY', async () => {
    // 上面那个用例会短路到 `no-api`，所以它的凭据断言是空的——凭据链路
    // 根本没跑。`kimi-coding` 按 id 解析到了适配器、自身没有配置档，
    // 凭据链路真的会跑——而 DeepSeek 的环境变量回退
    // 不得成为它的候选之一。
    const { row, resolvedRefs } = await probeFamily('kimi-coding', {
        fetchBody: { limits: [{ detail: { name: '5h', used: 1, limit: 10 }, window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' } }] },
    });
    assert.notEqual(row.status, 'no-api', 'the route resolves an adapter, so the credential chain must have run');
    assert.equal(
        resolvedRefs.includes('DEEPSEEK_API_KEY'),
        false,
        `DEEPSEEK_API_KEY must not be consulted for a non-DeepSeek route (resolved: ${resolvedRefs.join(', ')})`,
    );
    // 既没有配置档也没有回退，无物可探。
    assert.equal(row.status, 'no-credential');
});

test('P3-1: the DeepSeek family still receives its own baseURL and key', async () => {
    const { row, resolvedRefs, fetchedUrls } = await probeFamily('deepseek', {
        fetchBody: { balance_infos: [{ currency: 'CNY', total_balance: '66.78' }] },
    });
    assert.equal(resolvedRefs.includes('DEEPSEEK_API_KEY'), true, 'the DeepSeek route resolves its own key');
    assert.equal(fetchedUrls.some(url => url === DEEPSEEK_URL), true, 'the DeepSeek route is probed at its own endpoint');
    assert.equal(row.status, 'ok');
    assert.equal(row.credentialKind, 'env');
    assert.equal(row.windows[0].remaining, 66.78);
});

test('P3-1: a family-only route never probes but still belongs to the family', async () => {
    // `deepseek-account` 是 App 托管账户：不做 API key 探测，也不产出行。
    const { snapshot } = await probeFamily('deepseek-account');
    assert.deepEqual(snapshot.providers, [], 'a family-only route is enumerated away, never probed');
    assert.equal(builtInTable.familyForRoute('deepseek-account'), 'deepseek');
});

// ── release-prep P3 后续项 ─────────────────────────────────────────────────
test('release-prep P3-1: an EMPTY price list never reaches the tool JSON', () => {
    // 投影以前会输出 `pricing: []`，这是 wire 上的噪音：使用方
    // 分不清「没有价格」和「有价格但列表为空」。
    const value = buildToolValue({
        version: 1,
        generatedAtMs: NOW,
        providers: [{ providerId: 'p', displayName: 'P', status: 'ok', fetchedAtMs: NOW, windows: [], pricing: [] }],
    }, { includePricing: true });
    assert.equal(value.providers[0].pricing, undefined);
    assert.equal(JSON.stringify(value).includes('"pricing"'), false);
});

test('release-prep P3-3: a failed codex probe keeps the old numbers AND their fetch time', async () => {
    // codex 行以前会在保留的数字上盖 `fetchedAtMs = now`，而其它所有行
    // 都走 withStaleNumbers、不会这样。只有错误状态会暴露这一点，
    // 所以没有任何功能测试抓到过它。
    const previous = {
        providerId: 'openai-codex',
        displayName: 'Codex (ChatGPT)',
        status: 'error',
        windows: [{ id: 'week', label: 'week', kind: 'rate', usedPercent: 8 }],
        fetchedAtMs: 1_000,
    };
    const fresh = {
        providerId: 'openai-codex',
        displayName: 'Codex (ChatGPT)',
        status: 'error',
        error: 'Codex quota RPC failed: HTTP 502',
        windows: [],
        fetchedAtMs: 9_000,
    };
    const merged = withStaleNumbers(fresh, previous);
    assert.equal(merged.windows.length, 1, 'the previous window survives');
    assert.equal(merged.fetchedAtMs, 1_000, 'and keeps its ORIGINAL fetch time');
});
