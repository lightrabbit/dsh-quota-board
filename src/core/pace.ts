/**
 * 配速线计算（docs/DESIGN.md §3.1）。只含纯函数：这是本功能里唯一
 * 无法靠在浏览器里肉眼验证边界情况（缺起点、重置刚过、跨月边界、
 * 钳位）的部分，所以 Host 半与 Client 半共用本模块，
 * 由测试直接驱动。
 *
 * @module dsh-quota-board/core/pace
 */

import type { QuotaWindow } from './types.js';

/**
 * 配速计算所需结构化视图。`QuotaWindow` 联合类型的两个成员都满足它
 * （余额型行只是不带时间字段）。
 */
export type PaceWindow = {
    kind: 'rate' | 'balance';
    usedPercent?: number;
    windowStartMs?: number;
    resetAtMs?: number;
};

/** 把数值钳入闭区间 [0, 1]。 */
export function clampPace(value: number): number {
    if (!Number.isFinite(value)) return 0;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
}

/**
 * 本窗口是否可以画配速线。
 *
 * 只有起点与重置都已知、且重置严格晚于起点的限额窗口才符合。
 * 区间缺失或退化的窗口
 * 什么都不画，而不是虚构一个位置。
 */
export function hasPaceLine(window: PaceWindow): boolean {
    if (window.kind !== 'rate') return false;
    const { windowStartMs, resetAtMs } = window;
    if (windowStartMs === undefined || resetAtMs === undefined) return false;
    if (!Number.isFinite(windowStartMs) || !Number.isFinite(resetAtMs)) return false;
    return resetAtMs > windowStartMs;
}

/**
 * 配速线在窗口内的位置，用 0..1 的比例表示。
 *
 * `pace = (now - windowStart) / (resetAt - windowStart)`，钳制到 [0, 1]：
 * 起点之前的时钟读作 0，重置之后的时钟读作 1，
 * 而不是冲出进度条。
 *
 * @returns 钳制后的比例；没有可画区间时返回 undefined。
 */
export function paceRatio(
    nowMs: number,
    windowStartMs: number,
    resetAtMs: number,
): number | undefined {
    if (!Number.isFinite(nowMs) || !Number.isFinite(windowStartMs) || !Number.isFinite(resetAtMs)) return undefined;
    if (resetAtMs <= windowStartMs) return undefined;
    return clampPace((nowMs - windowStartMs) / (resetAtMs - windowStartMs));
}

/** 单个窗口的配速比例；不该画线时返回 undefined。 */
export function paceOf(
    window: PaceWindow,
    nowMs: number,
): number | undefined {
    if (!hasPaceLine(window)) return undefined;
    return paceRatio(nowMs, window.windowStartMs as number, window.resetAtMs as number);
}

/**
 * 已用百分比是否跑在配速线前面
 * （`usedPercent / 100 > pace`）。恰好相等不算「跑在前面」。
 */
export function isOverPace(
    window: PaceWindow,
    nowMs: number,
): boolean {
    const pace = paceOf(window, nowMs);
    if (pace === undefined) return false;
    const used = window.usedPercent;
    if (used === undefined || !Number.isFinite(used)) return false;
    return used / 100 > pace;
}

/** 钳入闭区间 [0, 1]（{@link clampPace} 的比例版本）。 */
export function clampRatio(value: number): number {
    if (!Number.isFinite(value)) return 0;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
}

/**
 * 窗口自身额度的剩余份额，0..1（**模式 a**，「完整」）。
 *
 * `(100 - usedPercent) / 100`：方案中还有多少未被使用，完全不参照时间。
 * 百分比缺失或非有限时没有比例。
 */
export function usedRemainingRatio(window: Pick<QuotaWindow, 'usedPercent'>): number | undefined {
    const used = window.usedPercent;
    if (used === undefined || !Number.isFinite(used)) return undefined;
    return clampRatio((100 - used) / 100);
}

