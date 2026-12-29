/**
 * `query_model_quota` Web 工具卡的结构化 meta 契约与运行时校验。
 *
 * 本模块只放类型、上限常量与白名单式解析，不依赖任何宿主服务：
 * Host 的 `presentationMeta` 投影按这些类型产出 meta，
 * Client 用 {@link parseToolCardMeta} 校验后再渲染，坏数据自动回退原始文本。
 *
 * 版本化：`v` 不匹配或形状不合法一律视为无 meta（不猜测、不兼容旧形状）。
 *
 * @module dsh-quota-board/core/tool-card-meta
 */

/** 工具卡 meta 的当前版本。 */
export const TOOL_CARD_META_VERSION = 1;

/** 工具卡最多展示的供应商数。 */
export const TOOL_CARD_MAX_PROVIDERS = 12;
/** 工具卡每供应商最多展示的窗口数。 */
export const TOOL_CARD_MAX_WINDOWS = 8;
/** 工具卡每供应商最多展示的价格行数。 */
export const TOOL_CARD_MAX_PRICING = 10;
/** 工具卡每供应商最多展示的倍率行数。 */
export const TOOL_CARD_MAX_MULTIPLIERS = 20;
/** 工具卡每供应商最多展示的徽标数。 */
export const TOOL_CARD_MAX_BADGES = 4;
/** 工具卡每供应商最多展示的告警数。 */
export const TOOL_CARD_MAX_WARNINGS = 8;
/** 工具卡徽标表格最多保留的列数。 */
export const TOOL_CARD_MAX_BADGE_COLUMNS = 6;
/** 工具卡徽标表格最多保留的行数。 */
export const TOOL_CARD_MAX_BADGE_ROWS = 8;
/**
 * 工具卡 meta 的 UTF-8 字节上限。
 *
 * 超过上限时投影返回 `{ v, omitted: true }`，Client 回退到原始输入/输出文本；
 * 工具输出本身仍然成功，不会因为卡片展示而失败。
 */
export const TOOL_CARD_MAX_META_BYTES = 32_768;

/** 展示截断：实际展示数 / 真实总数。 */
export type ToolCardTruncation = {
    shown: number;
    total: number;
};

/** 工具卡上的单个额度窗口。 */
export type ToolCardWindow = {
    id: string;
    label: string;
    kind: 'rate' | 'balance';
    usedPercent?: number;
    remaining?: number;
    limit?: number;
    currency?: string;
    resetAtMs?: number;
    windowLengthMs?: number;
    windowStartMs?: number;
    startIsEstimate?: boolean;
    pace?: number;
    overPace?: boolean;
    paceUsedPercent?: number;
    paceRemainingPercent?: number;
    resetInMs?: number;
};

/** 工具卡上的一行模型价格。 */
export type ToolCardPricingRow = {
    model: string;
    inputPer1M: number;
    outputPer1M: number;
    cacheReadPer1M?: number;
    unit: string;
    source?: string;
};

/** 工具卡上的一行计费倍率。 */
export type ToolCardMultiplier = {
    model: string;
    rate: number;
};

/** 工具卡徽标内的小表格。 */
export type ToolCardBadgeTable = {
    caption?: string;
    columns: string[];
    rows: string[][];
};

/** 工具卡上的一个徽标。 */
export type ToolCardBadge = {
    id: string;
    text: string;
    tooltip?: string;
    table?: ToolCardBadgeTable;
};

/** 工具卡上的单个供应商块。 */
export type ToolCardProvider = {
    providerId: string;
    displayName: string;
    status: 'ok' | 'error' | 'no-api' | 'no-credential';
    credentialKind?: string;
    planName?: string;
    error?: string;
    warnings?: string[];
    warningsTruncated?: ToolCardTruncation;
    badges?: ToolCardBadge[];
    badgesTruncated?: ToolCardTruncation;
    windows: ToolCardWindow[];
    windowsTruncated?: ToolCardTruncation;
    pricing?: ToolCardPricingRow[];
    pricingTruncated?: ToolCardTruncation;
    rateMultipliers?: ToolCardMultiplier[];
    rateMultipliersTruncated?: ToolCardTruncation;
};

/** 工具卡的结构化 meta。 */
export type ToolCardMeta = {
    v: typeof TOOL_CARD_META_VERSION;
    generatedAtMs: number;
    totalProviders: number;
    providers: ToolCardProvider[];
    providersTruncated?: ToolCardTruncation;
    /** 调用方点名的供应商（若有）。 */
    requestedProvider?: string;
    /** 点名查询是否命中（未点名时按 `totalProviders > 0` 取值）。 */
    requestedMatched: boolean;
    /** 被默认视图隐藏的未配置供应商数（若有）。 */
    hiddenProviders?: number;
    /** 存在价格/倍率数据但本次调用未输出（若有）。 */
    pricingOmitted?: boolean;
};

