/**
 * `query_model_quota` 的 Web 工具卡 meta 投影。
 *
 * `presentationMeta` 与 `renderToolText` 读取同一份 {@link ToolValue}，
 * 但卡片是另一条跨 wire 的持久化通道，因此这里单独做一层有界投影：
 * 每个字符串再过一遍脱敏与长度上限，数组截断并记录 `shown/total`，
 * 最终整份 JSON 超过字节上限时返回 `{ v, omitted: true }` 标记
 * （不能返回 `undefined`：宿主投影管线的 JSON 快照会拒绝 undefined）。
 *
 * @module dsh-quota-board/core/tool-card
 */

import { redactCredentialText, sanitizeError } from './redaction.js';
import { FIELD_LIMITS } from './types.js';
import type { PricingRow } from './types.js';
import {
    TOOL_CARD_MAX_BADGES,
    TOOL_CARD_MAX_BADGE_COLUMNS,
    TOOL_CARD_MAX_BADGE_ROWS,
    TOOL_CARD_MAX_META_BYTES,
    TOOL_CARD_MAX_MULTIPLIERS,
    TOOL_CARD_MAX_PRICING,
    TOOL_CARD_MAX_PROVIDERS,
    TOOL_CARD_MAX_WARNINGS,
    TOOL_CARD_MAX_WINDOWS,
    TOOL_CARD_META_VERSION,
} from './tool-card-meta.js';
import type {
    ToolCardBadge,
    ToolCardBadgeTable,
    ToolCardMeta,
    ToolCardMetaValue,
    ToolCardMultiplier,
    ToolCardOmittedMeta,
    ToolCardPricingRow,
    ToolCardProvider,
    ToolCardTruncation,
    ToolCardWindow,
} from './tool-card-meta.js';
import type { ToolBadge, ToolProvider, ToolValue, ToolWindow } from './format.js';

/** 投影内部遇到不可信形状时的信号：整份 meta 退回省略标记。 */
class InvalidToolCardProjection extends Error {}

function invalidCard(): never {
    throw new InvalidToolCardProjection('工具卡投影形状不合法');
}

/** 省略标记：Client 见到它会回退原始输入/输出文本。 */
function omittedMeta(): ToolCardOmittedMeta {
    return { v: TOOL_CARD_META_VERSION, omitted: true };
}

/** 脱敏 + 长度上限；与 `parseWindow` 等边界处理一致。 */
function cleanText(value: string, limit: number): string {
    if (typeof value !== 'string') invalidCard();
    return redactCredentialText(value, limit);
}

function optionalText(value: string | undefined, limit: number): string | undefined {
    if (value === undefined) return undefined;
    return cleanText(value, limit);
}

/** 归一化一个必填有限数（把 -0 收成 0；JSON 快照拒绝 -0）。 */
function requiredFinite(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value)) invalidCard();
    return Object.is(value, -0) ? 0 : value;
}

/** 归一化一个可选有限数；非有限值直接丢弃。 */
function optionalFinite(value: number | undefined): number | undefined {
    if (value === undefined || !Number.isFinite(value)) return undefined;
    return Object.is(value, -0) ? 0 : value;
}

/**
 * 计算工具卡这一层实际展示的截断信息。
 *
 * `shown` 永远取 meta 实际保留的条数；`total` 优先取上游投影记录的真实总数，
 * 否则退回源数组长度。只有真的少了才产生标记。
 */
function truncationFor(value: { shown: number; total: number } | undefined, shown: number, fallbackTotal: number): ToolCardTruncation | undefined {
    const total = value === undefined ? fallbackTotal : requiredFinite(value.total);
    if (shown >= total) return undefined;
    return { shown, total };
}

