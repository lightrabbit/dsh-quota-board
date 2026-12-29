/**
 * 面板偏好：显示模式、重置时刻模式、各供应商的折叠状态
 * 与标题 GitHub 图标显隐。
 *
 * 所有偏好都持久化在 `localStorage`，只有一条宽容的读取规则：
 * 不可用的 JSON 或不可用的存储接口一律读作「未设置」，写入失败
 * 则静默吞掉（隐私模式、存储超限）。key 带版本后缀，
 * 因此未来的结构变化会忽略旧数据而不是误读它。
 *
 * @module dsh-quota-board/client/panel-prefs
 */

import type { RowAxis, RowReading, RowScale } from '../core/pace.js';
import { DEFAULT_ROW_READING } from '../core/pace.js';

/** 所需的最小存储接口（浏览器 `localStorage` 的子集）。 */
export interface ClientStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

/**
 * 面板的两个独立读数开关（2×2 = 四种组合）。
 *
 * 开关①选择行的读取轴：`used`（已消耗多少）或
 * `left`（还剩多少）。开关②选择口径：`full`（原始额度
 * 比例，对照配速线绘制）或 `pace`（配速预算，不画线绘制，
 * 因为配速就是该值的分母）。
 *
 * 两个开关正交 —— 翻转其中一个永远不会改变另一个。
 */
export type DisplayMode = RowReading;
export type { RowAxis, RowScale };

/** 显示模式的存储 key。 */
export const DISPLAY_MODE_STORAGE_KEY = 'dsh-quota-board.display-mode.v1';
/** 折叠的供应商分区的存储 key。 */
export const COLLAPSE_STORAGE_KEY = 'dsh-quota-board.collapse.v1';
/** 重置时刻显示模式（绝对 vs 相对）的存储 key。 */
export const RESET_TIME_MODE_STORAGE_KEY = 'dsh-quota-board.reset-time-mode.v1';
/** 标题 GitHub 图标显隐偏好的存储 key。 */
export const SHOW_GITHUB_LINK_STORAGE_KEY = 'dsh-quota-board.show-github-link.v1';
/** 默认读数：已消耗额度对照已过时间。 */
export const DEFAULT_DISPLAY_MODE: DisplayMode = DEFAULT_ROW_READING;
/** 默认的重置时刻显示：行上显示绝对的短时刻。 */
export const DEFAULT_RESET_TIME_MODE: ResetTimeMode = 'absolute';
/** 默认标题旁显示 GitHub 仓库图标。 */
export const DEFAULT_SHOW_GITHUB_LINK = true;

/** 限额窗口行如何渲染其重置时刻。 */
export type ResetTimeMode = 'absolute' | 'relative';

/**
 * 此 key 在更早版本中保存过的值，映射到两个开关上。
 *
 * 旧的三向模式各自把一个轴与一个口径组合在一起，
 * 因此升级时会保留用户上次选择的读数而不是重置它。
 */
const LEGACY_DISPLAY_MODES: Readonly<Record<string, DisplayMode>> = {
    used: { axis: 'used', scale: 'full' },
    left: { axis: 'left', scale: 'full' },
    pace: { axis: 'left', scale: 'pace' },
    full: { axis: 'left', scale: 'full' },
};

const AXES: readonly RowAxis[] = ['used', 'left'];
const SCALES: readonly RowScale[] = ['full', 'pace'];

/** 把不可信值收窄为读数，并映射旧版单值。 */
export function parseDisplayMode(value: unknown): DisplayMode | undefined {
    if (typeof value === 'string') return LEGACY_DISPLAY_MODES[value];
    if (typeof value !== 'object' || value === null) return undefined;
    const record = value as Record<string, unknown>;
    const { axis, scale } = record;
    if (!AXES.includes(axis as RowAxis) || !SCALES.includes(scale as RowScale)) return undefined;
    return { axis: axis as RowAxis, scale: scale as RowScale };
}

/**
 * 翻转一个开关，保持另一个不动。
 *
 * 导出（且为纯函数）是为了让测试能证明两个开关相互独立：
 * 翻转轴不得触碰口径，反之亦然。
 */
export function flipAxis(reading: RowReading): RowReading {
    return { axis: reading.axis === 'used' ? 'left' : 'used', scale: reading.scale };
}

/** 翻转口径开关，保持轴不动。 */
export function flipScale(reading: RowReading): RowReading {
    return { axis: reading.axis, scale: reading.scale === 'full' ? 'pace' : 'full' };
}

/** 读取持久化的显示模式，否则用默认值。 */
export function readStoredDisplayMode(storage: ClientStorage | undefined): DisplayMode {
    if (storage === undefined) return DEFAULT_DISPLAY_MODE;
    let raw: string | null;
    try {
        raw = storage.getItem(DISPLAY_MODE_STORAGE_KEY);
    }
    catch {
        return DEFAULT_DISPLAY_MODE;
    }
    if (raw === null) return DEFAULT_DISPLAY_MODE;
    try {
        return parseDisplayMode(JSON.parse(raw)) ?? DEFAULT_DISPLAY_MODE;
    }
    catch {
        return DEFAULT_DISPLAY_MODE;
    }
}

/** 持久化显示模式，静默吞掉存储失败。 */
export function writeStoredDisplayMode(storage: ClientStorage | undefined, mode: DisplayMode): void {
    if (storage === undefined) return;
    try {
        storage.setItem(DISPLAY_MODE_STORAGE_KEY, JSON.stringify(mode));
    }
    catch {
    // 存储失败按设计保持静默。
    }
}