/** 因体积超限而被省略的 meta 标记：Client 据此回退原始文本。 */
export type ToolCardOmittedMeta = {
    v: typeof TOOL_CARD_META_VERSION;
    omitted: true;
};

/** 投影可以产出的两种 meta。 */
export type ToolCardMetaValue = ToolCardMeta | ToolCardOmittedMeta;

/** 解析失败时抛出的内部信号。 */
class InvalidToolCardMeta extends Error {}

function invalidMeta(): never {
    throw new InvalidToolCardMeta('工具卡 meta 形状不合法');
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
    if (!isRecord(value)) invalidMeta();
    return value;
}

function reqString(value: unknown): string {
    if (typeof value !== 'string') invalidMeta();
    return value;
}

function optString(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') invalidMeta();
    return value;
}

function reqNumber(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) invalidMeta();
    return value;
}

function optNumber(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value)) invalidMeta();
    return value;
}

function reqBoolean(value: unknown): boolean {
    if (typeof value !== 'boolean') invalidMeta();
    return value;
}

function optBoolean(value: unknown): boolean | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'boolean') invalidMeta();
    return value;
}

function reqArray(value: unknown, max: number): unknown[] {
    if (!Array.isArray(value) || value.length > max) invalidMeta();
    return value;
}

function optArray(value: unknown, max: number): unknown[] | undefined {
    if (value === undefined || value === null) return undefined;
    return reqArray(value, max);
}

function reqStringArray(value: unknown, max: number): string[] {
    return reqArray(value, max).map(reqString);
}

function readTruncation(value: unknown): ToolCardTruncation {
    const source = record(value);
    return { shown: reqNumber(source.shown), total: reqNumber(source.total) };
}

function optTruncation(value: unknown): ToolCardTruncation | undefined {
    if (value === undefined || value === null) return undefined;
    return readTruncation(value);
}

const STATUSES = ['ok', 'error', 'no-api', 'no-credential'] as const;
type ToolCardStatus = (typeof STATUSES)[number];

function readStatus(value: unknown): ToolCardStatus {
    if (typeof value !== 'string' || !(STATUSES as readonly string[]).includes(value)) invalidMeta();
    return value as ToolCardStatus;
}

function readKind(value: unknown): 'rate' | 'balance' {
    if (value !== 'rate' && value !== 'balance') invalidMeta();
    return value;
}

