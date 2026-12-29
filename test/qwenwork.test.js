/**
 * QwenWork 解析：0..1 比例与金额口径不能混用；输出契约 `PeriodicQuota` /
 * `PoolQuota`，由统一投影边界转成 wire v1。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { projectQuota } from '../dist/core/projection.js';
import { parseQwenworkOverview, qwenworkUsedPercent } from '../dist/core/providers/qwenwork.js';

test('QwenWork: a 0..1 ratio from the light usage path is scaled to a percentage', () => {
    const percent = qwenworkUsedPercent({ total: null, usedPercentage: 0.7712995250000001 });
    assert.ok(Math.abs(percent - 77.12995250000001) < 1e-9);
    assert.equal(qwenworkUsedPercent({ total: null, usedPercentage: 77 }), 77);
});

test('QwenWork: used/total wins over any reported percentage', () => {
    const percent = qwenworkUsedPercent({ total: 24000, used: 18536.0017, usedPercentage: 77 });
    assert.ok(Math.abs(percent - 77.23334041666667) < 1e-6);
});

test('QwenWork: the account context becomes a pool quota with no reset or pace line', () => {
    const parsed = parseQwenworkOverview({
        plan: { pid: 'qwen-office-enterprise', name: '企业基础版' },
        quota: { total: 24000, used: 18511.1886, remaining: 5488.8114, unit: 'credits', exceeded: false, usedPercentage: 77 },
        degraded: false,
    });
    assert.ok(parsed !== undefined);
    assert.equal(parsed.planName, '企业基础版');
    const quota = parsed.quota;
    assert.equal(quota.kind, 'pool');
    assert.equal(quota.remaining, 5488.8114);
    assert.equal(quota.used, 18511.1886);
    assert.equal(quota.limit, 24000);
    assert.equal(quota.unit, 'credits');
    assert.equal(quota.usedPercent, undefined, 'amounts suffice; projection derives the percent');
    assert.equal('resetAtMs' in quota, false);
    assert.equal('periodMs' in quota, false);
    const window = projectQuota(quota);
    assert.ok(window !== undefined);
    assert.equal(window.kind, 'balance');
    assert.equal(window.remaining, 5488.8114);
    assert.equal(window.currency, 'credits');
    assert.ok(Math.abs(window.usedPercent - (18511.1886 / 24000) * 100) < 1e-6);
    assert.equal(window.resetAtMs, undefined);
    assert.equal(window.windowStartMs, undefined);
});

test('QwenWork: a missing quota object reads as undefined instead of a fake zero', () => {
    assert.equal(parseQwenworkOverview(undefined), undefined);
    assert.equal(parseQwenworkOverview({ plan: { name: 'x' } }), undefined);
    assert.equal(parseQwenworkOverview({ quota: {} }), undefined);
});

test('QwenWork: the degraded fallback exposes only a real percent and never remaining 0', () => {
    const parsed = parseQwenworkOverview({
        plan: { name: '体验版' },
        quota: { total: null, remaining: null, usedPercentage: 0.771299525, unit: 'credits' },
        degraded: true,
    });
    assert.ok(parsed !== undefined);
    assert.equal(parsed.degraded, true);
    assert.equal(parsed.quota.kind, 'pool');
    assert.ok(Math.abs(parsed.quota.usedPercent - 77.1299525) < 1e-9);
    assert.equal(parsed.quota.remaining, undefined);
    assert.equal('remaining' in parsed.quota, false, 'no fabricated remaining amount');
    assert.equal(parsed.quota.limit, undefined);
    assert.equal(parsed.quota.unit, 'credits');
    const window = projectQuota(parsed.quota);
    assert.ok(window !== undefined);
    assert.equal(window.kind, 'balance');
    assert.equal(window.remaining, undefined);
    assert.equal('remaining' in window, false);
});
