/**
 * Host 探测层、agent 工具与 Client 面板共用的 wire 数据契约
 * （docs/DESIGN.md §3）。
 *
 * 百分比一律是*已用*百分比（100 = 已用尽），与 OpenChamber
 * 用量行的已用口径一致。
 * 余额型窗口携带金额，从不携带百分比。
 *
 * @module dsh-quota-board/core/types
 */

import type { PricingRow, ProviderBadge, ProviderBadgeTable, RateMultiplier } from '../contract/index.js';
import { redactCredentialText } from './redaction.js';

export type { PricingRow, ProviderBadge, ProviderBadgeTable, RateMultiplier } from '../contract/index.js';

/** 供应商行当前的状态。 */
export type QuotaStatus = 'ok' | 'error' | 'no-api' | 'no-credential';

/** 供应商凭据来自哪里。只有类型跨 wire 传递。 */
export type CredentialKind = 'api-key' | 'env' | 'oauth' | 'none';

/**
 * 跨越快照/工具边界文本的逐字段字符数上限。
 *
 * 这些字段全部由供应商控制（显示名、模型 id、报错行），
 * 单个畸形值不得撑爆持久化文档或 agent 上下文，
 * 所以解析器在边界处截断，
 * 而不是盲目信任来源。
 */
export const FIELD_LIMITS = Object.freeze({
    providerId: 64,
    displayName: 80,
    planName: 60,
    windowId: 64,
    windowLabel: 80,
    currency: 16,
    error: 200,
    warning: 200,
    model: 96,
    unit: 16,
    source: 24,
    badgeId: 64,
    badgeText: 32,
    badgeTooltip: 800,
    badgeCaption: 80,
    badgeColumn: 24,
    badgeCell: 32,
});

/** 每供应商行保留的脱敏后告警数上限。 */
export const MAX_PROVIDER_WARNINGS = 8;
/** 每供应商行保留的脱敏后徽标数上限。 */
export const MAX_PROVIDER_BADGES = 8;
/** 单个徽标表格保留的列数上限。 */
export const MAX_BADGE_TABLE_COLUMNS = 6;
/** 单个徽标表格保留的行数上限。 */
export const MAX_BADGE_TABLE_ROWS = 8;

/** 两种额度窗口结构共用的字段。 */
export interface QuotaWindowBase {
    /** 稳定的键：`5h`、`week`、`month`、`balance` 或供应商自定义 id。 */
    id: string;
    /** 给人看的标签；Client 认识该 id 时会做本地化。 */
    label: string;
    /** 已用百分比 0..100。100 表示已用尽。 */
    usedPercent?: number;
    /** 供应商上报的原始已用量（与 `limit` 同单位）。 */
    used?: number;
    /** 上述金额对应的账户/窗口上限。 */
    limit?: number;
    /** `used`/`remaining`/`limit` 的货币或单位（`CNY`、`USD`、`credits` 等）。 */
    currency?: string;
    /** 供应商上报该窗口已用尽/被封锁。 */
    blocked?: boolean;
}

/**
 * 周期性限额窗口：带周期重置的额度，
 * 以及（若已知）配速线。
 */
export interface RateQuotaWindow extends QuotaWindowBase {
    /** 固定取值 'rate'：限额窗口，绘制进度条。 */
    kind: 'rate';
    /** 剩余金额（供应商上报时才有，例如显式的金额维度）。 */
    remaining?: number;
    /** 窗口起点的毫秒时间戳；仅供应商明确上报起点时存在（精确而非估算）。 */
    windowStartMs?: number;
    /** `windowStartMs` 由 `resetAtMs - windowLengthMs` 推得时为 true。 */
    startIsEstimate?: boolean;
    /** 重置时刻（下一个窗口边界）。 */
    resetAtMs?: number;
    /** 权威窗口长度，保留原始毫秒数（绝不只存一个键）。 */
    windowLengthMs?: number;
}

/**
 * 非周期的余额/池窗口（资金与积分只是单位差异）：没有重置/周期语义，
 * 也从不画配速线。`remaining` 是可选的，因为降级的数据源
 * 可能只上报百分比。
 */
