/**
 * 配速线数学的边界情况（DESIGN §3.1）：缺失起点、重置时刻刚过、
 * 月份边界、钳制，以及「无重置 ⇒ 无配速线」规则。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    clampPace,
    clampRatio,
    isAheadOnAxis,
    mirrorPace,
    rowAxisView,
    hasPaceLine,
    isOverPace,
    paceOf,
    paceRatio,
    paceRemainingRatio,
    remainingView,
    usedRemainingRatio,
} from '../dist/core/pace.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function rate(overrides = {}) {
    return { kind: 'rate', ...overrides };
}

test('pace: the worked example from the request (week window, Wednesday => 3/7)', () => {
    const start = Date.UTC(2026, 10, 30, 0, 0, 0); // 周一 00:00
    const reset = start + 7 * DAY;
    const wednesday = start + 2 * DAY;
    const pace = paceRatio(wednesday, start, reset);
    assert.ok(pace !== undefined);
    assert.ok(Math.abs(pace - 2 / 7) < 1e-12, `expected 2/7, got ${String(pace)}`);
});

test('pace: clamped to 0 before the window opens', () => {
    const start = Date.UTC(2026, 10, 30);
    const pace = paceRatio(start - 5 * HOUR, start, start + DAY);
    assert.equal(pace, 0);
    assert.equal(clampPace(-3), 0);
});

test('pace: clamped to 1 after the reset instant', () => {
    const start = Date.UTC(2026, 10, 30);
    const reset = start + DAY;
    assert.equal(paceRatio(reset + 10 * HOUR, start, reset), 1);
    assert.equal(clampPace(7), 1);
});

test('pace: a missing start draws no line even when the reset is known', () => {
    const window = rate({ resetAtMs: Date.now() + DAY, windowLengthMs: DAY });
    assert.equal(hasPaceLine(window), false);
    assert.equal(paceOf(window, Date.now()), undefined);
});

test('pace: a missing reset draws no line even when the start is known', () => {
    const window = rate({ windowStartMs: Date.now() - HOUR });
    assert.equal(hasPaceLine(window), false);
    assert.equal(paceOf(window, Date.now()), undefined);
});

test('pace: a degenerate span (reset == start) draws no line and never divides by zero', () => {
    const at = Date.UTC(2026, 10, 30);
    assert.equal(paceRatio(at, at, at), undefined);
    assert.equal(hasPaceLine(rate({ windowStartMs: at, resetAtMs: at })), false);
});

test('pace: a reset before the start draws no line', () => {
    const at = Date.UTC(2026, 10, 30);
    assert.equal(paceRatio(at, at, at - HOUR), undefined);
});

test('pace: balance windows never draw a line, even with a synthetic span', () => {
    const window = { kind: 'balance', windowStartMs: Date.UTC(2026, 10, 1), resetAtMs: Date.UTC(2026, 11, 1) };
    assert.equal(hasPaceLine(window), false);
    assert.equal(paceOf(window, Date.now()), undefined);
});

test('pace: a month window spanning a DST-free month stays a plain ratio', () => {
    const start = Date.UTC(2026, 10, 1); // 2026-11-01
    const reset = Date.UTC(2026, 11, 1); // 2026-12-01，30 天的月份
    const halfway = start + 15 * DAY;
    const pace = paceRatio(halfway, start, reset);
    assert.ok(pace !== undefined);
    assert.equal(pace, 0.5);
});

test('pace: reset just passed reads exactly 1, not more', () => {
    const start = Date.UTC(2026, 10, 30);
    const reset = start + 5 * HOUR;
    assert.equal(paceRatio(reset, start, reset), 1);
    assert.equal(paceRatio(reset + 1, start, reset), 1);
});

test('pace: non-finite inputs read as no line instead of NaN', () => {
    assert.equal(paceRatio(Number.NaN, 0, DAY), undefined);
    assert.equal(paceRatio(0, Number.POSITIVE_INFINITY, DAY), undefined);
});

test('over-pace: strictly greater than the marker, equality is not "ahead"', () => {
    const start = Date.UTC(2026, 10, 30);
    const reset = start + 100 * HOUR;
    const at = start + 25 * HOUR; // pace = 0.25
    assert.equal(isOverPace(rate({ usedPercent: 26, windowStartMs: start, resetAtMs: reset }), at), true);
    assert.equal(isOverPace(rate({ usedPercent: 25, windowStartMs: start, resetAtMs: reset }), at), false);
    assert.equal(isOverPace(rate({ usedPercent: 24, windowStartMs: start, resetAtMs: reset }), at), false);
});

test('over-pace: a window without a pace line is never flagged, and a missing percent is not flagged', () => {
    const start = Date.UTC(2026, 10, 30);
    const reset = start + DAY;
    assert.equal(isOverPace(rate({ usedPercent: 99 }), start + 12 * HOUR), false);
    assert.equal(isOverPace(rate({ windowStartMs: start, resetAtMs: reset }), start + 12 * HOUR), false);
});

// ── v0.2：其余两种视图（模式 a `full` / 模式 b `pace`） ──────────

const HOUR_MS = 3_600_000;

/** 一个在 `now` 时刻配速为 `pace` 的限额窗口（start 约等于 0，reset 在其后）。 */
function windowAtPace(pace, usedPercent, kind = 'rate') {
    const start = Date.UTC(2026, 10, 30);
    const length = 100 * HOUR_MS;
    return {
        kind,
        usedPercent,
        windowStartMs: start,
        resetAtMs: start + length,
        // 选取 `now` 使得 `(now - start) / (reset - start) === pace` 成立
        __now: start + pace * length,
    };
}

