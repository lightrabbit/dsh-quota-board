/**
 * 公共契约（`PeriodicQuota` / `PoolQuota`）到 wire v1 `QuotaWindow` 的
 * **单一**边界投影与白名单重建。
 *
 * 适配器上报的是供应商事实上报的字段；进度条百分比与估算起点在这里统一
 * 计算：`unit → currency`、`periodMs → windowLengthMs`、`used/limit` 或
 * `remaining/limit` 推导 `usedPercent`、`resetAtMs - periodMs` 推导估算起点。
 * 缺失的事实一律省略，绝不补造 `remaining`、`resetAtMs` 或 `periodMs`。
 *
 * @module dsh-quota-board/core/projection
 */

import type {
    AdapterRead,
    PeriodicQuota,
    PricingRow,
    ProviderBadge,
    ProviderBadgeTable,
    RateMultiplier,
} from '../contract/index.js';
import { redactCredentialText } from './redaction.js';
import { clampPercent } from './shared.js';
import {
    FIELD_LIMITS,
    MAX_BADGE_TABLE_COLUMNS,
    MAX_BADGE_TABLE_ROWS,
    MAX_PROVIDER_BADGES,
    MAX_PROVIDER_WARNINGS,
    parsePricingRow,
    parseRateMultiplier,
    parseWindow,
} from './types.js';
import type { QuotaWindow } from './types.js';

/** 一次适配器读取经白名单重建后的投影结果。 */
export interface ProjectedAdapterRead {
    planName?: string;
    windows: QuotaWindow[];
    pricing?: PricingRow[];
    rateMultipliers?: RateMultiplier[];
    badges?: ProviderBadge[];
    warnings?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyText(value: unknown, limit: number, secret?: string): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    if (trimmed === '') return undefined;
    return redactCredentialText(trimmed, limit, secret);
}

type CheckedNumber = { readonly ok: true; readonly value: number | undefined } | { readonly ok: false };

function optionalNumber(
    value: unknown,
    check: (value: number) => boolean,
): CheckedNumber {
    if (value === undefined) return { ok: true, value: undefined };
    if (typeof value !== 'number' || !Number.isFinite(value) || !check(value)) return { ok: false };
    return { ok: true, value };
}

function isNonNegative(value: number): boolean {
    return value >= 0;
}

function isPositive(value: number): boolean {
    return value > 0;
}

function isPercent(value: number): boolean {
    return value >= 0 && value <= 100;
}

/**
 * 校验一个契约额度并投影成 wire v1 窗口。
 *
 * 返回值 `undefined` 表示该条目应被拒绝（结构非法、没有可读用量或字段
 * 非有限/越界）；调用方不得为其补造零值或时间戳。
 */
