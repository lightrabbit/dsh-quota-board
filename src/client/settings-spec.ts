/**
 * 额度面板设置表单的纯逻辑规格（零运行时外部依赖，可在 Node 测试中直接导入）。
 *
 * 与 `src/config.ts` 的 schema 约束一一对应：
 * - `pollIntervalSec`：整数秒，30–3600，默认 900（15 分钟）；
 * - `activityThrottleSec`：整数秒，1–300，默认 60；
 * - `activityDebounceSec`：整数秒，0–300，默认 60；
 * - 文本留空产生 `clear`（清除用户层覆盖、恢复 schema 默认/组合层值），非整数或越界返回 undefined 阻止保存。
 */

export const QUOTA_SETTINGS_NAMESPACE = 'quota-board';
/** 包级配置槽 `plugins.bundle.config` 的 key：bundle 的包名。 */
export const QUOTA_SETTINGS_BUNDLE_KEY = 'dsh-quota-board';
export const QUOTA_SETTINGS_ROW_KEY = 'dsh-quota-board#quota-board';

export type FieldWrite = { kind: 'set'; value: unknown } | { kind: 'clear' };

/** 与 `SettingsFieldSpec` 结构兼容的纯类型（避免本文件运行时依赖浏览器 primitives 包）。 */
export interface FieldSpecLike {
    field: string;
    format: (value: unknown) => string;
    parse: (text: string) => FieldWrite | undefined;
}

export interface NumberFieldLimit {
    readonly field: string;
    readonly min: number;
    readonly max: number;
    readonly defaultSec: number;
}

/** 数值字段范围（与 schema 和默认值同源口径）。 */
export const NUMBER_FIELD_LIMITS: readonly NumberFieldLimit[] = [
    { field: 'pollIntervalSec', min: 30, max: 3600, defaultSec: 900 },
    { field: 'activityThrottleSec', min: 1, max: 300, defaultSec: 60 },
    { field: 'activityDebounceSec', min: 0, max: 300, defaultSec: 60 },
];

export const SWITCH_FIELDS = ['enabled', 'activityRefresh'] as const;

function wholeSecondsSpec(limit: NumberFieldLimit): FieldSpecLike {
    return {
        field: limit.field,
        format: (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? String(value) : '',
        parse: (text: string): FieldWrite | undefined => {
            const draft = text.trim();
            if (draft === '') return { kind: 'clear' };
            if (!/^\d+$/.test(draft)) return undefined;
            const value = Number(draft);
            if (!Number.isSafeInteger(value) || value < limit.min || value > limit.max) return undefined;
            return { kind: 'set', value };
        },
    };
}

function switchSpec(field: string): FieldSpecLike {
    return {
        field,
        format: (value: unknown) => String(value !== false),
        parse: (text: string): FieldWrite | undefined => {
            if (text === 'true') return { kind: 'set', value: true };
            if (text === 'false') return { kind: 'set', value: false };
            return undefined;
        },
    };
}

/** 全部 5 个 volatile 字段的表单转换规格（布尔字段顺序在前，数值在后）。 */
export function createQuotaFieldSpecs(): FieldSpecLike[] {
    return [
        ...SWITCH_FIELDS.map(field => switchSpec(field)),
        ...NUMBER_FIELD_LIMITS.map(limit => wholeSecondsSpec(limit)),
    ];
}

/** 从开关字段草稿文本推导开关当前显示状态。 */
export function switchChecked(text: string): boolean {
    return text === 'true';
}
