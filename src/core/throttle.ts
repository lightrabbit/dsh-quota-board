/**
 * 固定的后台轮询节奏。
 *
 * 之前按百分比自适应的节奏（5/15/30/60 秒）已被有意移除：
 * 空闲后台轮询默认使用 `pollIntervalSec`（900 秒 = 15 分钟），
 * 既不看窗口用量多满，也不管个别供应商是否失败。数据的新鲜度来自
 * 模型请求活动钩子（`activity-refresh.ts`），它只刷新本次被调用的
 * 那条供应商路由。
 *
 * 默认值面向公开发布、对供应商友好：避免大规模安装时轮询叠加造成上游压力。
 *
 * @module dsh-quota-board/core/throttle
 */

export const DEFAULT_POLL_INTERVAL_SEC = 900;
export const MIN_POLL_INTERVAL_SEC = 30;
export const MAX_POLL_INTERVAL_SEC = 3600;

/**
 * 后台全量轮询的延迟（毫秒）。
 *
 * 按与 `resolveConfig` 一致的方式归一化 schema 范围外的值
 * （NaN / Infinity / <30 秒 / >3600 秒），使 `nextAllowedAtMs` 与定时器使用同一个值。
 */
export function pollIntervalDelayMs(pollIntervalSec: number): number {
    const configured = Number.isFinite(pollIntervalSec) ? pollIntervalSec : DEFAULT_POLL_INTERVAL_SEC;
    return Math.max(MIN_POLL_INTERVAL_SEC, Math.min(MAX_POLL_INTERVAL_SEC, configured)) * 1000;
}