export function projectQuota(value: unknown, secret?: string): QuotaWindow | undefined {
    if (!isRecord(value)) return undefined;
    const id = nonEmptyText(value.id, FIELD_LIMITS.windowId, secret);
    const label = nonEmptyText(value.label, FIELD_LIMITS.windowLabel, secret);
    const kind = value.kind;
    if (id === undefined || label === undefined || (kind !== 'periodic' && kind !== 'pool')) return undefined;

    const used = optionalNumber(value.used, isNonNegative);
    const remaining = optionalNumber(value.remaining, isNonNegative);
    const limit = optionalNumber(value.limit, isNonNegative);
    const reportedPercent = optionalNumber(value.usedPercent, isPercent);
    if (!used.ok || !remaining.ok || !limit.ok || !reportedPercent.ok) return undefined;

    // 契约要求至少一个可读用量字段；否则拒绝条目而不是给出空洞窗口。
    if (used.value === undefined && remaining.value === undefined && reportedPercent.value === undefined) {
        return undefined;
    }

    let unit: string | undefined;
    if (value.unit !== undefined) {
        unit = nonEmptyText(value.unit, FIELD_LIMITS.currency, secret);
        if (unit === undefined) return undefined;
    }
    if (value.blocked !== undefined && typeof value.blocked !== 'boolean') return undefined;

    // 金额足够的来源优先按 used/limit 推导；否则才使用供应商上报的百分比。
    let usedPercent: number | undefined;
    if (limit.value !== undefined && limit.value > 0 && (used.value !== undefined || remaining.value !== undefined)) {
        const ratio = used.value !== undefined
            ? used.value / limit.value
            : (limit.value - (remaining.value as number)) / limit.value;
        usedPercent = clampPercent(ratio * 100);
    }
    else if (reportedPercent.value !== undefined) {
        usedPercent = reportedPercent.value;
    }

    const candidate: Record<string, unknown> = {
        id,
        label,
        kind: kind === 'periodic' ? 'rate' : 'balance',
        ...(usedPercent !== undefined ? { usedPercent } : {}),
        ...(used.value !== undefined ? { used: used.value } : {}),
        ...(remaining.value !== undefined ? { remaining: remaining.value } : {}),
        ...(limit.value !== undefined ? { limit: limit.value } : {}),
        ...(unit !== undefined ? { currency: unit } : {}),
        ...(value.blocked === true ? { blocked: true } : {}),
    };

    if (kind === 'periodic') {
        const period = optionalNumber((value as Partial<PeriodicQuota>).periodMs, isPositive);
        const resetAt = optionalNumber((value as Partial<PeriodicQuota>).resetAtMs, isPositive);
        const startAt = optionalNumber((value as Partial<PeriodicQuota>).windowStartMs, isPositive);
        if (!period.ok || !resetAt.ok || !startAt.ok) return undefined;
        if (period.value !== undefined) candidate.windowLengthMs = period.value;
        if (resetAt.value !== undefined) candidate.resetAtMs = resetAt.value;
        if (startAt.value !== undefined) {
            candidate.windowStartMs = startAt.value;
            candidate.startIsEstimate = false;
        }
        else if (resetAt.value !== undefined && period.value !== undefined) {
            candidate.windowStartMs = resetAt.value - period.value;
            candidate.startIsEstimate = true;
        }
    }

    return parseWindow(candidate);
}

function projectPricing(value: unknown, secret?: string): PricingRow | undefined {
    if (!isRecord(value)) return undefined;
    const model = nonEmptyText(value.model, FIELD_LIMITS.model, secret);
    const unit = nonEmptyText(value.unit, FIELD_LIMITS.unit, secret);
    if (model === undefined || unit === undefined) return undefined;
    const input = optionalNumber(value.inputPer1M, isNonNegative);
    const output = optionalNumber(value.outputPer1M, isNonNegative);
    const cacheRead = optionalNumber(value.cacheReadPer1M, isNonNegative);
    if (!input.ok || !output.ok || !cacheRead.ok || input.value === undefined || output.value === undefined) return undefined;
    let source: string | undefined;
    if (value.source !== undefined) {
        source = nonEmptyText(value.source, FIELD_LIMITS.source, secret);
        if (source === undefined) return undefined;
    }
    return parsePricingRow({
        model,
        inputPer1M: input.value,
        outputPer1M: output.value,
        ...(cacheRead.value !== undefined ? { cacheReadPer1M: cacheRead.value } : {}),
        unit,
        ...(source !== undefined ? { source } : {}),
    });
}

function projectMultiplier(value: unknown, secret?: string): RateMultiplier | undefined {
    if (!isRecord(value)) return undefined;
    const model = nonEmptyText(value.model, FIELD_LIMITS.model, secret);
    const rate = optionalNumber(value.rate, isNonNegative);
    if (model === undefined || !rate.ok || rate.value === undefined) return undefined;
    return parseRateMultiplier({ model, rate: rate.value });
}

function projectBadgeTable(value: unknown, secret?: string): ProviderBadgeTable | undefined {
    if (!isRecord(value)) return undefined;
    const rawColumns = value.columns;
    if (!Array.isArray(rawColumns) || rawColumns.length === 0) return undefined;
    const rawColumnCount = rawColumns.length;
    const columns: string[] = [];
    for (const entry of rawColumns.slice(0, MAX_BADGE_TABLE_COLUMNS)) {
        const column = nonEmptyText(entry, FIELD_LIMITS.badgeColumn, secret);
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
            row.push(redactCredentialText(cellValue.trim(), FIELD_LIMITS.badgeCell, secret));
        }
        if (valid) rows.push(row);
    }
    if (rows.length === 0) return undefined;
    const caption = value.caption === undefined
        ? undefined
        : nonEmptyText(value.caption, FIELD_LIMITS.badgeCaption, secret);
    return {
        ...(caption !== undefined ? { caption } : {}),
        columns,
        rows,
    };
}