export interface BalanceQuotaWindow extends QuotaWindowBase {
    /** 固定取值 'balance'：余额/积分窗口，显示金额（可带百分比）而不画进度条。 */
    kind: 'balance';
    /** 剩余金额；数据源只给出百分比时省略。 */
    remaining?: number;
}

/**
 * 单个供应商的一个额度窗口。
 *
 * 判别联合显式记录了两种结构语义：周期性 `rate` 窗口携带周期字段，
 * 非周期的 `balance`/池行只携带可选的 `remaining`。
 * wire 版本保持 1。
 */
export type QuotaWindow = RateQuotaWindow | BalanceQuotaWindow;

/** 快照中的单个供应商行。 */
export interface ProviderQuota {
    providerId: string;
    displayName: string;
    planName?: string;
    status: QuotaStatus;
    /** 脱敏后的失败摘要；绝不含凭据值。 */
    error?: string;
    /** 只记录支撑本次探测的凭据类型。 */
    credentialKind?: CredentialKind;
    windows: QuotaWindow[];
    pricing?: PricingRow[];
    rateMultipliers?: RateMultiplier[];
    /** 适配器决定的紧凑纯文本徽标（如峰谷）。 */
    badges?: ProviderBadge[];
    /** 适配器读取产生的脱敏后非致命诊断信息。 */
    warnings?: string[];
    fetchedAtMs: number;
}

/** 整块看板，持久化后经插件的 JSON 路由对外提供。 */
export interface QuotaSnapshot {
    version: 1;
    generatedAtMs: number;
    providers: ProviderQuota[];
}

/** 创建一个空快照。 */
export function emptySnapshot(nowMs: number = Date.now()): QuotaSnapshot {
    return { version: 1, generatedAtMs: nowMs, providers: [] };
}