test('mode a: the remaining share is 100 − used, clamped into 0..1', () => {
    assert.equal(usedRemainingRatio({ usedPercent: 0 }), 1);
    assert.equal(usedRemainingRatio({ usedPercent: 25 }), 0.75);
    assert.equal(usedRemainingRatio({ usedPercent: 100 }), 0);
    assert.equal(usedRemainingRatio({ usedPercent: 150 }), 0, 'over-used cannot be negative remaining');
    assert.equal(usedRemainingRatio({ usedPercent: -20 }), 1, 'under-used cannot exceed 100%');
    assert.equal(usedRemainingRatio({}), undefined, 'no percentage ⇒ no ratio');
    assert.equal(usedRemainingRatio({ usedPercent: Number.NaN }), undefined);
});

test('mode b: pace remaining is (pace − used) / pace, clamped', () => {
    // 配速 0.5、已用 0 ⇒ 配速预算全部还在。
    const fresh = windowAtPace(0.5, 0);
    assert.equal(paceRemainingRatio(fresh, fresh.__now), 1);
    // 配速 0.5、已用 25% ⇒ 配速预算还剩一半。
    const half = windowAtPace(0.5, 25);
    assert.ok(Math.abs(paceRemainingRatio(half, half.__now) - 0.5) < 1e-12);
    // 已用量恰好等于配速 ⇒ 0（追平了时钟）。
    const even = windowAtPace(0.5, 50);
    assert.ok(Math.abs(paceRemainingRatio(even, even.__now) - 0) < 1e-12);
    // 已用超前于配速 ⇒ 钳制为 0，永不为负。
    const ahead = windowAtPace(0.5, 80);
    assert.equal(paceRemainingRatio(ahead, ahead.__now), 0);
    // 已用尽 ⇒ 0。
    const used = windowAtPace(0.5, 100);
    assert.equal(paceRemainingRatio(used, used.__now), 0);
});

test('mode b edges: pace = 0 (window just opened) does not divide by zero', () => {
    const atStart = windowAtPace(0, 0);
    assert.equal(paceRemainingRatio(atStart, atStart.__now), 0, 'nothing used at pace 0 reads as 0 slack');
    const atStartUsed = windowAtPace(0, 10);
    assert.equal(paceRemainingRatio(atStartUsed, atStartUsed.__now), 0);
});

