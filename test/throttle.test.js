/**
 * 固定的后台轮询节奏（取代了按百分比自适应的 5/15/30/60s 轮询）：
 * 后台全量轮询始终间隔 `pollIntervalSec`（默认 900s = 15 分钟），
 * 既不看已用百分比也不管供应商是否失败。高频的新鲜度
 * 只来自模型活动钩子（由 `activity-refresh.test.js` 覆盖测试）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Context } from '@deepseek-ai/cordis';
import {
    DEFAULT_POLL_INTERVAL_SEC,
    MAX_POLL_INTERVAL_SEC,
    MIN_POLL_INTERVAL_SEC,
    pollIntervalDelayMs,
} from '../dist/core/throttle.js';
import { QuotaService } from '../dist/host/quota-service.js';

test('cadence: pollIntervalDelayMs is a fixed interval, never percent-adaptive', () => {
    assert.equal(DEFAULT_POLL_INTERVAL_SEC, 900);
    assert.equal(pollIntervalDelayMs(900), 900_000);
    assert.equal(pollIntervalDelayMs(300), 300_000);
    assert.equal(pollIntervalDelayMs(30), 30_000);
    assert.equal(pollIntervalDelayMs(3600), 3_600_000);
    assert.equal(pollIntervalDelayMs(1), MIN_POLL_INTERVAL_SEC * 1000);
    assert.equal(pollIntervalDelayMs(99999), MAX_POLL_INTERVAL_SEC * 1000);
    assert.equal(pollIntervalDelayMs(Number.NaN), 900_000);
    assert.equal(pollIntervalDelayMs(Number.POSITIVE_INFINITY), 900_000);
});

test('service cadence: 99% used or failing rows never accelerate the background timer below pollIntervalSec', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const dir = await mkdtemp(join(tmpdir(), 'quota-fixed-cadence-'));
    const root = new Context();
    const reads = { hot: 0, broken: 0 };
    let clock = 1_000_000;
    try {
        const plugin = {
            name: 'fixed-cadence-ctx',
            apply(inner) {
                inner.provide('llm', {
                    listProviders: () => [{ id: 'hot', name: 'Hot' }, { id: 'broken', name: 'Broken' }],
                    listConfigurableProviders: () => [],
                });
                inner.provide('credentials', {
                    async readRecord() { return { kind: 'api-key', key: 'fixture-key' }; },
                    async resolve() { return undefined; },
                });
            },
        };
        await root.plugin(plugin);
        const service = new QuotaService(root, {
            snapshotDir: dir,
            pollIntervalSec: 300,
            now: () => clock,
        });
        // 通过上下文服务键注入一个包含两个假适配器的注册表。
        root.provide('quotaAdapters', {
            familyForRoute: () => undefined,
            isFamilyOnlyRoute: () => false,
            resolveAdapter: routeId => ({
                apiVersion: 1,
                id: `fake-${routeId}`,
                displayName: routeId,
                match: { routeIds: [routeId] },
                async read() {
                    reads[routeId] += 1;
                    if (routeId === 'broken') throw new Error('permanent failure');
                    return { quotas: [{ id: '5h', label: '5h', kind: 'periodic', usedPercent: 99.5 }] };
                },
            }),
        });
        // 兜底注册表解析走 `ctx.get('quotaAdapters')`——上面的 `root.provide` 正好提供了它。

        // 先完整跑完一轮刷新（包括落盘持久化），后台定时器会在
        // `poll()` 结束时挂载；整个过程无真实时钟与 fsync 竞争。
        await service.refresh(true);
        assert.equal(reads.hot, 1, 'first probe ran');
        assert.equal(reads.broken, 1);

        // 记录的冷却截止时间与实际定时器间隔都必须是固定的 300s。
        assert.equal(service.nextAllowedAtMs - clock, 300_000, 'nextAllowedAtMs uses fixed pollIntervalSec, not 5s');

        const advanceBy = async (ms) => {
            clock += ms;
            t.mock.timers.tick(ms);
            // 在两个时间切片之间冲刷微任务并等待真实 I/O，让到期轮询真正执行
            // （否则同步连续推进多个定时器会被 `inFlight` 合并掉）。
            for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve));
        };

        // 即便窗口已用达 99.5% 且兄弟供应商持续失败，前 30s 内也不会触发任何轮询。
        for (let i = 0; i < 6; i += 1) await advanceBy(5_000);
        assert.equal(reads.hot, 1, 'no probe in first 30s even at 99.5% used');

        await advanceBy(269_999);
        assert.equal(reads.hot, 1, 'nothing probes again before the full 300s interval');

        await advanceBy(1);
        await service.refresh(true); // 并入在途的定时器轮询并等待其落盘完成
        assert.equal(reads.hot, 2, 'background probe fires once the fixed 300s elapses');
        assert.equal(reads.broken, 2, 'failing sibling is retried on the same fixed cadence');

        service.dispose();
    }
    finally {
        await root.fiber.dispose();
        await rm(dir, { recursive: true, force: true });
    }
});