function readWindow(input: unknown): ToolCardWindow {
    const source = record(input);
    const usedPercent = optNumber(source.usedPercent);
    const remaining = optNumber(source.remaining);
    const limit = optNumber(source.limit);
    const currency = optString(source.currency);
    const resetAtMs = optNumber(source.resetAtMs);
    const windowLengthMs = optNumber(source.windowLengthMs);
    const windowStartMs = optNumber(source.windowStartMs);
    const startIsEstimate = optBoolean(source.startIsEstimate);
    const pace = optNumber(source.pace);
    const overPace = optBoolean(source.overPace);
    const paceUsedPercent = optNumber(source.paceUsedPercent);
    const paceRemainingPercent = optNumber(source.paceRemainingPercent);
    const resetInMs = optNumber(source.resetInMs);
    return {
        id: reqString(source.id),
        label: reqString(source.label),
        kind: readKind(source.kind),
        ...(usedPercent !== undefined ? { usedPercent } : {}),
        ...(remaining !== undefined ? { remaining } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(currency !== undefined ? { currency } : {}),
        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
        ...(windowLengthMs !== undefined ? { windowLengthMs } : {}),
        ...(windowStartMs !== undefined ? { windowStartMs } : {}),
        ...(startIsEstimate !== undefined ? { startIsEstimate } : {}),
        ...(pace !== undefined ? { pace } : {}),
        ...(overPace !== undefined ? { overPace } : {}),
        ...(paceUsedPercent !== undefined ? { paceUsedPercent } : {}),
        ...(paceRemainingPercent !== undefined ? { paceRemainingPercent } : {}),
        ...(resetInMs !== undefined ? { resetInMs } : {}),
    };
}

function readPricingRow(input: unknown): ToolCardPricingRow {
    const source = record(input);
    const cacheReadPer1M = optNumber(source.cacheReadPer1M);
    const sourceName = optString(source.source);
    return {
        model: reqString(source.model),
        inputPer1M: reqNumber(source.inputPer1M),
        outputPer1M: reqNumber(source.outputPer1M),
        ...(cacheReadPer1M !== undefined ? { cacheReadPer1M } : {}),
        unit: reqString(source.unit),
        ...(sourceName !== undefined ? { source: sourceName } : {}),
    };
}

function readMultiplier(input: unknown): ToolCardMultiplier {
    const source = record(input);
    return { model: reqString(source.model), rate: reqNumber(source.rate) };
}

function readBadgeTable(input: unknown): ToolCardBadgeTable {
    const source = record(input);
    const caption = optString(source.caption);
    const columns = reqStringArray(source.columns, TOOL_CARD_MAX_BADGE_COLUMNS);
    const rows = reqArray(source.rows, TOOL_CARD_MAX_BADGE_ROWS)
        .map(row => reqStringArray(row, TOOL_CARD_MAX_BADGE_COLUMNS));
    return {
        ...(caption !== undefined ? { caption } : {}),
        columns,
        rows,
    };
}

function readBadge(input: unknown): ToolCardBadge {
    const source = record(input);
    const tooltip = optString(source.tooltip);
    const table = source.table === undefined || source.table === null ? undefined : readBadgeTable(source.table);
    return {
        id: reqString(source.id),
        text: reqString(source.text),
        ...(tooltip !== undefined ? { tooltip } : {}),
        ...(table !== undefined ? { table } : {}),
    };
}

function readProvider(input: unknown): ToolCardProvider {
    const source = record(input);
    const credentialKind = optString(source.credentialKind);
    const planName = optString(source.planName);
    const error = optString(source.error);
    const warnings = source.warnings === undefined || source.warnings === null
        ? undefined
        : reqStringArray(source.warnings, TOOL_CARD_MAX_WARNINGS);
    const warningsTruncated = optTruncation(source.warningsTruncated);
    const badges = source.badges === undefined || source.badges === null
        ? undefined
        : reqArray(source.badges, TOOL_CARD_MAX_BADGES).map(readBadge);
    const badgesTruncated = optTruncation(source.badgesTruncated);
    const windows = reqArray(source.windows, TOOL_CARD_MAX_WINDOWS).map(readWindow);
    const windowsTruncated = optTruncation(source.windowsTruncated);
    const pricingSource = optArray(source.pricing, TOOL_CARD_MAX_PRICING);
    const pricing = pricingSource === undefined ? undefined : pricingSource.map(readPricingRow);
    const pricingTruncated = optTruncation(source.pricingTruncated);
    const multipliersSource = optArray(source.rateMultipliers, TOOL_CARD_MAX_MULTIPLIERS);
    const rateMultipliers = multipliersSource === undefined ? undefined : multipliersSource.map(readMultiplier);
    const rateMultipliersTruncated = optTruncation(source.rateMultipliersTruncated);
    return {
        providerId: reqString(source.providerId),
        displayName: reqString(source.displayName),
        status: readStatus(source.status),
        ...(credentialKind !== undefined ? { credentialKind } : {}),
        ...(planName !== undefined ? { planName } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(warnings !== undefined ? { warnings } : {}),
        ...(warningsTruncated !== undefined ? { warningsTruncated } : {}),
        ...(badges !== undefined ? { badges } : {}),
        ...(badgesTruncated !== undefined ? { badgesTruncated } : {}),
        windows,
        ...(windowsTruncated !== undefined ? { windowsTruncated } : {}),
        ...(pricing !== undefined ? { pricing } : {}),
        ...(pricingTruncated !== undefined ? { pricingTruncated } : {}),
        ...(rateMultipliers !== undefined ? { rateMultipliers } : {}),
        ...(rateMultipliersTruncated !== undefined ? { rateMultipliersTruncated } : {}),
    };
}

function readMeta(input: unknown): ToolCardMeta | undefined {
    const source = record(input);
    if (reqNumber(source.v) !== TOOL_CARD_META_VERSION) invalidMeta();
    if (source.omitted === true) return undefined;
    const generatedAtMs = reqNumber(source.generatedAtMs);
    const totalProviders = reqNumber(source.totalProviders);
    const providers = reqArray(source.providers, TOOL_CARD_MAX_PROVIDERS).map(readProvider);
    const providersTruncated = optTruncation(source.providersTruncated);
    const requestedProvider = optString(source.requestedProvider);
    const requestedMatched = reqBoolean(source.requestedMatched);
    const hiddenProviders = optNumber(source.hiddenProviders);
    const pricingOmitted = optBoolean(source.pricingOmitted);
    return {
        v: TOOL_CARD_META_VERSION,
        generatedAtMs,
        totalProviders,
        providers,
        ...(providersTruncated !== undefined ? { providersTruncated } : {}),
        ...(requestedProvider !== undefined ? { requestedProvider } : {}),
        requestedMatched,
        ...(hiddenProviders !== undefined ? { hiddenProviders } : {}),
        ...(pricingOmitted !== undefined ? { pricingOmitted } : {}),
    };
}

/**
 * 校验并重建一份工具卡 meta。
 *
 * 任何未知形状、版本不匹配、被省略的 meta 或字段类型错误都返回 `undefined`，
 * 由调用方回退到原始文本；不做尽力猜测。
 *
 * @param input 会话记录里的 `tool/result.meta`。
 * @returns 校验通过的结构化 meta，或 `undefined`。
 */
export function parseToolCardMeta(input: unknown): ToolCardMeta | undefined {
    if (!isRecord(input)) return undefined;
    try {
        return readMeta(input);
    }
    catch (error) {
        if (error instanceof InvalidToolCardMeta) return undefined;
        throw error;
    }
}