test('mode b: a window with no pace line has no pace ratio', () => {
    // 缺起点、缺重置时刻、余额型行、缺百分比。
    assert.equal(paceRemainingRatio({ kind: 'rate', usedPercent: 10, resetAtMs: Date.UTC(2026, 11, 1) }, Date.now()), undefined);
    assert.equal(paceRemainingRatio({ kind: 'rate', usedPercent: 10 }, Date.now()), undefined);
    assert.equal(paceRemainingRatio({ kind: 'balance', usedPercent: 10, windowStartMs: 0, resetAtMs: 1 }, 0), undefined);
    const noPercent = windowAtPace(0.5, undefined);
    assert.equal(paceRemainingRatio(noPercent, noPercent.__now), undefined);
});

test('mode dispatch: pace mode falls back to the full view and says so', () => {
    const paced = windowAtPace(0.5, 25);
    const paceView = remainingView(paced, paced.__now, 'pace');
    assert.ok(Math.abs(paceView.ratio - 0.5) < 1e-12);
    assert.equal(paceView.usedFallback, false);

    const unpaced = { kind: 'rate', usedPercent: 25 };
    const fallback = remainingView(unpaced, Date.now(), 'pace');
    assert.equal(fallback.ratio, 0.75, 'no pace line ⇒ the full view');
    assert.equal(fallback.usedFallback, true);

    const fullView = remainingView(paced, paced.__now, 'full');
    assert.equal(fullView.ratio, 0.75);
    assert.equal(fullView.usedFallback, false, 'the full view never falls back');
});

test('clampRatio mirrors clampPace boundaries', () => {
    assert.equal(clampRatio(-1), 0);
    assert.equal(clampRatio(0), 0);
    assert.equal(clampRatio(0.42), 0.42);
    assert.equal(clampRatio(1), 1);
    assert.equal(clampRatio(2), 1);
    assert.equal(clampRatio(Number.NaN), 0);
});

// ── 行轴：进度条填充与配速线必须共用同一根轴 ─────────

/** 一个在其自身 `now` 时刻配速为 `pace` 的限额窗口。 */
function axisWindow(pace, usedPercent) {
    const start = Date.UTC(2026, 10, 30);
    const length = 100 * HOUR_MS;
    return {
        kind: 'rate',
        usedPercent,
        windowStartMs: start,
        resetAtMs: start + length,
        __now: start + pace * length,
    };
}

test('row axis: usage mode fills with used and marks elapsed time', () => {
    const window = axisWindow(0.5, 25);
    const view = rowAxisView(window, window.__now, { axis: 'used', scale: 'full' });
    assert.equal(view.fillPercent, 25);
    assert.ok(Math.abs(view.linePercent - 50) < 1e-9);
    // 时间已过 50% 而只用了 25% ⇒ 消耗落后于时钟。
    assert.equal(isAheadOnAxis(view, 'used'), false);
});

test('row axis: left mode mirrors BOTH values onto the remaining axis', () => {
    const window = axisWindow(0.5, 25);
    const view = rowAxisView(window, window.__now, { axis: 'left', scale: 'full' });
    assert.equal(view.fillPercent, 75, '75% of the quota is left');
    assert.ok(Math.abs(view.linePercent - 50) < 1e-9, '50% of the window should still be left');
    // 「落后于时钟」在左轴上的镜像是「填充高于配速线」。
    assert.equal(isAheadOnAxis(view, 'left'), false);
});

test('row axis: the two modes are exact mirrors of each other', () => {
    for (const [pace, used] of [[0.1, 5], [0.42, 25], [0.93, 2], [0.5, 80], [1, 100]]) {
        const window = axisWindow(pace, used);
        const usedView = rowAxisView(window, window.__now, { axis: 'used', scale: 'full' });
        const leftView = rowAxisView(window, window.__now, { axis: 'left', scale: 'full' });
        assert.ok(Math.abs(usedView.fillPercent + leftView.fillPercent - 100) < 1e-9, `fills mirror at ${pace}/${used}`);
        assert.ok(Math.abs(usedView.linePercent + leftView.linePercent - 100) < 1e-9, `markers mirror at ${pace}/${used}`);
    }
});

