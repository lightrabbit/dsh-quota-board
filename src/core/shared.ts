/**
 * 各供应商适配器共用的纯解析/窗口辅助函数。
 *
 * 这里不发起请求、也不做脱敏；供应商模块、注册表与兼容转发模块
 * 都直接依赖这个叶子模块（绝不通过兼容转发模块间接引入），
 * 从而保证内部导入始终无环。
 *
 * @module dsh-quota-board/core/shared
 */

import type { BalanceQuotaWindow, RateQuotaWindow } from './types.js';

/** Codex 窗口分类容差，与供应商插件一致（±5%）。 */
export const WINDOW_TOLERANCE = 0.05;

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;
/** 一个月按 30 天计：部分供应商隐含的月度折算长度。 */
export const MONTH_MS = 30 * DAY_MS;

/** 读取一个有限数字，否则返回 undefined。 */
export function toNum(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

/** 读取去除首尾空白后的非空字符串，否则返回 undefined。 */
export function str(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/** 把数值钳制到 0..100 的已用百分比区间。 */
export function clampPercent(value: number): number {
    return Math.max(0, Math.min(100, value));
}

/** 把数值金额格式化为两位小数（供应商金额字符串）。 */
export function money(value: number): string {
    return value.toFixed(2);
}

/**
 * 把 epoch（秒或毫秒）或 ISO/RFC3339 字符串归一化为 epoch 毫秒，
 * 否则返回 undefined。小于 1e12 的值按秒处理——Codex 的
 * `reset_at` 是秒，不能误读成毫秒。
 */
export function toIsoMs(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        const ms = value < 1e12 ? value * 1000 : value;
        return Number.isNaN(ms) ? undefined : ms;
    }
    const text = str(value);
    if (text === undefined) return undefined;
    // epoch 时刻也可能以纯数字字符串形式到达；让它们走数字分支，
    // 而不是交给 Date() 拒绝。
    if (/^\d+$/.test(text)) return toIsoMs(Number(text));
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * 由 `limit` 加 `used` 和/或 `remaining` 计算已用百分比。优先用 `used`；
 * 供应商只上报剩余量时回退为 `limit - remaining`。
 */
export function quotaUsedPercent(used: unknown, remaining: unknown, limit: unknown): number | undefined {
    const limitNum = toNum(limit);
    if (limitNum === undefined || limitNum <= 0) return undefined;
    const usedNum = toNum(used);
    if (usedNum !== undefined) return clampPercent((usedNum / limitNum) * 100);
    const remainingNum = toNum(remaining);
    if (remainingNum !== undefined) return clampPercent(((limitNum - remainingNum) / limitNum) * 100);
    return undefined;
}

/** 标准的 Bearer `authorization` 请求头。 */
export function bearer(apiKey: string): Record<string, string> {
    return { authorization: `Bearer ${apiKey}` };
}

/**
 * 供应商只上报重置时刻与窗口长度时，补上推导出的窗口起点。
 * 推导起点会标记 `startIsEstimate: true`；供应商给出的精确
 * 起点绝不会被覆盖。
 */
export function withDerivedStart(window: RateQuotaWindow): RateQuotaWindow {
    if (window.kind !== 'rate') return window;
    if (window.windowStartMs !== undefined) return window;
    const { resetAtMs, windowLengthMs } = window;
    if (resetAtMs === undefined || windowLengthMs === undefined || windowLengthMs <= 0) return window;
    return { ...window, windowStartMs: resetAtMs - windowLengthMs, startIsEstimate: true };
}

export interface RateWindowInput {
    id: string;
    label: string;
    usedPercent?: number;
    used?: number;
    resetAtMs?: number;
    windowLengthMs?: number;
    windowStartMs?: number;
    startIsEstimate?: boolean;
    remaining?: number;
    limit?: number;
    currency?: string;
    blocked?: boolean;
}

/** 构造周期限额窗口，并由重置时刻 + 长度推导其起点。 */
export function rateWindow(input: RateWindowInput): RateQuotaWindow {
    const window: RateQuotaWindow = {
        id: input.id,
        label: input.label,
        kind: 'rate',
        ...(input.usedPercent !== undefined ? { usedPercent: input.usedPercent } : {}),
        ...(input.used !== undefined ? { used: input.used } : {}),
        ...(input.resetAtMs !== undefined ? { resetAtMs: input.resetAtMs } : {}),
        ...(input.windowLengthMs !== undefined ? { windowLengthMs: input.windowLengthMs } : {}),
        ...(input.windowStartMs !== undefined ? { windowStartMs: input.windowStartMs } : {}),
        ...(input.startIsEstimate !== undefined ? { startIsEstimate: input.startIsEstimate } : {}),
        ...(input.remaining !== undefined ? { remaining: input.remaining } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        ...(input.blocked !== undefined ? { blocked: input.blocked } : {}),
    };
    return withDerivedStart(window);
}

export interface BalanceWindowInput {
    id?: string;
    label?: string;
    remaining?: number;
    used?: number;
    limit?: number;
    currency: string;
    usedPercent?: number;
}

/** 构造非周期余额/池行（无进度条、无配速线）。 */
export function balanceWindow(input: BalanceWindowInput): BalanceQuotaWindow {
    return {
        id: input.id ?? 'balance',
        label: input.label ?? 'balance',
        kind: 'balance',
        ...(input.remaining !== undefined ? { remaining: input.remaining } : {}),
        ...(input.used !== undefined ? { used: input.used } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        currency: input.currency,
        ...(input.usedPercent !== undefined ? { usedPercent: input.usedPercent } : {}),
    };
}

/** 可由权威长度推导的窗口 id（±5% 容差，与 Codex 一致）。 */
const WINDOW_IDS_BY_LENGTH: ReadonlyArray<readonly [number, string]> = [
    [5 * HOUR_MS, '5h'],
    [DAY_MS, 'day'],
    [WEEK_MS, 'week'],
    [MONTH_MS, 'month'],
];

/** 把权威窗口长度归类到共享的 key 词表。 */
export function windowIdForMs(windowLengthMs: number | undefined): string | undefined {
    if (windowLengthMs === undefined || !Number.isFinite(windowLengthMs) || windowLengthMs <= 0) return undefined;
    for (const [expected, id] of WINDOW_IDS_BY_LENGTH) {
        if (windowLengthMs >= expected * (1 - WINDOW_TOLERANCE) && windowLengthMs <= expected * (1 + WINDOW_TOLERANCE)) return id;
    }
    return undefined;
}