/** 把不可信值严格收窄为重置时刻模式。 */
export function parseResetTimeMode(value: unknown): ResetTimeMode | undefined {
    return value === 'absolute' || value === 'relative' ? value : undefined;
}

/** 翻转绝对 ↔ 相对（纯函数，便于测试证明该切换是对称的）。 */
export function flipResetTimeMode(mode: ResetTimeMode): ResetTimeMode {
    return mode === 'absolute' ? 'relative' : 'absolute';
}

/** 读取持久化的重置时刻模式；缺失、无效或存储抛错 ⇒ 默认值。 */
export function readStoredResetTimeMode(storage: ClientStorage | undefined): ResetTimeMode {
    if (storage === undefined) return DEFAULT_RESET_TIME_MODE;
    let raw: string | null;
    try {
        raw = storage.getItem(RESET_TIME_MODE_STORAGE_KEY);
    }
    catch {
        return DEFAULT_RESET_TIME_MODE;
    }
    if (raw === null) return DEFAULT_RESET_TIME_MODE;
    try {
        return parseResetTimeMode(JSON.parse(raw)) ?? DEFAULT_RESET_TIME_MODE;
    }
    catch {
        return DEFAULT_RESET_TIME_MODE;
    }
}

/** 持久化重置时刻模式，静默吞掉存储失败。 */
export function writeStoredResetTimeMode(storage: ClientStorage | undefined, mode: ResetTimeMode): void {
    if (storage === undefined) return;
    try {
        storage.setItem(RESET_TIME_MODE_STORAGE_KEY, JSON.stringify(mode));
    }
    catch {
    // 存储失败按设计保持静默。
    }
}

/** 把不可信值收窄为折叠供应商 id 的集合。 */
export function parseCollapsed(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const ids = new Set<string>();
    for (const entry of value) {
        if (typeof entry === 'string' && entry !== '') ids.add(entry);
    }
    return [...ids];
}

/** 读取持久化的折叠供应商 id；缺失或不可用时读作空。 */
export function readStoredCollapse(storage: ClientStorage | undefined): string[] {
    if (storage === undefined) return [];
    let raw: string | null;
    try {
        raw = storage.getItem(COLLAPSE_STORAGE_KEY);
    }
    catch {
        return [];
    }
    if (raw === null) return [];
    try {
        return parseCollapsed(JSON.parse(raw));
    }
    catch {
        return [];
    }
}

/** 持久化折叠的供应商 id，静默吞掉存储失败。 */
export function writeStoredCollapse(storage: ClientStorage | undefined, collapsed: readonly string[]): void {
    if (storage === undefined) return;
    try {
        storage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify([...new Set(collapsed)].sort()));
    }
    catch {
    // 存储失败按设计保持静默。
    }
}

/** 把不可信值严格收窄为布尔开关值。 */
export function parseShowGithubLink(value: unknown): boolean | undefined {
    return typeof value === 'boolean' ? value : undefined;
}

/** 读取持久化的标题 GitHub 图标显隐；缺失、无效或存储抛错 ⇒ 默认显示。 */
export function readStoredShowGithubLink(storage: ClientStorage | undefined): boolean {
    if (storage === undefined) return DEFAULT_SHOW_GITHUB_LINK;
    let raw: string | null;
    try {
        raw = storage.getItem(SHOW_GITHUB_LINK_STORAGE_KEY);
    }
    catch {
        return DEFAULT_SHOW_GITHUB_LINK;
    }
    if (raw === null) return DEFAULT_SHOW_GITHUB_LINK;
    try {
        return parseShowGithubLink(JSON.parse(raw)) ?? DEFAULT_SHOW_GITHUB_LINK;
    }
    catch {
        return DEFAULT_SHOW_GITHUB_LINK;
    }
}

/** 持久化标题 GitHub 图标显隐，静默吞掉存储失败。 */
export function writeStoredShowGithubLink(storage: ClientStorage | undefined, show: boolean): void {
    if (storage === undefined) return;
    try {
        storage.setItem(SHOW_GITHUB_LINK_STORAGE_KEY, JSON.stringify(show));
    }
    catch {
        // 存储失败按设计保持静默。
    }
}

/** 标题 GitHub 图标偏好的可订阅快照源（供面板 `useSyncExternalStore` 与设置卡片 hook 共用）。 */
export interface ShowGithubLinkPreference {
    getSnapshot(): boolean;
    subscribe(listener: () => void): () => void;
    /** 切换图标显隐：立即更新内存、持久化并在值变化时通知全部订阅者。 */
    setShow(show: boolean): void;
    /** 从存储重新读取（供跨标签页 `storage` 事件同步外部修改）。 */
    refresh(): void;
}

/**
 * 创建标题 GitHub 图标显隐的共享偏好实例：会话分栏标题与插件设置卡片
 * 订阅同一个实例，因此设置开关一点击就能实时显隐标题图标，无需重挂载或保存表单。
 *
 * @param storage 持久化存储（隐私模式下可为 `undefined`，此时仅在内存生效）。
 * @param initial 初始值（缺省从 `storage` 读取）。
 * @returns 满足 `getSnapshot`/`subscribe` 契约的偏好源。
 */
export function createShowGithubLinkPreference(
    storage: ClientStorage | undefined,
    initial: boolean = readStoredShowGithubLink(storage),
): ShowGithubLinkPreference {
    let current = initial;
    const listeners = new Set<() => void>();
    const update = (next: boolean) => {
        if (next === current) return;
        current = next;
        for (const listener of listeners) listener();
    };
    return {
        getSnapshot: () => current,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        setShow(show) {
            writeStoredShowGithubLink(storage, show);
            update(show);
        },
        refresh() {
            update(readStoredShowGithubLink(storage));
        },
    };
}