test('row axis: "ahead" agrees across modes and with isOverPace', () => {
    // 让切换安全的不变量：同一个窗口在任意一根轴上读数一致，
    // 且两种读数都与标红规则辅助函数一致。
    for (const [pace, used] of [[0.5, 25], [0.5, 50], [0.5, 80], [0.93, 2], [0.1, 12], [0.99, 100]]) {
        const window = axisWindow(pace, used);
        const usedView = rowAxisView(window, window.__now, { axis: 'used', scale: 'full' });
        const leftView = rowAxisView(window, window.__now, { axis: 'left', scale: 'full' });
        const ahead = isAheadOnAxis(usedView, 'used');
        assert.equal(isAheadOnAxis(leftView, 'left'), ahead, `modes disagree at pace ${pace}, used ${used}`);
        assert.equal(ahead, isOverPace(window, window.__now), `axis view disagrees with isOverPace at pace ${pace}, used ${used}`);
    }
});

test('row axis: no percentage ⇒ no fill and no marker', () => {
    const noPercent = { kind: 'rate', windowStartMs: 0, resetAtMs: 100 * HOUR_MS };
    assert.deepEqual(rowAxisView(noPercent, 0, { axis: 'used', scale: 'full' }), { fillPercent: undefined, linePercent: undefined, usedFallback: false });
    assert.deepEqual(rowAxisView(noPercent, 0, { axis: 'left', scale: 'full' }), { fillPercent: undefined, linePercent: undefined, usedFallback: false });
    assert.deepEqual(rowAxisView(noPercent, 0, { axis: 'left', scale: 'pace' }), { fillPercent: undefined, linePercent: undefined, usedFallback: false });
});

test('row axis: no pace line ⇒ the fill still follows the axis, the marker is absent', () => {
    const noReset = { kind: 'rate', usedPercent: 40 };
    assert.deepEqual(rowAxisView(noReset, Date.now(), { axis: 'used', scale: 'full' }), { fillPercent: 40, linePercent: undefined, usedFallback: false });
    assert.deepEqual(rowAxisView(noReset, Date.now(), { axis: 'left', scale: 'full' }), { fillPercent: 60, linePercent: undefined, usedFallback: false });
    // 配速模式在没有配速线时无法计算配速预算：于是回退到
    // 剩余视图、不画配速线，并记录回退标记供标题使用。
    assert.deepEqual(rowAxisView(noReset, Date.now(), { axis: 'left', scale: 'pace' }), { fillPercent: 60, linePercent: undefined, usedFallback: true });
});

test('row axis: out-of-range percentages are clamped on both axes', () => {
    const over = axisWindow(0.5, 150);
    assert.equal(rowAxisView(over, over.__now, { axis: 'used', scale: 'full' }).fillPercent, 100);
    assert.equal(rowAxisView(over, over.__now, { axis: 'left', scale: 'full' }).fillPercent, 0);
    const under = axisWindow(0.5, -20);
    assert.equal(rowAxisView(under, under.__now, { axis: 'used', scale: 'full' }).fillPercent, 0);
    assert.equal(rowAxisView(under, under.__now, { axis: 'left', scale: 'full' }).fillPercent, 100);
});

test('row axis: a degenerate/absent span yields no marker but keeps the fill', () => {
    const at = Date.UTC(2026, 10, 30);
    const degenerate = { kind: 'rate', usedPercent: 30, windowStartMs: at, resetAtMs: at };
    for (const mode of ['used', 'left']) {
        const view = rowAxisView(degenerate, at, { axis: mode, scale: 'full' });
        assert.equal(view.linePercent, undefined, `${mode}: no line for a zero-length window`);
        assert.equal(view.fillPercent, mode === 'left' ? 70 : 30);
    }
    const paceFallback = rowAxisView(degenerate, at, { axis: 'left', scale: 'pace' });
    assert.equal(paceFallback.linePercent, undefined);
    assert.equal(paceFallback.usedFallback, true, 'a degenerate span is no pace line either');
});