function projectBadge(value: unknown, secret?: string): ProviderBadge | undefined {
    if (!isRecord(value)) return undefined;
    const id = nonEmptyText(value.id, FIELD_LIMITS.badgeId, secret);
    const text = nonEmptyText(value.text, FIELD_LIMITS.badgeText, secret);
    if (id === undefined || text === undefined) return undefined;
    let tooltip: string | undefined;
    if (value.tooltip !== undefined) {
        tooltip = nonEmptyText(value.tooltip, FIELD_LIMITS.badgeTooltip, secret);
        if (tooltip === undefined) return undefined;
    }
    const table = value.table === undefined ? undefined : projectBadgeTable(value.table, secret);
    return {
        id,
        text,
        ...(tooltip !== undefined ? { tooltip } : {}),
        ...(table !== undefined ? { table } : {}),
    };
}

function projectWarnings(value: unknown, secret?: string): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const warnings: string[] = [];
    for (const entry of value) {
        const warning = nonEmptyText(entry, FIELD_LIMITS.warning, secret);
        if (warning === undefined) continue;
        warnings.push(warning);
        if (warnings.length >= MAX_PROVIDER_WARNINGS) break;
    }
    return warnings.length > 0 ? warnings : undefined;
}

/**
 * 在 `AdapterRead` 进入快照前完成白名单重建、长度限制与脱敏。
 *
 * 非法条目被逐条丢弃；`quotas` 缺失/不是数组表示读取结果结构非法，直接
 * 抛出错误让宿主应用失败/stale 语义。空 `quotas` 是合法的“数据缺失”。
 */
export function projectAdapterRead(value: unknown, secret?: string): ProjectedAdapterRead {
    if (!isRecord(value)) throw new Error('适配器返回的结果格式无效');
    const rawQuotas = (value as Partial<AdapterRead>).quotas;
    if (!Array.isArray(rawQuotas)) throw new Error('适配器返回结果缺少 quotas 数组');

    const windows: QuotaWindow[] = [];
    const seenQuotaIds = new Set<string>();
    for (const entry of rawQuotas) {
        const window = projectQuota(entry, secret);
        if (window === undefined) continue;
        if (seenQuotaIds.has(window.id)) continue;
        seenQuotaIds.add(window.id);
        windows.push(window);
    }

    const planName = nonEmptyText(value.planName, FIELD_LIMITS.planName, secret);
    const pricing: PricingRow[] = [];
    if (Array.isArray(value.pricing)) {
        for (const entry of value.pricing) {
            const row = projectPricing(entry, secret);
            if (row !== undefined) pricing.push(row);
        }
    }
    const rateMultipliers: RateMultiplier[] = [];
    if (Array.isArray(value.rateMultipliers)) {
        for (const entry of value.rateMultipliers) {
            const row = projectMultiplier(entry, secret);
            if (row !== undefined) rateMultipliers.push(row);
        }
    }
    const badges: ProviderBadge[] = [];
    if (Array.isArray(value.badges)) {
        const seenBadgeIds = new Set<string>();
        for (const entry of value.badges) {
            const badge = projectBadge(entry, secret);
            if (badge === undefined || seenBadgeIds.has(badge.id)) continue;
            seenBadgeIds.add(badge.id);
            badges.push(badge);
            if (badges.length >= MAX_PROVIDER_BADGES) break;
        }
    }
    const warnings = projectWarnings(value.warnings, secret);

    return {
        ...(planName !== undefined ? { planName } : {}),
        windows,
        ...(pricing.length > 0 ? { pricing } : {}),
        ...(rateMultipliers.length > 0 ? { rateMultipliers } : {}),
        ...(badges.length > 0 ? { badges } : {}),
        ...(warnings !== undefined ? { warnings } : {}),
    };
}