function projectWindow(window: ToolWindow): ToolCardWindow {
    if (typeof window !== 'object' || window === null) invalidCard();
    const kind = window.kind === 'rate' || window.kind === 'balance' ? window.kind : invalidCard();
    const usedPercent = optionalFinite(window.usedPercent);
    const remaining = optionalFinite(window.remaining);
    const limit = optionalFinite(window.limit);
    const currency = optionalText(window.currency, FIELD_LIMITS.currency);
    const resetAtMs = optionalFinite(window.resetAtMs);
    const windowLengthMs = optionalFinite(window.windowLengthMs);
    const windowStartMs = optionalFinite(window.windowStartMs);
    const pace = optionalFinite(window.pace);
    const paceUsedPercent = optionalFinite(window.paceUsedPercent);
    const paceRemainingPercent = optionalFinite(window.paceRemainingPercent);
    const resetInMs = optionalFinite(window.resetInMs);
    return {
        id: cleanText(window.id, FIELD_LIMITS.windowId),
        label: cleanText(window.label, FIELD_LIMITS.windowLabel),
        kind,
        ...(usedPercent !== undefined ? { usedPercent } : {}),
        ...(remaining !== undefined ? { remaining } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(currency !== undefined ? { currency } : {}),
        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
        ...(windowLengthMs !== undefined ? { windowLengthMs } : {}),
        ...(windowStartMs !== undefined ? { windowStartMs } : {}),
        ...(window.startIsEstimate !== undefined ? { startIsEstimate: window.startIsEstimate === true } : {}),
        ...(pace !== undefined ? { pace } : {}),
        ...(window.overPace !== undefined ? { overPace: window.overPace === true } : {}),
        ...(paceUsedPercent !== undefined ? { paceUsedPercent } : {}),
        ...(paceRemainingPercent !== undefined ? { paceRemainingPercent } : {}),
        ...(resetInMs !== undefined ? { resetInMs } : {}),
    };
}

function projectPricingRow(row: PricingRow): ToolCardPricingRow {
    if (typeof row !== 'object' || row === null) invalidCard();
    const cacheReadPer1M = optionalFinite(row.cacheReadPer1M);
    const source = optionalText(row.source, FIELD_LIMITS.source);
    return {
        model: cleanText(row.model, FIELD_LIMITS.model),
        inputPer1M: requiredFinite(row.inputPer1M),
        outputPer1M: requiredFinite(row.outputPer1M),
        ...(cacheReadPer1M !== undefined ? { cacheReadPer1M } : {}),
        unit: cleanText(row.unit, FIELD_LIMITS.unit),
        ...(source !== undefined ? { source } : {}),
    };
}

function projectMultiplier(row: { model: string; rate: number }): ToolCardMultiplier {
    if (typeof row !== 'object' || row === null) invalidCard();
    return {
        model: cleanText(row.model, FIELD_LIMITS.model),
        rate: requiredFinite(row.rate),
    };
}

function projectBadgeTable(table: ToolBadge['table']): ToolCardBadgeTable | undefined {
    if (table === undefined) return undefined;
    const columns = (Array.isArray(table.columns) ? table.columns : [])
        .slice(0, TOOL_CARD_MAX_BADGE_COLUMNS)
        .map(column => cleanText(String(column), FIELD_LIMITS.badgeColumn));
    const rows = (Array.isArray(table.rows) ? table.rows : [])
        .slice(0, TOOL_CARD_MAX_BADGE_ROWS)
        .map(row => (Array.isArray(row) ? row : [])
            .slice(0, TOOL_CARD_MAX_BADGE_COLUMNS)
            .map(cell => cleanText(String(cell), FIELD_LIMITS.badgeCell)));
    const caption = optionalText(table.caption, FIELD_LIMITS.badgeCaption);
    return {
        ...(caption !== undefined ? { caption } : {}),
        columns,
        rows,
    };
}

function projectBadge(badge: ToolBadge): ToolCardBadge {
    if (typeof badge !== 'object' || badge === null) invalidCard();
    const tooltip = optionalText(badge.tooltip, FIELD_LIMITS.badgeTooltip);
    const table = projectBadgeTable(badge.table);
    return {
        id: cleanText(String(badge.id ?? ''), FIELD_LIMITS.badgeId),
        text: cleanText(String(badge.text ?? ''), FIELD_LIMITS.badgeText),
        ...(tooltip !== undefined ? { tooltip } : {}),
        ...(table !== undefined ? { table } : {}),
    };
}

function projectProvider(provider: ToolProvider): ToolCardProvider {
    if (typeof provider !== 'object' || provider === null) invalidCard();
    const status = provider.status === 'ok' || provider.status === 'error' || provider.status === 'no-api' || provider.status === 'no-credential'
        ? provider.status
        : invalidCard();
    const sourceWindows = Array.isArray(provider.windows) ? provider.windows : invalidCard();
    const windowsShown = sourceWindows.slice(0, TOOL_CARD_MAX_WINDOWS).map(projectWindow);
    const windowsTruncated = truncationFor(provider.windowsTruncated, windowsShown.length, sourceWindows.length);
    const sourceBadges = Array.isArray(provider.badges) ? provider.badges : [];
    const badgesShown = sourceBadges.slice(0, TOOL_CARD_MAX_BADGES).map(projectBadge);
    const badgesTruncated = truncationFor(undefined, badgesShown.length, sourceBadges.length);
    const sourceWarnings = Array.isArray(provider.warnings) ? provider.warnings : [];
    const warningSlice = sourceWarnings.slice(0, TOOL_CARD_MAX_WARNINGS);
    const warningsShown = warningSlice
        .map(warning => cleanText(String(warning), FIELD_LIMITS.warning))
        .filter(warning => warning !== '');
    const warningsTruncated = truncationFor(undefined, warningSlice.length, sourceWarnings.length);
    const sourcePricing = Array.isArray(provider.pricing) ? provider.pricing : [];
    const pricingShown = sourcePricing.slice(0, TOOL_CARD_MAX_PRICING).map(projectPricingRow);
    const pricingTruncated = truncationFor(provider.pricingTruncated, pricingShown.length, sourcePricing.length);
    const sourceMultipliers = Array.isArray(provider.rateMultipliers) ? provider.rateMultipliers : [];
    const multipliersShown = sourceMultipliers.slice(0, TOOL_CARD_MAX_MULTIPLIERS).map(projectMultiplier);
    const multipliersTruncated = truncationFor(undefined, multipliersShown.length, sourceMultipliers.length);
    const credentialKind = optionalText(provider.credentialKind, FIELD_LIMITS.providerId);
    const planName = optionalText(provider.planName, FIELD_LIMITS.planName);
    if (provider.error !== undefined && typeof provider.error !== 'string') invalidCard();
    const error = provider.error === undefined ? undefined : sanitizeError(provider.error);
    return {
        providerId: cleanText(String(provider.providerId ?? ''), FIELD_LIMITS.providerId),
        displayName: cleanText(String(provider.displayName ?? provider.providerId ?? ''), FIELD_LIMITS.displayName),
        status,
        ...(credentialKind !== undefined ? { credentialKind } : {}),
        ...(planName !== undefined ? { planName } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(warningsShown.length > 0 ? { warnings: warningsShown } : {}),
        ...(warningsTruncated !== undefined ? { warningsTruncated } : {}),
        ...(badgesShown.length > 0 ? { badges: badgesShown } : {}),
        ...(badgesTruncated !== undefined ? { badgesTruncated } : {}),
        windows: windowsShown,
        ...(windowsTruncated !== undefined ? { windowsTruncated } : {}),
        ...(pricingShown.length > 0 ? { pricing: pricingShown } : {}),
        ...(pricingTruncated !== undefined ? { pricingTruncated } : {}),
        ...(multipliersShown.length > 0 ? { rateMultipliers: multipliersShown } : {}),
        ...(multipliersTruncated !== undefined ? { rateMultipliersTruncated: multipliersTruncated } : {}),
    };
}

function projectMeta(value: ToolValue): ToolCardMeta {
    if (typeof value !== 'object' || value === null) invalidCard();
    const generatedAtMs = requiredFinite(value.generatedAtMs);
    const totalProviders = requiredFinite(value.totalProviders);
    const sourceProviders = Array.isArray(value.providers) ? value.providers : invalidCard();
    const providers = sourceProviders.slice(0, TOOL_CARD_MAX_PROVIDERS).map(projectProvider);
    const providersTruncated = truncationFor(value.providersTruncated, providers.length, totalProviders);
    if (value.requestedProvider !== undefined && typeof value.requestedProvider !== 'string') invalidCard();
    const requested = value.requestedProvider === undefined
        ? undefined
        : cleanText(value.requestedProvider.trim(), FIELD_LIMITS.providerId);
    const hiddenProviders = optionalFinite(value.hiddenProviders);
    const meta: ToolCardMeta = {
        v: TOOL_CARD_META_VERSION,
        generatedAtMs,
        totalProviders,
        providers,
        ...(providersTruncated !== undefined ? { providersTruncated } : {}),
        ...(requested !== undefined && requested !== '' ? { requestedProvider: requested } : {}),
        requestedMatched: totalProviders > 0,
        ...(hiddenProviders !== undefined && hiddenProviders > 0 ? { hiddenProviders } : {}),
        ...(value.pricingOmitted === true ? { pricingOmitted: true } : {}),
    };
    return meta;
}

/**
 * 把一份工具值投影为 Web 工具卡 meta。
 *
 * @param value `buildToolValue` 产出的规范工具值。
 * @returns 版本化 meta；形状异常或序列化后超过字节上限时返回省略标记。
 */
export function projectToolCardMeta(value: ToolValue): ToolCardMetaValue {
    try {
        const meta = projectMeta(value);
        const json = JSON.stringify(meta);
        if (typeof json !== 'string') return omittedMeta();
        const bytes = new TextEncoder().encode(json).length;
        if (bytes > TOOL_CARD_MAX_META_BYTES) return omittedMeta();
        return meta;
    }
    catch (error) {
        if (error instanceof InvalidToolCardProjection) return omittedMeta();
        throw error;
    }
}