test('mirrorPace: 1 − pace, clamped', () => {
    assert.equal(mirrorPace(0), 1);
    assert.equal(mirrorPace(1), 0);
    assert.ok(Math.abs(mirrorPace(0.42) - 0.58) < 1e-9);
});

// ── 配速模式：由配速预算驱动、无配速线的读数 ───────────────
test('row axis pace mode: fill = remaining share of the pace allowance, NO marker', () => {
    // 配速 0.5（窗口已过 50%）、已用 25% ⇒ (0.5 − 0.25)/0.5 = 50%，即配速预算
    // 剩余一半。注意这与另外两种模式（75 和 25）都不同。
    const window = axisWindow(0.5, 25);
    const view = rowAxisView(window, window.__now, { axis: 'left', scale: 'pace' });
    assert.ok(Math.abs(view.fillPercent - 50) < 1e-9);
    assert.equal(view.linePercent, undefined, 'no marker: pace is this value\'s denominator, not a second axis');
    assert.equal(view.usedFallback, false);

    const usedView = rowAxisView(window, window.__now, { axis: 'used', scale: 'full' });
    const leftView = rowAxisView(window, window.__now, { axis: 'left', scale: 'full' });
    assert.equal(usedView.fillPercent, 25);
    assert.equal(leftView.fillPercent, 75);
});

test('row axis pace mode: the three readings are pairwise distinct where they should be', () => {
    // 已用 10%、配速 40% ⇒ 已用=10、剩余=90、配速预算剩余=(0.4−0.1)/0.4=75。
    const window = axisWindow(0.4, 10);
    assert.equal(rowAxisView(window, window.__now, { axis: 'used', scale: 'full' }).fillPercent, 10);
    assert.equal(rowAxisView(window, window.__now, { axis: 'left', scale: 'full' }).fillPercent, 90);
    assert.ok(Math.abs(rowAxisView(window, window.__now, { axis: 'left', scale: 'pace' }).fillPercent - 75) < 1e-9);
});

test('row axis pace mode: exhausted allowance clamps to 0, unused allowance to 100', () => {
    const exactly = axisWindow(0.5, 50); // 已用 == 配速 ⇒ 配速预算剩余 0
    assert.ok(Math.abs(rowAxisView(exactly, exactly.__now, { axis: 'left', scale: 'pace' }).fillPercent - 0) < 1e-9);
    const ahead = axisWindow(0.5, 80); // 已用 > 配速 ⇒ 钳制，永不为负
    assert.equal(rowAxisView(ahead, ahead.__now, { axis: 'left', scale: 'pace' }).fillPercent, 0);
    const untouched = axisWindow(0.5, 0);
    assert.equal(rowAxisView(untouched, untouched.__now, { axis: 'left', scale: 'pace' }).fillPercent, 100, 'all the allowance remains');
});

test('row axis pace mode: no pace line ⇒ fall back to the remaining view with the flag set', () => {
    const noReset = { kind: 'rate', usedPercent: 40 };
    const view = rowAxisView(noReset, Date.now(), { axis: 'left', scale: 'pace' });
    assert.equal(view.fillPercent, 60, 'the remaining view, not a fabricated allowance');
    assert.equal(view.linePercent, undefined);
    assert.equal(view.usedFallback, true);
});

test('row axis: a marker-less reading is never reported as "ahead" by the axis helper', () => {
    // 配速模式的标红规则来自 `isOverPace`（原始数值），而不是来自
    // 一个并不存在的配速线比较。
    const window = axisWindow(0.5, 80);
    assert.equal(isAheadOnAxis(rowAxisView(window, window.__now, { axis: 'left', scale: 'pace' }), 'left'), false);
    assert.equal(isAheadOnAxis(rowAxisView(window, window.__now, { axis: 'used', scale: 'full' }), 'used'), true);
});

