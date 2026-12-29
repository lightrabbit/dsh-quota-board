/**
 * 公开契约投影与服务接线：
 * - `PeriodicQuota` / `PoolQuota` → wire v1 `rate`/`balance` 的唯一投影边界；
 * - 单位、周期、百分比推导与估算起点规则；缺失事实不补造；
 * - `pricing` / `rateMultipliers` / `badges` / `warnings` 字段的白名单重建、脱敏与挂载；
 * - `AdapterRead` 非法条目/非法包络处理；`stale` 与结构性无凭据语义。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { QuotaAdapterTable } from '../dist/core/adapter-registry.js';
import { projectAdapterRead, projectQuota } from '../dist/core/projection.js';
import {
    MAX_PROVIDER_BADGES,
    MAX_PROVIDER_WARNINGS,
    parseProviderRow,
    parseSnapshot,
} from '../dist/core/types.js';
import { QuotaService } from '../dist/host/quota-service.js';

const NOW = Date.UTC(2026, 11, 24, 12);
const SECRET = 'fixture-secret-9';

function serviceCtx(routes, table) {
    const services = {
        llm: {
            listProviders: () => routes.map(id => ({ id, name: id })),
            listConfigurableProviders: () => [],
        },
        credentials: {
            async readRecord() { return { kind: 'api-key', key: SECRET }; },
            async resolve() { return { value: SECRET }; },
        },
        ...(table === undefined ? {} : { quotaAdapters: table }),
    };
    return { get: name => services[name] };
}

function makeAdapter({ id = 'qa-fixture', routeId = 'qa-route', read }) {
    return {
        apiVersion: 1,
        id,
        displayName: `QA ${id}`,
        match: { routeIds: [routeId] },
        async read(ctx) {
            return read(ctx);
        },
    };
}

function tableWith(adapter) {
    const table = new QuotaAdapterTable();
    table.register(adapter);
    return table;
}

async function withTempDir(run) {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-contract-'));
    try {
        await run(dir);
    }
    finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
}

// ── 单一边界投影 ────────────────────────────────────────────────────────────

test('projection: periodic quota maps unit→currency, periodMs→windowLengthMs, derives usedPercent + start', () => {
    const resetAtMs = NOW + 3 * 3_600_000;
    const window = projectQuota({
        id: '5h',
        label: '5h',
        kind: 'periodic',
        used: 25,
        remaining: 75,
        limit: 100,
        unit: 'USD',
        periodMs: 5 * 3_600_000,
        resetAtMs,
        // 未知/不受信任的字段不得存活
        secretField: 'sk-must-not-survive',
    });
    assert.ok(window !== undefined);
    assert.equal(window.kind, 'rate');
    assert.equal(window.id, '5h');
    assert.equal(window.label, '5h');
    assert.equal(window.currency, 'USD');
    assert.equal(window.windowLengthMs, 5 * 3_600_000);
    assert.equal(window.resetAtMs, resetAtMs);
    assert.equal(window.used, 25);
    assert.equal(window.remaining, 75);
    assert.equal(window.limit, 100);
    assert.equal(window.usedPercent, 25, 'amounts derive the used percentage');
    assert.equal(window.windowStartMs, resetAtMs - 5 * 3_600_000);
    assert.equal(window.startIsEstimate, true);
    assert.equal('secretField' in window, false);
});

test('projection: exact provider windowStartMs is preserved with startIsEstimate:false', () => {
    const window = projectQuota({
        id: '7d',
        label: '7d',
        kind: 'periodic',
        usedPercent: 10,
        periodMs: 7 * 24 * 3_600_000,
        resetAtMs: NOW + 24 * 3_600_000,
        windowStartMs: NOW - 6 * 24 * 3_600_000,
    });
    assert.ok(window !== undefined);
    assert.equal(window.windowStartMs, NOW - 6 * 24 * 3_600_000);
    assert.equal(window.startIsEstimate, false);
});

test('projection: missing facts are never fabricated (no reset, period, start, remaining)', () => {
    const quota = { id: 'w', label: 'w', kind: 'periodic', usedPercent: 30 };
    const window = projectQuota(quota);
    assert.ok(window !== undefined);
    assert.equal(window.usedPercent, 30);
    assert.equal('remaining' in window, false);
    assert.equal('resetAtMs' in window, false);
    assert.equal('windowLengthMs' in window, false);
    assert.equal('windowStartMs' in window, false);
    assert.equal('startIsEstimate' in window, false);
    assert.equal('currency' in window, false);
    // 只有 resetAtMs 而无 periodMs：重置存活，但无法推导起点。
    const resetOnly = projectQuota({ id: 'w', label: 'w', kind: 'periodic', usedPercent: 30, resetAtMs: NOW + 1000 });
    assert.ok(resetOnly !== undefined);
    assert.equal(resetOnly.resetAtMs, NOW + 1000);
    assert.equal('windowStartMs' in resetOnly, false);
    // 只有 periodMs：周期存活，无起点。
    const periodOnly = projectQuota({ id: 'w', label: 'w', kind: 'periodic', usedPercent: 30, periodMs: 1000 });
    assert.ok(periodOnly !== undefined);
    assert.equal(periodOnly.windowLengthMs, 1000);
    assert.equal('windowStartMs' in periodOnly, false);
});

test('projection: percentages prefer amounts, fall back to reported usedPercent; limit 0 cannot derive', () => {
    const fromRemaining = projectQuota({ id: 'w', label: 'w', kind: 'periodic', limit: 200, remaining: 150, usedPercent: 99 });
    assert.ok(fromRemaining !== undefined);
    assert.equal(fromRemaining.usedPercent, 25, 'remaining/limit derivation wins when amounts suffice');
    const reported = projectQuota({ id: 'w', label: 'w', kind: 'periodic', usedPercent: 42.5 });
    assert.ok(reported !== undefined);
    assert.equal(reported.usedPercent, 42.5);
    const zeroLimit = projectQuota({ id: 'w', label: 'w', kind: 'periodic', limit: 0, remaining: 0, usedPercent: 10 });
    assert.ok(zeroLimit !== undefined);
    assert.equal(zeroLimit.limit, 0);
    assert.equal(zeroLimit.usedPercent, 10, 'limit 0 falls back to reported percent, never divides by zero');
});

test('projection: pool becomes balance; periodic fields and unknown fields are stripped', () => {
    const window = projectQuota({
        id: 'balance',
        label: 'balance',
        kind: 'pool',
        used: 7,
        remaining: 3,
        limit: 10,
        unit: 'credits',
        periodMs: 60_000,
        resetAtMs: NOW + 60_000,
        windowStartMs: NOW,
        secretField: 'sk-must-not-survive',
    });
    assert.ok(window !== undefined);
    assert.equal(window.kind, 'balance');
    assert.equal(window.remaining, 3);
    assert.equal(window.limit, 10);
    assert.equal(window.currency, 'credits');
    assert.equal(window.usedPercent, 70);
    assert.equal('resetAtMs' in window, false);
    assert.equal('windowLengthMs' in window, false);
    assert.equal('windowStartMs' in window, false);
    assert.equal('secretField' in window, false);
});

test('projection: invalid quota entries are rejected instead of fabricated', () => {
    for (const invalid of [
        null,
        'x',
        { id: '', label: 'x', kind: 'pool', usedPercent: 10 },
        { id: 'x', label: '', kind: 'pool', usedPercent: 10 },
        { id: 'x', label: 'x', kind: 'unknown', usedPercent: 10 },
        { id: 'x', label: 'x', kind: 'pool' }, // 无用量字段
        { id: 'x', label: 'x', kind: 'pool', limit: 10 }, // 仅有 limit 不算用量
        { id: 'x', label: 'x', kind: 'pool', used: -1 },
        { id: 'x', label: 'x', kind: 'pool', remaining: Number.NaN },
        { id: 'x', label: 'x', kind: 'pool', usedPercent: 101 },
        { id: 'x', label: 'x', kind: 'pool', usedPercent: -1 },
        { id: 'x', label: 'x', kind: 'periodic', usedPercent: 10, periodMs: 0 },
        { id: 'x', label: 'x', kind: 'periodic', usedPercent: 10, periodMs: -5 },
        { id: 'x', label: 'x', kind: 'periodic', usedPercent: 10, resetAtMs: 0 },
        { id: 'x', label: 'x', kind: 'periodic', usedPercent: 10, blocked: 'yes' },
        { id: 'x', label: 'x', kind: 'pool', unit: '' },
    ]) {
        assert.equal(projectQuota(invalid), undefined, `must reject ${JSON.stringify(invalid)}`);
    }
});

test('projection: invalid entries are dropped individually; valid siblings survive; duplicate ids drop later entries', () => {
    const projected = projectAdapterRead({
        quotas: [
            { id: 'a', label: 'A', kind: 'periodic', usedPercent: 10 },
            { id: 'a', label: 'A2', kind: 'pool', remaining: 5 },
            { id: 'bad', label: 'Bad', kind: 'pool' },
            { id: 'b', label: 'B', kind: 'pool', remaining: 0 },
            { id: 'c', label: 'C', kind: 'periodic', usedPercent: 20 },
        ],
    });
    assert.deepEqual(projected.windows.map(window => [window.id, window.kind]), [['a', 'rate'], ['b', 'balance'], ['c', 'rate']]);
});

test('projection: malformed read envelope throws; empty quotas stays empty (data missing)', () => {
    assert.throws(() => projectAdapterRead(null), /结果格式无效/);
    assert.throws(() => projectAdapterRead({}), /缺少 quotas 数组/);
    assert.throws(() => projectAdapterRead({ quotas: 'no' }), /缺少 quotas 数组/);
    assert.deepEqual(projectAdapterRead({ quotas: [] }), { windows: [] });
});

// ── `pricing` / `rateMultipliers` / `badges` / `warnings` 字段白名单与脱敏 ─────────

test('projection: pricing/multipliers are whitelisted, validated and secret-redacted', () => {
    const projected = projectAdapterRead({
        quotas: [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 1, unit: 'USD' }],
        pricing: [
            { model: 'm1', inputPer1M: 1, outputPer1M: 2, cacheReadPer1M: 0.5, unit: 'USD', source: `src ${SECRET}`, secretField: 'x' },
            { model: 'missing-unit', inputPer1M: 1, outputPer1M: 2 },
            { model: 'negative', inputPer1M: -1, outputPer1M: 2, unit: 'USD' },
            { model: '', inputPer1M: 1, outputPer1M: 2, unit: 'USD' },
            { model: 'no-input', outputPer1M: 2, unit: 'USD' },
            { model: 'zero', inputPer1M: 0, outputPer1M: 0, unit: 'CNY' },
        ],
        rateMultipliers: [
            { model: 'm1', rate: 0, extra: 'x' },
            { model: 'm2', rate: 1.5 },
            { model: 'bad', rate: -1 },
            { model: '', rate: 1 },
        ],
    }, SECRET);
    assert.equal(projected.pricing.length, 2);
    assert.equal(projected.pricing[0].model, 'm1');
    assert.equal(projected.pricing[0].unit, 'USD');
    assert.equal(projected.pricing[0].cacheReadPer1M, 0.5);
    assert.equal(projected.pricing[0].source.includes(SECRET), false);
    assert.equal('secretField' in projected.pricing[0], false);
    assert.equal(projected.pricing[1].inputPer1M, 0);
    assert.equal(projected.pricing[1].unit, 'CNY');
    assert.deepEqual(projected.rateMultipliers, [{ model: 'm1', rate: 0 }, { model: 'm2', rate: 1.5 }]);
});

test('projection: badges and warnings are bounded, deduped by id, and secret-redacted', () => {
    const longTooltip = `tooltip ${SECRET} ` + 'x'.repeat(1200);
    const badges = [
        { id: 'b1', text: `峰 ${SECRET}`, tooltip: longTooltip, extra: 'dropped' },
        { id: 'b1', text: 'duplicate', tooltip: 'dup' },
        { id: '', text: 'no-id' },
        { id: 'b2', text: '' },
    ];
    for (let index = 0; index < 10; index += 1) badges.push({ id: `extra-${String(index)}`, text: '谷' });
    const warnings = [`warn ${SECRET}`, '', 42, ...Array.from({ length: 10 }, (_v, index) => `w${String(index)}`)];
    const projected = projectAdapterRead({ quotas: [], badges, warnings }, SECRET);
    assert.ok(projected.badges !== undefined);
    assert.equal(projected.badges.length, MAX_PROVIDER_BADGES);
    assert.equal(projected.badges[0].id, 'b1');
    assert.equal(projected.badges[0].text.includes(SECRET), false);
    assert.ok(projected.badges[0].text.includes('[redacted]'));
    assert.equal(projected.badges[0].tooltip.includes(SECRET), false);
    assert.ok(projected.badges[0].tooltip.length <= 800);
    assert.equal('extra' in projected.badges[0], false);
    assert.equal(projected.badges.some(badge => badge.id === 'b1' && badge.text === 'duplicate'), false);
    assert.ok(projected.warnings !== undefined);
    assert.equal(projected.warnings.length, MAX_PROVIDER_WARNINGS);
    assert.equal(projected.warnings[0].includes(SECRET), false);
    assert.ok(projected.warnings[0].includes('[redacted]'));
});

test('projection: badge tables whitelist fields, cap rows/columns/cells, redact secrets and drop malformed rows', () => {
    const longCell = `cell ${SECRET} ${'v'.repeat(120)}`;
    const projected = projectAdapterRead({
        quotas: [],
        badges: [{
            id: 'pricing-period',
            text: '谷',
            tooltip: '当前：谷',
            table: {
                caption: `价格 ${SECRET} ${'c'.repeat(120)}`,
                columns: ['模型', `列 ${SECRET}`, 'c3', 'c4', 'c5', 'c6', 'c7-dropped'],
                rows: [
                    ['Flash', longCell, '1', '2', '3', '4', '5'],
                    ['wrong-length'],
                    ['Pro', 3, '1', '2', '3', '4', '5'],
                    ['Pro', 'b', '1', '2', '3', '4', '5'],
                    ...Array.from({ length: 10 }, (_value, index) => [`r${String(index)}`, 'b', '1', '2', '3', '4', '5']),
                ],
                secretField: 'drop',
            },
            secretField: 'drop',
        }],
    }, SECRET);
    const table = projected.badges[0].table;
    assert.ok(table !== undefined);
    assert.equal(table.columns.length, 6);
    assert.equal(table.columns[1].includes(SECRET), false);
    assert.ok(table.columns[1].includes('[redacted]'));
    assert.equal(table.columns[1].length <= 24, true);
    assert.equal(table.rows.length, 8);
    assert.equal(table.rows[0].length, 6);
    assert.equal(table.rows[0][1].includes(SECRET), false);
    assert.ok(table.rows[0][1].includes('[redacted]'));
    assert.equal(table.rows[0][1].length <= 32, true);
    assert.equal(table.rows.some(row => row.includes('wrong-length')), false);
    assert.equal(table.rows.some(row => row[1] === 3), false);
    assert.equal(table.rows[1][0], 'Pro');
    assert.equal(table.caption?.includes(SECRET), false);
    assert.ok(table.caption?.includes('[redacted]'));
    assert.equal(table.caption?.length <= 80, true);
    assert.equal('secretField' in table, false);
    assert.equal('secretField' in projected.badges[0], false);
});

test('projection: malformed badge tables are dropped while the badge itself survives', () => {
    const projected = projectAdapterRead({
        quotas: [],
        badges: [
            { id: 'no-columns', text: 'A', table: { columns: [], rows: [['x']] } },
            { id: 'bad-row', text: 'B', table: { columns: ['a'], rows: [['x', 'y']] } },
            { id: 'non-string-cell', text: 'C', table: { columns: ['a'], rows: [[3]] } },
            { id: 'ok', text: 'D', table: { columns: ['a'], rows: [['x']], style: 'drop' } },
            { id: 'not-object', text: 'E', table: 'x' },
        ],
    });
    assert.deepEqual(projected.badges?.map(badge => badge.id), ['no-columns', 'bad-row', 'non-string-cell', 'ok', 'not-object']);
    assert.equal(projected.badges?.[0].table, undefined);
    assert.equal(projected.badges?.[1].table, undefined);
    assert.equal(projected.badges?.[2].table, undefined);
    assert.equal(projected.badges?.[4].table, undefined);
    assert.deepEqual(projected.badges?.[3].table, { columns: ['a'], rows: [['x']] });
    assert.equal('style' in (projected.badges?.[3].table ?? {}), false);
});

test('wire parser: parseProviderRow rebuilds badges/warnings with limits + pattern redaction and drops unknown fields', () => {
    const row = parseProviderRow({
        providerId: 'p',
        displayName: 'P',
        status: 'ok',
        fetchedAtMs: 1,
        windows: [],
        badges: [
            { id: 'b', text: '峰', tooltip: 'failed with Bearer abcdefghijklmnop', secretField: 'sk-must-not-survive' },
            { id: '', text: 'invalid' },
            { id: 'dup', text: 'first' },
            { id: 'dup', text: 'second' },
            { id: 'long', text: 'x'.repeat(80), tooltip: 'y'.repeat(2000) },
        ],
        warnings: ['failed with Bearer abcdefghijklmnop', '', 3, 'w'.repeat(500)],
        apiKey: 'sk-must-not-survive',
    });
    assert.ok(row !== undefined);
    assert.deepEqual(row.badges.map(badge => badge.id), ['b', 'dup', 'long']);
    assert.equal(row.badges[0].tooltip.includes('abcdefghijklmnop'), false);
    assert.ok(row.badges[0].tooltip.includes('[redacted]'));
    assert.equal('secretField' in row.badges[0], false);
    assert.equal(row.badges[2].text.length, 32);
    assert.equal(row.badges[2].tooltip.length, 800);
    assert.equal(row.warnings.length, 2);
    assert.equal(row.warnings[0].includes('abcdefghijklmnop'), false);
    assert.equal(row.warnings[1].length, 200);
    assert.equal(JSON.stringify(row).includes('must-not-survive'), false);
});

test('wire parser: badge tables are rebuilt through the whitelist and pattern-redacted', () => {
    const row = parseProviderRow({
        providerId: 'p',
        displayName: 'P',
        status: 'ok',
        fetchedAtMs: 1,
        windows: [],
        badges: [
            {
                id: 'table-ok',
                text: '谷',
                table: {
                    caption: 'cap Bearer abcdefghijklmnop',
                    columns: ['<b>列</b>', '时段'],
                    rows: [['<script>x</script>', 'y'.repeat(100)]],
                    secretField: 'drop',
                },
            },
            { id: 'table-invalid', text: 'A', table: { columns: ['ok', ''], rows: [['x', 'y']] } },
        ],
    });
    assert.ok(row !== undefined);
    assert.equal(row.badges?.[0].table?.rows.length, 1);
    assert.equal(row.badges?.[0].table?.caption?.includes('abcdefghijklmnop'), false);
    assert.ok(row.badges?.[0].table?.caption?.includes('[redacted]'));
    assert.deepEqual(row.badges?.[0].table?.columns, ['<b>列</b>', '时段']);
    assert.equal(row.badges?.[0].table?.rows[0][1].length <= 32, true);
    assert.equal('secretField' in (row.badges?.[0].table ?? {}), false);
    assert.equal(row.badges?.[1].id, 'table-invalid');
    assert.equal(row.badges?.[1].table, undefined);
});

test('wire parser: v1 snapshot round-trips badges/warnings including badge tables', () => {
    const original = {
        version: 1,
        generatedAtMs: NOW,
        providers: [{
            providerId: 'p',
            displayName: 'P',
            status: 'ok',
            fetchedAtMs: NOW,
            windows: [],
            badges: [{
                id: 'peak-valley',
                text: '峰',
                tooltip: '官方窗口 14:00–18:00',
                table: { caption: '官方价格（CNY / 每百万 token）', columns: ['模型', '峰'], rows: [['Flash', '2']] },
            }],
            warnings: ['routing: HTTP 503'],
        }],
    };
    assert.deepEqual(parseSnapshot(original), original);
});

// ── 服务级端到端挂载 / stale / 无凭据 / QwenWork degraded ────────────────────

test('service: pricing/rateMultipliers/badges/warnings from read mount on the row and persist sanitized', async () => {
    await withTempDir(async (dir) => {
        const adapter = makeAdapter({
            routeId: 'qa-row',
            read: async () => ({
                planName: 'QA Plan',
                quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 20 }],
                pricing: [{ model: 'm1', inputPer1M: 1, outputPer1M: 2, unit: 'USD', secretField: 'drop' }],
                rateMultipliers: [{ model: 'm1', rate: 1.5 }],
                badges: [{
                    id: 'peak-valley',
                    text: '峰',
                    tooltip: `judge ${SECRET}`,
                    table: { caption: `price ${SECRET}`, columns: ['模型', '价格'], rows: [[SECRET, '2']] },
                }],
                warnings: [`aux failed ${SECRET}`],
            }),
        });
        const table = tableWith(adapter);
        const service = new QuotaService(serviceCtx(['qa-row'], table), {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
        });
        const snapshot = await service.refresh(true);
        const row = snapshot.providers.find(provider => provider.providerId === 'qa-row');
        assert.ok(row !== undefined);
        assert.equal(row.status, 'ok');
        assert.equal(row.planName, 'QA Plan');
        assert.deepEqual(row.pricing, [{ model: 'm1', inputPer1M: 1, outputPer1M: 2, unit: 'USD' }]);
        assert.deepEqual(row.rateMultipliers, [{ model: 'm1', rate: 1.5 }]);
        assert.equal(row.badges[0].text, '峰');
        assert.equal(row.badges[0].tooltip.includes(SECRET), false);
        assert.ok(row.badges[0].tooltip.includes('[redacted]'));
        assert.equal(row.badges[0].table?.caption?.includes(SECRET), false);
        assert.equal(row.badges[0].table?.rows?.[0]?.[0]?.includes(SECRET), false);
        assert.ok(row.badges[0].table?.caption?.includes('[redacted]'));
        assert.equal(row.badges[0].table?.rows?.length, 1);
        assert.equal(row.warnings.length, 1);
        assert.equal(row.warnings[0].includes(SECRET), false);
        assert.equal(JSON.stringify(snapshot).includes(SECRET), false);

        const persisted = JSON.parse(await readFile(service.snapshotPath, 'utf8'));
        assert.deepEqual(persisted.providers[0].pricing, row.pricing);
        assert.deepEqual(persisted.providers[0].rateMultipliers, row.rateMultipliers);
        assert.deepEqual(persisted.providers[0].badges, row.badges);
        assert.deepEqual(persisted.providers[0].warnings, row.warnings);
    });
});

test('service: absent or empty optional collections add no keys to the minimal row', async () => {
    await withTempDir(async (dir) => {
        const omit = makeAdapter({
            id: 'omit',
            routeId: 'qa-omit',
            read: async () => ({ quotas: [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 1, unit: 'USD' }] }),
        });
        const empty = makeAdapter({
            id: 'empty',
            routeId: 'qa-empty',
            read: async () => ({
                quotas: [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 2, unit: 'USD' }],
                pricing: [],
                rateMultipliers: [],
                badges: [],
                warnings: [],
            }),
        });
        const table = tableWith(omit);
        table.register(empty);
        const service = new QuotaService(serviceCtx(['qa-omit', 'qa-empty'], table), {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
        });
        const snapshot = await service.refresh(true);
        for (const id of ['qa-omit', 'qa-empty']) {
            const row = snapshot.providers.find(provider => provider.providerId === id);
            assert.ok(row !== undefined);
            assert.equal(row.status, 'ok');
            for (const field of ['pricing', 'rateMultipliers', 'badges', 'warnings']) {
                assert.equal(field in row, false, `${id}: ${field} must be absent when empty/undefined`);
            }
        }
    });
});

test('service: failed refresh keeps stale windows + pricing/multipliers/badges/warnings with original fetchedAtMs', async () => {
    await withTempDir(async (dir) => {
        let fail = false;
        let clock = NOW;
        const adapter = makeAdapter({
            routeId: 'qa-stale',
            read: async () => {
                if (fail) throw new Error(`boom ${SECRET}`);
                return {
                    planName: 'Stale Plan',
                    quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 15 }],
                    pricing: [{ model: 'm1', inputPer1M: 1, outputPer1M: 2, unit: 'USD' }],
                    rateMultipliers: [{ model: 'm1', rate: 2 }],
                    badges: [{ id: 'b', text: '峰' }],
                    warnings: ['aux failed'],
                };
            },
        });
        const service = new QuotaService(serviceCtx(['qa-stale'], tableWith(adapter)), {
            snapshotDir: dir,
            manual: true,
            now: () => clock,
        });
        const first = await service.refresh(true);
        const firstRow = first.providers[0];
        assert.equal(firstRow.status, 'ok');

        fail = true;
        clock = NOW + 60_000;
        const second = await service.refresh(true);
        const row = second.providers[0];
        assert.equal(row.status, 'error');
        assert.equal(row.error.includes(SECRET), false);
        assert.deepEqual(row.windows, firstRow.windows);
        assert.deepEqual(row.pricing, firstRow.pricing);
        assert.deepEqual(row.rateMultipliers, firstRow.rateMultipliers);
        assert.deepEqual(row.badges, firstRow.badges);
        assert.deepEqual(row.warnings, firstRow.warnings);
        assert.equal(row.fetchedAtMs, firstRow.fetchedAtMs, 'stale numbers keep their ORIGINAL fetch time');
    });
});

test('service: structural CREDENTIALS_MISSING clears prior numbers as no-credential', async () => {
    await withTempDir(async (dir) => {
        let signedIn = true;
        const adapter = makeAdapter({
            routeId: 'qa-connector',
            read: async () => {
                if (!signedIn) {
                    const error = new Error('not signed in');
                    error.code = 'CREDENTIALS_MISSING';
                    throw error;
                }
                return { quotas: [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 9, unit: 'credits' }] };
            },
        });
        const service = new QuotaService(serviceCtx(['qa-connector'], tableWith(adapter)), {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
        });
        const first = await service.refresh(true);
        assert.equal(first.providers[0].status, 'ok');
        signedIn = false;
        const second = await service.refresh(true);
        assert.equal(second.providers[0].status, 'no-credential');
        assert.equal(second.providers[0].credentialKind, 'none');
        assert.equal(second.providers[0].windows.length, 0);
    });
});

test('QwenWork degraded through the service: a real percent, never an invented remaining 0', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'quota-board-degraded-'));
    try {
        const ctx = {
            get: name => (name === 'llm'
                ? { listProviders: () => [{ id: 'qwenwork', name: 'QwenWork' }], listConfigurableProviders: () => [] }
                : undefined),
        };
        const service = new QuotaService(ctx, {
            snapshotDir: dir,
            manual: true,
            now: () => NOW,
            qwenworkSeam: {
                async getAccountContext() {
                    return {
                        plan: { name: '体验版' },
                        quota: { total: null, remaining: null, usedPercentage: 0.771299525, unit: 'credits' },
                        degraded: true,
                    };
                },
            },
        });
        const snapshot = await service.refresh(true);
        const row = snapshot.providers[0];
        assert.equal(row.status, 'ok');
        assert.equal(row.credentialKind, 'oauth');
        assert.equal(row.windows.length, 1);
        const window = row.windows[0];
        assert.equal(window.kind, 'balance');
        assert.ok(Math.abs(window.usedPercent - 77.1299525) < 1e-6);
        assert.equal(window.remaining, undefined, 'degraded QwenWork must not fabricate remaining=0');
        assert.equal('remaining' in window, false);
        assert.equal(window.limit, undefined);
        assert.equal(window.currency, 'credits');
        service.dispose();
    }
    finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    }
});