/** 把供应商提供的字符串截断到某个字段上限。 */
export function clampText(value: string, limit: number): string {
    return value.length <= limit ? value : value.slice(0, limit);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function finiteText(value: unknown, limit: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : clampText(trimmed, limit);
}

/** 去除首尾空白、对凭据形状的文本脱敏，并钳到字段上限。 */
function cleanText(value: unknown, limit: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    if (trimmed === '') return undefined;
    return redactCredentialText(trimmed, limit);
}

/** 经 wire 白名单重建单个供应商徽标。 */
export function parseBadge(value: unknown): ProviderBadge | undefined {
    if (!isRecord(value)) return undefined;
    const id = cleanText(value.id, FIELD_LIMITS.badgeId);
    const text = cleanText(value.text, FIELD_LIMITS.badgeText);
    if (id === undefined || text === undefined) return undefined;
    const tooltip = cleanText(value.tooltip, FIELD_LIMITS.badgeTooltip);
    const table = parseBadgeTable(value.table);
    return {
        id,
        text,
        ...(tooltip !== undefined ? { tooltip } : {}),
        ...(table !== undefined ? { table } : {}),
    };
}

/**
 * 经 wire 白名单重建单个徽标表格。
 *
 * 结构非法（无列/无有效行/列标题非纯文本）→ undefined；超长/超列的标题和单元格
 * 被截断，超出的列/行被丢弃，行长度不匹配或含非字符串单元格的整行被丢弃。
 */
export function parseBadgeTable(value: unknown): ProviderBadgeTable | undefined {
    if (!isRecord(value)) return undefined;
    const rawColumns = value.columns;
    if (!Array.isArray(rawColumns) || rawColumns.length === 0) return undefined;
    const rawColumnCount = rawColumns.length;
    const columns: string[] = [];
    for (const entry of rawColumns.slice(0, MAX_BADGE_TABLE_COLUMNS)) {
        const column = cleanText(entry, FIELD_LIMITS.badgeColumn);
        if (column === undefined) return undefined;
        columns.push(column);
    }
    const rawRows = value.rows;
    if (!Array.isArray(rawRows)) return undefined;
    const rows: string[][] = [];
    for (const entry of rawRows) {
        if (rows.length >= MAX_BADGE_TABLE_ROWS) break;
        if (!Array.isArray(entry) || entry.length !== rawColumnCount) continue;
        const row: string[] = [];
        let valid = true;
        for (const cellValue of entry.slice(0, columns.length)) {
            if (typeof cellValue !== 'string') {
                valid = false;
                break;
            }
            row.push(redactCredentialText(cellValue.trim(), FIELD_LIMITS.badgeCell));
        }
        if (valid) rows.push(row);
    }
    if (rows.length === 0) return undefined;
    const caption = value.caption === undefined
        ? undefined
        : cleanText(value.caption, FIELD_LIMITS.badgeCaption);
    return {
        ...(caption !== undefined ? { caption } : {}),
        columns,
        rows,
    };
}

const QUOTA_STATUSES: ReadonlySet<string> = new Set(['ok', 'error', 'no-api', 'no-credential']);
const CREDENTIAL_KINDS: ReadonlySet<string> = new Set(['api-key', 'env', 'oauth', 'none']);

/**
 * 从可信形状的来源重建单个窗口。
 *
 * 要点恰在于白名单式重建（而非展开）：
 * 未知字段——包括携带密钥的字段——
 * 都无法存活进入快照、HTTP 响应或工具输出。
 */
export function parseWindow(value: unknown): QuotaWindow | undefined {
    if (!isRecord(value)) return undefined;
    const id = finiteText(value.id, FIELD_LIMITS.windowId);
    const kind = value.kind === 'rate' || value.kind === 'balance' ? value.kind : undefined;
    if (id === undefined || kind === undefined) return undefined;
    const label = finiteText(value.label, FIELD_LIMITS.windowLabel) ?? id;
    const usedPercent = finiteNumber(value.usedPercent);
    const used = finiteNumber(value.used);
    const limit = finiteNumber(value.limit);
    const currency = finiteText(value.currency, FIELD_LIMITS.currency);
    const base: QuotaWindowBase = {
        id,
        label,
        ...(usedPercent !== undefined ? { usedPercent: Math.max(0, Math.min(100, usedPercent)) } : {}),
        ...(used !== undefined ? { used } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(currency !== undefined ? { currency } : {}),
        ...(value.blocked === true ? { blocked: true } : {}),
    };
    if (kind === 'rate') {
        const remaining = finiteNumber(value.remaining);
        const resetAtMs = finiteNumber(value.resetAtMs);
        const windowLengthMs = finiteNumber(value.windowLengthMs);
        const windowStartMs = finiteNumber(value.windowStartMs);
        return {
            ...base,
            kind: 'rate',
            ...(remaining !== undefined ? { remaining } : {}),
            ...(windowStartMs !== undefined ? { windowStartMs } : {}),
            ...(typeof value.startIsEstimate === 'boolean' ? { startIsEstimate: value.startIsEstimate } : {}),
            ...(resetAtMs !== undefined ? { resetAtMs } : {}),
            ...(windowLengthMs !== undefined ? { windowLengthMs } : {}),
        };
    }
    const remaining = finiteNumber(value.remaining);
    return {
        ...base,
        kind: 'balance',
        ...(remaining !== undefined ? { remaining } : {}),
    };
}

/** 重建单条价格行；缺模型名或两个价格任意的行会被丢弃。 */
export function parsePricingRow(value: unknown): PricingRow | undefined {
    if (!isRecord(value)) return undefined;
    const model = finiteText(value.model, FIELD_LIMITS.model);
    const inputPer1M = finiteNumber(value.inputPer1M);
    const outputPer1M = finiteNumber(value.outputPer1M);
    if (model === undefined || inputPer1M === undefined || outputPer1M === undefined) return undefined;
    const cacheReadPer1M = finiteNumber(value.cacheReadPer1M);
    const unit = finiteText(value.unit, FIELD_LIMITS.unit) ?? 'USD';
    const source = finiteText(value.source, FIELD_LIMITS.source);
    return {
        model,
        inputPer1M,
        outputPer1M,
        ...(cacheReadPer1M !== undefined ? { cacheReadPer1M } : {}),
        unit,
        ...(source !== undefined ? { source } : {}),
    };
}

/** 重建单条计费倍率行。 */
export function parseRateMultiplier(value: unknown): RateMultiplier | undefined {
    if (!isRecord(value)) return undefined;
    const model = finiteText(value.model, FIELD_LIMITS.model);
    const rate = finiteNumber(value.rate);
    if (model === undefined || rate === undefined || rate < 0) return undefined;
    return { model, rate };
}

/**
 * 重建单个供应商行。
 *
 * 非法行会被整体丢弃，绝不部分信任：`providerId`、`status` 与
 * `windows` 数组是必填项，因此 Client 可以放心使用
 * `provider.windows.slice(...)`，无需自己再加守护。
 */
export function parseProviderRow(value: unknown): ProviderQuota | undefined {
    if (!isRecord(value)) return undefined;
    const providerId = finiteText(value.providerId, FIELD_LIMITS.providerId);
    const displayName = finiteText(value.displayName, FIELD_LIMITS.displayName);
    const status = typeof value.status === 'string' && QUOTA_STATUSES.has(value.status)
        ? value.status as QuotaStatus
        : undefined;
    if (providerId === undefined || status === undefined || !Array.isArray(value.windows)) return undefined;
    const windows: QuotaWindow[] = [];
    for (const entry of value.windows) {
        const window = parseWindow(entry);
        if (window !== undefined) windows.push(window);
    }
    const pricing: PricingRow[] = [];
    if (Array.isArray(value.pricing)) {
        for (const entry of value.pricing) {
            const row = parsePricingRow(entry);
            if (row !== undefined) pricing.push(row);
        }
    }
    const rateMultipliers: RateMultiplier[] = [];
    if (Array.isArray(value.rateMultipliers)) {
        for (const entry of value.rateMultipliers) {
            const row = parseRateMultiplier(entry);
            if (row !== undefined) rateMultipliers.push(row);
        }
    }
    const badges: ProviderBadge[] = [];
    if (Array.isArray(value.badges)) {
        const seenBadgeIds = new Set<string>();
        for (const entry of value.badges) {
            const badge = parseBadge(entry);
            if (badge === undefined || seenBadgeIds.has(badge.id)) continue;
            seenBadgeIds.add(badge.id);
            badges.push(badge);
            if (badges.length >= MAX_PROVIDER_BADGES) break;
        }
    }
    const warnings: string[] = [];
    if (Array.isArray(value.warnings)) {
        for (const entry of value.warnings) {
            const warning = cleanText(entry, FIELD_LIMITS.warning);
            if (warning === undefined) continue;
            warnings.push(warning);
            if (warnings.length >= MAX_PROVIDER_WARNINGS) break;
        }
    }
    const planName = finiteText(value.planName, FIELD_LIMITS.planName);
    const error = finiteText(value.error, FIELD_LIMITS.error);
    const credentialKind = typeof value.credentialKind === 'string' && CREDENTIAL_KINDS.has(value.credentialKind)
        ? value.credentialKind as CredentialKind
        : undefined;
    const fetchedAtMs = finiteNumber(value.fetchedAtMs);
    return {
        providerId,
        displayName: displayName ?? providerId,
        ...(planName !== undefined ? { planName } : {}),
        status,
        ...(error !== undefined ? { error } : {}),
        ...(credentialKind !== undefined ? { credentialKind } : {}),
        windows,
        ...(pricing.length > 0 ? { pricing } : {}),
        // 看总数而非 `!== undefined`：空列表与不存在等价（且本版本
        // 根本没有生产者——见 `RateMultiplier`）。
        ...(rateMultipliers.length > 0 ? { rateMultipliers } : {}),
        ...(badges.length > 0 ? { badges } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
        fetchedAtMs: fetchedAtMs ?? 0,
    };
}

/**
 * 把未知 JSON 收窄为快照。
 *
 * 包络必须是版本 1，且带有限时间戳与供应商数组；
 * 随后逐个供应商按字段重建，非法行被丢弃。
 * 这是 wire 两侧的校验器：Host 半用它校验自己的持久化文件，
 * Client 半用它校验 Host 半的响应，
 * 因此损坏的文档永远到不了渲染器（评审 K6 / G7）。
 */
export function parseSnapshot(value: unknown): QuotaSnapshot | undefined {
    if (!isRecord(value)) return undefined;
    if (value.version !== 1) return undefined;
    const generatedAtMs = finiteNumber(value.generatedAtMs);
    if (generatedAtMs === undefined || !Array.isArray(value.providers)) return undefined;
    const providers: ProviderQuota[] = [];
    for (const entry of value.providers) {
        const row = parseProviderRow(entry);
        if (row !== undefined) providers.push(row);
    }
    return { version: 1, generatedAtMs, providers };
}
