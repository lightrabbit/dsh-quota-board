/**
 * 插件配置（由 Host 渲染成该行的设置表单）。
 * 所有字段都是 `volatile()`，因此配置修改无需重新挂载，
 * 即可到达运行中的实例。
 *
 * @module dsh-quota-board/config
 */

import z from '@deepseek-ai/schemastery';
import { DEFAULT_POLL_INTERVAL_SEC as CORE_DEFAULT_POLL_SEC } from './core/throttle.js';
import {
    DEFAULT_ACTIVITY_DEBOUNCE_MS,
    DEFAULT_ACTIVITY_THROTTLE_MS,
} from './core/activity-refresh.js';

/** 后台全量轮询的默认间隔（秒，15 分钟，供应商友好）。 */
export const DEFAULT_POLL_INTERVAL_SEC = CORE_DEFAULT_POLL_SEC;
/** 单供应商活动节流/防抖的默认间隔（秒，60s）。 */
export const DEFAULT_ACTIVITY_THROTTLE_SEC = DEFAULT_ACTIVITY_THROTTLE_MS / 1000;
export const DEFAULT_ACTIVITY_DEBOUNCE_SEC = DEFAULT_ACTIVITY_DEBOUNCE_MS / 1000;

/** `volatile()` 配置字段所解析到的稳定引用。 */
interface ConfigRef<T> {
    get(): T | undefined;
}

/** Host 交付单个配置字段的形态：活跃引用或普通值。 */
type ConfigField<T> = ConfigRef<T> | T | undefined;

/** 插件配置 schema。 */
export const Config = z.object({
    enabled: z.boolean().default(true).volatile(),
    /**
   * 后台全量轮询的固定间隔（秒，默认 900s = 15 分钟）。
   * 它不是自适应上限：每轮全量轮询完成后，后台轮询都会
   * 无条件等待这么久，与用量百分比无关。
   */
    pollIntervalSec: z.number().min(30).max(3600).default(DEFAULT_POLL_INTERVAL_SEC).volatile(),
    /** 由 `llm/stream` 模型钩子驱动的、按供应商的活动刷新。 */
    activityRefresh: z.boolean().default(true).volatile(),
    /** 同一供应商活跃期间，两次节流探测的最小间隔（秒，默认 60）。 */
    activityThrottleSec: z.number().min(1).max(300).default(DEFAULT_ACTIVITY_THROTTLE_SEC).volatile(),
    /** 模型活动停止后保持安静多久，再做该供应商的收尾刷新（秒，默认 60）。 */
    activityDebounceSec: z.number().min(0).max(300).default(DEFAULT_ACTIVITY_DEBOUNCE_SEC).volatile(),
});

/** Host 交给本次激活的配置。 */
export interface QuotaBoardConfigFields {
    enabled?: ConfigField<boolean>;
    pollIntervalSec?: ConfigField<number>;
    activityRefresh?: ConfigField<boolean>;
    activityThrottleSec?: ConfigField<number>;
    activityDebounceSec?: ConfigField<number>;
}

/** 读取单个配置字段，顺着 schema 产出的活跃引用取值。 */
function readConfigField<T>(field: ConfigField<T>): T | undefined {
    if (field === undefined) return undefined;
    if (typeof field === 'object' && field !== null && typeof (field as ConfigRef<T>).get === 'function') {
        return (field as ConfigRef<T>).get();
    }
    return field as T;
}

/** 本次激活解析后的配置。 */
export interface ResolvedQuotaBoardConfig {
    enabled: boolean;
    pollIntervalSec: number;
    activityRefresh: boolean;
    activityThrottleSec: number;
    activityDebounceSec: number;
}

function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(min, Math.min(max, value))
        : fallback;
}

/** 解析本次激活的有效配置。 */
export function resolveConfig(config?: QuotaBoardConfigFields): ResolvedQuotaBoardConfig {
    const enabled = readConfigField(config?.enabled);
    return {
        enabled: enabled ?? true,
        pollIntervalSec: clampNumber(readConfigField(config?.pollIntervalSec), 30, 3600, DEFAULT_POLL_INTERVAL_SEC),
        activityRefresh: readConfigField(config?.activityRefresh) ?? true,
        activityThrottleSec: clampNumber(
            readConfigField(config?.activityThrottleSec),
            1,
            300,
            DEFAULT_ACTIVITY_THROTTLE_SEC,
        ),
        activityDebounceSec: clampNumber(
            readConfigField(config?.activityDebounceSec),
            0,
            300,
            DEFAULT_ACTIVITY_DEBOUNCE_SEC,
        ),
    };
}