/**
 * *配速预算*的剩余份额，0..1（**模式 b**，「配速」）。
 *
 * `pace` 表示窗口已流逝的比例，所以 `(pace - used) / pace` 就是
 * 「时间预算里还有多少可花」：
 * 什么都没用时为 1，用量追上时钟的瞬间为 0，用量超前后钳到 0。
 * `max(pace, 1e-6)` 防止刚打开的窗口（`pace` = 0）除以零；
 * 此时分子对任何用量都是负数、读作 0，
 * 这正是那一瞬间的诚实答案。
 *
 * @returns 比例；窗口没有配速线时返回 undefined（此时
 *   调用方必须回退到 {@link usedRemainingRatio}）。
 */
export function paceRemainingRatio(
    window: PaceWindow,
    nowMs: number,
): number | undefined {
    const pace = paceOf(window, nowMs);
    if (pace === undefined) return undefined;
    const used = window.usedPercent;
    if (used === undefined || !Number.isFinite(used)) return undefined;
    return clampRatio((pace - used / 100) / Math.max(pace, 1e-6));
}

/** 面板显示的剩余口径。 */
export type RemainingMode = 'full' | 'pace';

/** 单个窗口解析后的剩余视图。 */
export interface RemainingView {
    /** 剩余比例 0..1；窗口没有百分比时为 undefined。 */
    ratio: number | undefined;
    /** 请求了 `pace` 模式但窗口没有配速线时为 true。 */
    usedFallback: boolean;
}

/**
 * 在一种模式下解析单个窗口的剩余视图。
 *
 * 对画不出配速线的窗口，`pace` 模式回退到 `full` 模式——并带上
 * `usedFallback: true`，让行能在标题里说明原因。
 */
export function remainingView(
    window: PaceWindow,
    nowMs: number,
    mode: RemainingMode,
): RemainingView {
    if (mode === 'pace') {
        const ratio = paceRemainingRatio(window, nowMs);
        if (ratio !== undefined) return { ratio, usedFallback: false };
        return { ratio: usedRemainingRatio(window), usedFallback: true };
    }
    return { ratio: usedRemainingRatio(window), usedFallback: false };
}

// ---------------------------------------------------------------------------
// 行轴：进度条填充与配速线必须始终共用同一条轴
// ---------------------------------------------------------------------------

/** 行的读取轴（两个正交开关中的第一个）。 */
export type RowAxis = 'used' | 'left';

/**
 * 行的读取口径（第二个开关）。
 *
 * - `full` —— 原始额度比例：填充对照标记，可比。
 * - `pace` —— 配速预算：时间预算已花/剩余多少。
 *   刻意不带标记：配速就在该值的分母上，旁边再放一条时间线
 *   会往一根条里塞进两条轴（v0.2 随包发布的缺陷）。
 */
export type RowScale = 'full' | 'pace';

/** 一行的读数：轴 × 口径。两个开关相互独立。 */
export interface RowReading {
    axis: RowAxis;
    scale: RowScale;
}

/** 默认读数：已用额度对照已过时间。 */
export const DEFAULT_ROW_READING: RowReading = Object.freeze({ axis: 'used', scale: 'full' });

/** 一行的进度条与标记，两者都在同一条轴上（百分比，0..100）。 */
export interface RowAxisView {
    /** 进度条填充 / 显示的百分比。 */
    fillPercent: number | undefined;
    /**
   * 配速线在同一条轴上的位置；`pace` 口径（该读数没有第二条轴）
   * 以及没有可画区间的窗口下
   * 恒为 undefined。
   */
    linePercent: number | undefined;
    /**
   * `pace` 口径没有可用的配速线、行回退到 `full` 口径时为 true；
   * 行会在标题里说明这一点。
   */
    usedFallback: boolean;
}

/** 把 0..1 的比例镜像到剩余轴上。 */
export function mirrorPace(pace: number): number {
    return clampRatio(1 - pace);
}