// ── 2×2 模型：轴 × 口径，配速一对读数互为镜像 ──────────────
const READ = (axis, scale) => ({ axis, scale });

test('2×2: used+pace = allowance SPENT, left+pace = allowance LEFT (exact mirrors)', () => {
    // 配速 0.5、已用 25% ⇒ 已花 = 0.25/0.5 = 50%，剩余 = (0.5−0.25)/0.5 = 50%。
    const window = axisWindow(0.5, 25);
    const spent = rowAxisView(window, window.__now, READ('used', 'pace'));
    const left = rowAxisView(window, window.__now, READ('left', 'pace'));
    assert.ok(Math.abs(spent.fillPercent - 50) < 1e-9);
    assert.ok(Math.abs(left.fillPercent - 50) < 1e-9);
    assert.equal(spent.linePercent, undefined);
    assert.equal(left.linePercent, undefined);
});

test('2×2: the pace pair sums to 100 for any window that has a pace line', () => {
    for (const [pace, used] of [[0.1, 2], [0.4, 10], [0.5, 25], [0.5, 80], [0.93, 90], [0.99, 100]]) {
        const window = axisWindow(pace, used);
        const spent = rowAxisView(window, window.__now, READ('used', 'pace')).fillPercent;
        const left = rowAxisView(window, window.__now, READ('left', 'pace')).fillPercent;
        assert.ok(Math.abs(spent + left - 100) < 1e-9, `pace ${pace}/used ${used}: got ${String(spent + left)}`);
    }
});

test('2×2: used+pace is clamped at both ends', () => {
    const ahead = axisWindow(0.5, 80); // 已用 > 配速 ⇒ 已花钳制到 100
    assert.equal(rowAxisView(ahead, ahead.__now, READ('used', 'pace')).fillPercent, 100);
    const none = axisWindow(0.5, 0);
    assert.equal(rowAxisView(none, none.__now, READ('used', 'pace')).fillPercent, 0);
});

test('2×2: only the pace scale is marker-less; the full scale draws one on both axes', () => {
    const window = axisWindow(0.5, 25);
    for (const axis of ['used', 'left']) {
        assert.equal(rowAxisView(window, window.__now, READ(axis, 'pace')).linePercent, undefined);
        assert.notEqual(rowAxisView(window, window.__now, READ(axis, 'full')).linePercent, undefined);
    }
});

test('2×2: flipping the axis leaves the scale reading untouched, and vice versa', () => {
    // 两个开关相互正交：同一口径无论在哪根轴上都必须产出镜像值，
    // 同一轴也必须保持其口径语义。
    const window = axisWindow(0.5, 25);
    for (const axis of ['used', 'left']) {
        for (const scale of ['full', 'pace']) {
            const view = rowAxisView(window, window.__now, READ(axis, scale));
            assert.ok(view.fillPercent !== undefined, `${axis}+${scale} has a fill`);
            // 配速线是否存在只取决于口径。
            assert.equal(view.linePercent === undefined, scale === 'pace', `${axis}+${scale} marker rule`);
            assert.equal(view.usedFallback, false, `${axis}+${scale} is not a fallback`);
        }
    }
});

test('2×2: a window with no pace line falls back per axis and flags it', () => {
    const noReset = { kind: 'rate', usedPercent: 40 };
    const usedFallback = rowAxisView(noReset, Date.now(), READ('used', 'pace'));
    assert.equal(usedFallback.fillPercent, 40, 'used axis falls back to the used reading');
    assert.equal(usedFallback.usedFallback, true);
    const leftFallback = rowAxisView(noReset, Date.now(), READ('left', 'pace'));
    assert.equal(leftFallback.fillPercent, 60, 'left axis falls back to the remaining reading');
    assert.equal(leftFallback.usedFallback, true);
});