/**
 * 配速预算已花的份额（0..1）；窗口没有可画区间时
 * 返回 undefined。
 *
 * `clamp(used / pace, 0, 1)`：什么都没用时为 0，用量追上时钟的瞬间
 * 为 1，用量超前后被钳住。
 */
export function paceSpentRatio(
    window: PaceWindow,
    nowMs: number,
): number | undefined {
    const pace = paceOf(window, nowMs);
    if (pace === undefined) return undefined;
    const used = window.usedPercent;
    if (used === undefined || !Number.isFinite(used)) return undefined;
    return clampRatio((used / 100) / Math.max(pace, 1e-6));
}

/**
 * 按一种读法解析单个窗口的进度条填充与标记位置。
 *
 * 两个开关的四种组合：
 *
 * | 轴 | 口径 | 填充 | 标记 |
 * |---|---|---|---|
 * | `used` | `full` | 用量 % | 已过时间 |
 * | `left` | `full` | 剩余 % | 应剩余份额 |
 * | `used` | `pace` | 预算已花 | 无 |
 * | `left` | `pace` | 预算剩余 | 无 |
 *
 * `paceSpent` 与 `paceRemaining` 在同一窗口内是精确镜像（合计 100）。
 * 两种 `pace` 读数都不带标记：配速就在分母上，旁边再放一条时间线
 * 会拿两条不同的轴作比较。
 *
 * @param window 限额窗口。
 * @param nowMs 标记计算所用的时钟。
 * @param reading 轴 × 口径组合。
 */
export function rowAxisView(
    window: PaceWindow,
    nowMs: number,
    reading: RowReading,
): RowAxisView {
    const used = window.usedPercent;
    if (used === undefined || !Number.isFinite(used)) {
        return { fillPercent: undefined, linePercent: undefined, usedFallback: false };
    }
    const usedPercent = Math.max(0, Math.min(100, used));
    const pace = paceOf(window, nowMs);

    if (reading.scale === 'pace') {
        if (pace === undefined) {
            // 没有配速线 ⇒ 没有预算比例。展示 `full` 口径而不是
            // 凭空编造一个比例，并让该行解释原因。
            return reading.axis === 'left'
                ? { fillPercent: 100 - usedPercent, linePercent: undefined, usedFallback: true }
                : { fillPercent: usedPercent, linePercent: undefined, usedFallback: true };
        }
        if (reading.axis === 'left') {
            const view = remainingView(window, nowMs, 'pace');
            return {
                fillPercent: view.ratio === undefined ? undefined : view.ratio * 100,
                linePercent: undefined,
                usedFallback: false,
            };
        }
        const spent = paceSpentRatio(window, nowMs);
        return {
            fillPercent: spent === undefined ? undefined : spent * 100,
            linePercent: undefined,
            usedFallback: false,
        };
    }

    if (reading.axis === 'left') {
        return {
            fillPercent: 100 - usedPercent,
            linePercent: pace === undefined ? undefined : mirrorPace(pace) * 100,
            usedFallback: false,
        };
    }
    return {
        fillPercent: usedPercent,
        linePercent: pace === undefined ? undefined : pace * 100,
        usedFallback: false,
    };
}

/**
 * 进度条是否越过了标记——即消耗快于时钟——以**实际绘制的那条轴**
 * 为准。
 *
 * `used` 轴：填充超过标记。`left` 轴：填充未到标记。
 * 这是 {@link isOverPace} 的轴感知对应版；两者回答同一问题，
 * 因此有测试钉住它们必须一致。
 */
export function isAheadOnAxis(view: RowAxisView, axis: RowAxis): boolean {
    // 没有标记的读数谈不上「越过标记」；行自身的红色规则
    // （`isOverPace`，始终基于原始已用百分比）仍独立生效。
    if (view.fillPercent === undefined || view.linePercent === undefined) return false;
    return axis === 'left' ? view.fillPercent < view.linePercent : view.fillPercent > view.linePercent;
}
