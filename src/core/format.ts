/**
 * `query_model_quota` 工具投影：一份有界的、不含凭据的单快照视图，
 * 外加面向模型的文本渲染（docs/DESIGN.md §4）。
 *
 * agent 工具的爆炸半径就是其输出大小，所以这里的每个列表都设了上限，
 * 每次截断都显式说明而非悄悄丢弃。
 * 凭据值、Cookie 或令牌绝不会成为本形状的一部分：
 * 跨 wire 传递的只有凭据*类型*。
 *
 * @module dsh-quota-board/core/format
 */

import { redactCredentialText, sanitizeError } from './redaction.js';
import { clampText, FIELD_LIMITS, MAX_PROVIDER_BADGES, MAX_PROVIDER_WARNINGS, parseBadge } from './types.js';
import { isOverPace, paceOf, rowAxisView } from './pace.js';
import type { ProviderBadge, ProviderQuota, QuotaSnapshot, QuotaStatus, QuotaWindow } from './types.js';

/** 单次工具结果中的供应商行数上限。 */
export const MAX_TOOL_PROVIDERS = 40;
/** 概览中每供应商的价格行数上限。 */
export const MAX_TOOL_PRICING = 20;
/**
 * 调用方只查一个供应商价格时的价格行数上限。
 *
 * 显式的 `provider` + `include_pricing` 属于价格细查请求，
 * 因此比概览的每供应商预算给得更深；
 * 截断仍会显式说明。
 */
export const MAX_TOOL_PRICING_FOCUSED = 40;
/** 每供应商窗口数上限。 */
export const MAX_TOOL_WINDOWS = 12;
/** 每个供应商的计费倍率行数上限。 */
export const MAX_TOOL_MULTIPLIERS = 20;
/**
 * 渲染出的面向模型文本的最大字符数。
 *
 * 行级上限只约束行数；供应商控制的字符串自身不设限
 * （一个 1 MB 的显示名也只占一行）。
 * 本上限约束总量，且截断会写进文本本身。
 */
export const MAX_TOOL_TEXT_CHARS = 32_000;

/** 工具上报的单个窗口。 */
export interface ToolWindow {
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
    /** 配速线位置 0..1，仅在可以画线时出现。 */
    pace?: number;
    overPace?: boolean;
    /**
   * 已花掉的配速预算份额，0..100（随配速线一起出现）。
   *
   * 这与面板行显示的数值完全一致，由同一函数计算（`rowAxisView` 传
   * `{axis:'used', scale:'pace'}`），因此用工具规划的 agent 与看面板的人
   * 永远不会对不上。
   */
    paceUsedPercent?: number;
    /** 配速预算剩余份额，0..100；与 {@link paceUsedPercent} 互为镜像。 */
    paceRemainingPercent?: number;
    /**
   * 距本窗口重置的毫秒数，`max(0, resetAtMs − now)`。
   *
   * 只要窗口有重置时刻就会给出——包括重置时刻已过（此时为 0，永不
   * 为负）。余额型窗口没有重置，不带该字段。
   */
    resetInMs?: number;
}

/** 工具徽标内的一张结构化纯文本表格（为 JSON schema 使用可变形状）。 */
export interface ToolBadgeTable {
    caption?: string;
    columns: string[];
    rows: string[][];
}

/** 一个经工具投影的徽标（可变数组与声明的输出 schema 一致）。 */
export interface ToolBadge {
    id: string;
    text: string;
    tooltip?: string;
    table?: ToolBadgeTable;
}

/** 工具上报的单个供应商。 */
export interface ToolProvider {
    providerId: string;
    displayName: string;
    status: QuotaStatus;
    credentialKind?: string;
    planName?: string;
    error?: string;
    windows: ToolWindow[];
    windowsTruncated?: { shown: number; total: number };
    pricing?: Array<{
        model: string;
        inputPer1M: number;
        outputPer1M: number;
        cacheReadPer1M?: number;
        unit: string;
        source?: string;
    }>;
    pricingTruncated?: { shown: number; total: number };
    rateMultipliers?: Array<{ model: string; rate: number }>;
    badges?: ToolBadge[];
    warnings?: string[];
}

/** 规范的工具输出值。 */
export interface ToolValue {
    generatedAtMs: number;
    totalProviders: number;
    providers: ToolProvider[];
    providersTruncated?: { shown: number; total: number };
    notes: string[];
    /**
     * 调用方显式点名的供应商（已去除首尾空白）。
     *
     * 仅作为结构化事实供 Web 工具卡本地化提示使用：
     * `renderToolText` 不读取它，面向模型的输出保持原样。
     */
    requestedProvider?: string;
    /** 因无凭据或无额度接口而被隐藏的供应商行数（只有隐藏过才出现）。 */
    hiddenProviders?: number;
    /** 存在价格/倍率数据但因未传 `include_pricing` 而未输出。 */
    pricingOmitted?: boolean;
}

/**
 * 一个数值单元格；供应商给出非有限值时返回 undefined。
 *
 * 探测层已用 `toNumber` 归一化，但工具投影是公开边界：
 * 这里的 `NaN`/`Infinity` 会原样打印成 "NaN"/"Infinity" 给模型
 * （或在日期格式化里抛错），
 * 所以非有限数直接丢弃而不继续传播。
 */
function finite(value: number | undefined): number | undefined {
    return value !== undefined && Number.isFinite(value) ? value : undefined;
}

/**
 * 把一段时长渲染成 agent 可直接读的短倒计时。
 *
 * - `< 1h`  ⇒ 「N 分钟」
 * - `< 24h` ⇒ 「N 小时 Z 分钟」（分钟为 0 时省略）
 * - 其余 ⇒ 「N 天 N 小时」（小时为 0 时省略）
 *
 * 刻意保持粗糙：精确的毫秒数已在 `resetInMs` 里，这一行只是让快速
 * 浏览文本的人不必自己做除法。
 *
 * @param ms 非负的毫秒时长。
 */
export function formatCountdown(ms: number): string {
    const parts = countdownParts(ms);
    if (parts.unit === 'm') return `${String(parts.minutes)} 分钟`;
    if (parts.unit === 'h') {
        const { hours, minutes } = parts;
        return minutes === 0 ? `${String(hours)} 小时` : `${String(hours)} 小时 ${String(minutes)} 分钟`;
    }
    const { days, hours } = parts;
    return hours === 0 ? `${String(days)} 天` : `${String(days)} 天 ${String(hours)} 小时`;
}

type CountdownParts =
    | { unit: 'm'; minutes: number }
    | { unit: 'h'; hours: number; minutes: number }
    | { unit: 'd'; days: number; hours: number };

/**
 * 工具倒计时与面板本地化倒计时共用的唯一分解逻辑，保证两者边界完全一致：
 * 向下取整到整分钟、下限钳到 0、
 * `< 1h` 只显示分钟、`< 24h` 显示小时（加非零分钟）、
 * 其余显示天（加非零整小时，分钟丢弃）。
 */
function countdownParts(ms: number): CountdownParts {
    const safeMs = Number.isFinite(ms) ? ms : 0;
    const total = Math.max(0, Math.floor(safeMs / 60_000));
    if (total < 60) return { unit: 'm', minutes: total };
    const hours = Math.floor(total / 60);
    if (hours < 24) return { unit: 'h', hours, minutes: total % 60 };
    return { unit: 'd', days: Math.floor(hours / 24), hours: hours % 24 };
}

function englishUnit(value: number, singular: string, plural: string): string {
    return `${String(value)} ${value === 1 ? singular : plural}`;
}

/**
 * 为面板的相对模式本地化重置倒计时时长。
 *
 * 使用 {@link countdownParts}（与 {@link formatCountdown} 相同的边界
 * 语义），只渲染时长短语；调用方把它包进自己语言的「还有 … 重置」
 * 文案里。
 *
 * - zh: `3 天 4 小时` / `5 小时` / `2 小时 5 分钟` / `45 分钟`
 * - en: `3 days 4 hours` / `1 hour` / `2 hours 5 minutes` / `45 minutes`
 */
export function formatRelativeCountdown(ms: number, locale: string): string {
    const parts = countdownParts(ms);
    if (locale.toLowerCase().startsWith('zh')) {
        if (parts.unit === 'm') return `${String(parts.minutes)} 分钟`;
        if (parts.unit === 'h') {
            const head = `${String(parts.hours)} 小时`;
            return parts.minutes === 0 ? head : `${head} ${String(parts.minutes)} 分钟`;
        }
        const head = `${String(parts.days)} 天`;
        return parts.hours === 0 ? head : `${head} ${String(parts.hours)} 小时`;
    }
    if (parts.unit === 'm') return englishUnit(parts.minutes, 'minute', 'minutes');
    if (parts.unit === 'h') {
        const head = englishUnit(parts.hours, 'hour', 'hours');
        return parts.minutes === 0 ? head : `${head} ${englishUnit(parts.minutes, 'minute', 'minutes')}`;
    }
    const head = englishUnit(parts.days, 'day', 'days');
    return parts.hours === 0 ? head : `${head} ${englishUnit(parts.hours, 'hour', 'hours')}`;
}

function projectWindow(window: QuotaWindow, nowMs: number): ToolWindow {
    const usedPercent = finite(window.usedPercent);
    const remaining = finite(window.remaining);
    const limit = finite(window.limit);
    const rate = window.kind === 'rate' ? window : undefined;
    const resetAtMs = finite(rate?.resetAtMs);
    const windowLengthMs = finite(rate?.windowLengthMs);
    const windowStartMs = finite(rate?.windowStartMs);
    const projected: ToolWindow = {
        id: clampText(window.id, FIELD_LIMITS.windowId),
        label: clampText(window.label, FIELD_LIMITS.windowLabel),
        kind: window.kind,
        ...(usedPercent !== undefined ? { usedPercent: round2(usedPercent) } : {}),
        ...(remaining !== undefined ? { remaining: round2(remaining) } : {}),
        ...(limit !== undefined ? { limit: round2(limit) } : {}),
        ...(window.currency !== undefined ? { currency: clampText(window.currency, FIELD_LIMITS.currency) } : {}),
        ...(resetAtMs !== undefined ? { resetAtMs } : {}),
        ...(windowLengthMs !== undefined ? { windowLengthMs } : {}),
        ...(windowStartMs !== undefined ? { windowStartMs } : {}),
        ...(rate?.startIsEstimate !== undefined ? { startIsEstimate: rate.startIsEstimate } : {}),
    };
    const pace = paceOf(window, nowMs);
    if (pace !== undefined) {
        projected.pace = round3(pace);
        projected.overPace = isOverPace(window, nowMs);
        // 配速预算比例来自面板使用的同一函数，工具与行不会各算各的
        // （在这里再写一份公式，正是那种会悄悄过期
        // 失真的重复实现）。
        const spent = rowAxisView(window, nowMs, { axis: 'used', scale: 'pace' });
        const left = rowAxisView(window, nowMs, { axis: 'left', scale: 'pace' });
        if (spent.fillPercent !== undefined && !spent.usedFallback) {
            projected.paceUsedPercent = round2(spent.fillPercent);
            projected.paceRemainingPercent = round2(left.fillPercent ?? 100 - spent.fillPercent);
        }
    }
    if (resetAtMs !== undefined) {
    // 钳到 0：已过的重置是「现在到期」，而不是负数倒计时——
    // 负数会被 agent 误读成剩余时间。
        projected.resetInMs = Math.max(0, Math.round(resetAtMs - nowMs));
    }
    return projected;
}

/**
 * 投影单个供应商行。
 *
 * @param provider 快照行。
 * @param nowMs 配速字段使用的时钟。
 * @param options.pricingBudget 输出多少条价格/倍率行（0 表示不输出）。
 */
function projectProvider(
    provider: ProviderQuota,
    nowMs: number,
    options: { pricingBudget: number } = { pricingBudget: MAX_TOOL_PRICING },
): ToolProvider {
    const budget = Math.max(0, options.pricingBudget);
    // 投影边界上的防御：调用方可能直接塞原始快照（测试、手工构造
    // 的值），其中的行本应由解析器重建过。
    const sourceWindows = Array.isArray(provider.windows) ? provider.windows : [];
    const windows = sourceWindows.slice(0, MAX_TOOL_WINDOWS).map(window => projectWindow(window, nowMs));
    const sourcePricing = Array.isArray(provider.pricing) ? provider.pricing : [];
    const pricing = sourcePricing.slice(0, budget).map(row => ({
        ...row,
        model: clampText(row.model, FIELD_LIMITS.model),
        unit: clampText(row.unit, FIELD_LIMITS.unit),
        ...(row.source !== undefined ? { source: clampText(row.source, FIELD_LIMITS.source) } : {}),
    }));
    const sourceMultipliers = Array.isArray(provider.rateMultipliers) ? provider.rateMultipliers : [];
    // 隐藏价格事实只有唯一出处：价格关闭时预算为 0，
    // 下面的 `slice` 是唯一决定点。
    // （对同一属性设两道独立守卫，会让单行变异悄悄漏过。）
    const multiplierBudget = budget === 0 ? 0 : MAX_TOOL_MULTIPLIERS;
    const multipliers = sourceMultipliers.slice(0, multiplierBudget).map(row => ({
        model: clampText(row.model, FIELD_LIMITS.model),
        rate: row.rate,
    }));
    const sourceBadges = Array.isArray(provider.badges) ? provider.badges : [];
    const badges = sourceBadges.slice(0, MAX_PROVIDER_BADGES)
        .map(badge => parseBadge(badge))
        .filter((badge): badge is ProviderBadge => badge !== undefined)
        .map((badge): ToolBadge => ({
            id: badge.id,
            text: badge.text,
            ...(badge.tooltip !== undefined ? { tooltip: badge.tooltip } : {}),
            ...(badge.table !== undefined
                ? {
                        table: {
                            ...(badge.table.caption !== undefined ? { caption: badge.table.caption } : {}),
                            columns: [...badge.table.columns],
                            rows: badge.table.rows.map(row => [...row]),
                        },
                    }
                : {}),
        }));
    const sourceWarnings = Array.isArray(provider.warnings) ? provider.warnings : [];
    const warnings = sourceWarnings.slice(0, MAX_PROVIDER_WARNINGS).map(warning =>
        redactCredentialText(String(warning), FIELD_LIMITS.warning)).filter(warning => warning !== '');
    return {
    // `String(...)` 是边界守卫的一部分：无论哪一行——哪怕是解析器
    // 会拒收的行——投影都必须渲染出点什么。
        providerId: clampText(String(provider.providerId ?? ''), FIELD_LIMITS.providerId),
        displayName: clampText(String(provider.displayName ?? provider.providerId ?? ''), FIELD_LIMITS.displayName),
        status: provider.status,
        ...(provider.credentialKind !== undefined ? { credentialKind: provider.credentialKind } : {}),
        ...(provider.planName !== undefined ? { planName: clampText(provider.planName, FIELD_LIMITS.planName) } : {}),
        ...(provider.error !== undefined ? { error: sanitizeError(provider.error) } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
        ...(badges.length > 0 ? { badges } : {}),
        windows,
        ...(sourceWindows.length > MAX_TOOL_WINDOWS
            ? { windowsTruncated: { shown: MAX_TOOL_WINDOWS, total: sourceWindows.length } }
            : {}),
        ...(budget > 0 && pricing.length > 0 ? { pricing } : {}),
        ...(budget > 0 && sourcePricing.length > budget
            ? { pricingTruncated: { shown: budget, total: sourcePricing.length } }
            : {}),
        // 倍率也是价格事实：
        // 价格关闭时上面的 `slice` 已经把它清空了。
        ...(multipliers.length > 0 ? { rateMultipliers: multipliers } : {}),
    };
}

/** 表示「什么都没配置/没有可读内容」的供应商状态。 */
export const UNCONFIGURED_STATUSES: readonly QuotaStatus[] = ['no-credential', 'no-api'];

/** 判断该行是占位而非真实读数。 */
export function isUnconfiguredProvider(provider: ProviderQuota): boolean {
    return UNCONFIGURED_STATUSES.includes(provider.status);
}

/** {@link buildToolValue} 的选项。 */
export interface ToolValueOptions {
    /** 用于收窄答案的供应商 id 或显示名。 */
    provider?: string;
    /** 配速字段使用的时钟。 */
    nowMs?: number;
    /**
   * 是否包含没有读数的行（`no-credential` / `no-api`）。
   *
   * 默认 **false**：配了几十条路由但都没注册凭据的看板大多是占位噪音，
   * 而模型要的是额度，不是清单。
   * 显式 `provider` 永远优先——按名点问某一行时，
   * 无论它是否已配置都会返回。
   */
    includeUnconfigured?: boolean;
    /**
   * 是否输出 `pricing` / `rateMultipliers` 行。
   *
   * 默认 **false**，与 `list_subagent_models` 工具一致的渐进披露形态：
   * 概览回答「我有什么额度」，
   * 价格（一张又长又很少用到的表）只在被问到时才展开。
   * 点名供应商并带上本开关会提高每供应商价格预算，
   * 从而可以完整查看单个供应商的价格表。
   */
    includePricing?: boolean;
}

/**
 * 把一份快照投影为有界的工具值。
 *
 * @param snapshot 当前（或刚刷新）的快照。
 * @param options 可选的供应商过滤与配速使用的时钟。
 */
export function buildToolValue(
    snapshot: QuotaSnapshot,
    options: ToolValueOptions = {},
): ToolValue {
    const nowMs = options.nowMs ?? Date.now();
    const requested = options.provider?.trim();
    // 没有 id 的行不是供应商：这里同样丢弃，防止手工构造或损坏的
    // 快照在模型上下文里产生无名条目。
    const identifiable = snapshot.providers.filter(provider => typeof provider.providerId === 'string'
        && provider.providerId !== '');
    const named = requested === undefined || requested === ''
        ? undefined
        : identifiable.filter(provider => provider.providerId === requested
            || String(provider.displayName ?? '').toLowerCase() === requested.toLowerCase());
    // 显式点名优先：点名 `anthropic` 就必须回答 `anthropic`，
    // 即使默认视图隐藏了未配置的行。
    const selected = named
        ?? (options.includeUnconfigured === true
            ? identifiable
            : identifiable.filter(provider => !isUnconfiguredProvider(provider)));
    const hidden = named === undefined ? identifiable.length - selected.length : 0;
    // 渐进披露：被问到才给价格。聚焦请求（点名一个供应商 + 价格）
    // 获得更深的预算。
    const pricingBudget = options.includePricing === true
        ? (named !== undefined ? MAX_TOOL_PRICING_FOCUSED : MAX_TOOL_PRICING)
        : 0;
    const shown = selected.slice(0, MAX_TOOL_PROVIDERS)
        .map(provider => projectProvider(provider, nowMs, { pricingBudget }));
    const notes: string[] = [];
    if (named !== undefined && named.length === 0) {
        notes.push(`没有匹配「${requested ?? ''}」的供应商`);
    }
    if (hidden > 0) {
        notes.push(`${String(hidden)} 个无凭据或无额度接口的供应商已隐藏，`
            + '传 include_unconfigured:true 显示');
    }
    // 只写一行而非每行一条：提示说明价格存在以及怎么查看。
    // 同时把这一事实作为结构化字段带出，供 Web 工具卡按当前 locale 生成提示，
    // 不必解析中文 note 文本。
    let pricingOmitted = false;
    if (options.includePricing !== true) {
        pricingOmitted = selected.some(provider => (provider.pricing?.length ?? 0) > 0
            || (provider.rateMultipliers?.length ?? 0) > 0);
        if (pricingOmitted) notes.push('有模型价格与倍率数据可展开，传 include_pricing:true 查看');
    }
    else if (shown.some(provider => provider.pricingTruncated !== undefined)) {
        notes.push(`价格明细每个供应商最多显示 ${String(pricingBudget)} 行`);
    }
    return {
        generatedAtMs: snapshot.generatedAtMs,
        totalProviders: selected.length,
        providers: shown,
        ...(selected.length > MAX_TOOL_PROVIDERS
            ? { providersTruncated: { shown: MAX_TOOL_PROVIDERS, total: selected.length } }
            : {}),
        notes,
        // 与其它 wire 字段一样有长度上限；面向模型的备注仍保留原始文本。
        ...(requested !== undefined && requested !== ''
            ? { requestedProvider: clampText(requested, FIELD_LIMITS.providerId) }
            : {}),
        ...(hidden > 0 ? { hiddenProviders: hidden } : {}),
        ...(pricingOmitted ? { pricingOmitted: true } : {}),
    };
}

function round2(value: number): number {
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : value;
}

function round3(value: number): number {
    return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : value;
}

function formatAmount(value: number | undefined): string {
    if (value === undefined) return '?';
    return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toFixed(2);
}

function formatMoney(window: ToolWindow): string {
    return `${formatAmount(window.remaining)}${window.currency === undefined ? '' : ` ${window.currency}`}`;
}

function formatInstant(ms: number | undefined): string {
    if (ms === undefined || !Number.isFinite(ms)) return '—';
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toISOString().replace('T', ' ').slice(0, 16) + 'Z';
}

/**
 * 把一份工具值渲染成有界的纯文本供模型阅读。
 *
 * 文本不重复值之外的任何信息：它只是一层格式化，大小受同样上限
 * 约束（≤ 40 个供应商、每个 ≤ 12 个窗口、
 * ≤ 20 行价格）。
 */
export function renderToolText(value: ToolValue): string {
    // 头部与尾部是框架而非数据：先排好并留在截断预算之外，
    // 因为「显示 1000 个供应商中的 40 个」这一行
    // 必须在任何截断后存活。
    const head: string[] = [];
    head.push(`模型额度看板 — 共 ${String(value.totalProviders)} 个供应商，生成时间 ${formatInstant(value.generatedAtMs)}`);
    const footer: string[] = [];
    if (value.providersTruncated !== undefined) {
        footer.push(`… 仅显示 ${String(value.providersTruncated.shown)} / ${String(value.providersTruncated.total)} 个供应商`);
    }
    for (const note of value.notes) footer.push(`备注：${note}`);

    const lines: string[] = [];
    if (value.providers.length === 0) {
        lines.push('  （暂无可用额度读数）');
    }
    for (const provider of value.providers) {
        const flags: string[] = [provider.status];
        if (provider.credentialKind !== undefined) flags.push(provider.credentialKind);
        if (provider.planName !== undefined) flags.push(`套餐 ${provider.planName}`);
        for (const badge of provider.badges ?? []) flags.push(badge.text);
        lines.push(`- ${provider.providerId} (${provider.displayName}) [${flags.join(', ')}]`);
        if (provider.error !== undefined) lines.push(`    ! ${sanitizeError(provider.error)}`);
        for (const warning of provider.warnings ?? []) lines.push(`    警告：${sanitizeError(warning)}`);
        for (const badge of provider.badges ?? []) {
            if (badge.tooltip !== undefined) lines.push(`    徽标 ${badge.id}（${badge.text}）：${badge.tooltip}`);
            if (badge.table !== undefined) {
                if (badge.table.caption !== undefined) lines.push(`      ${badge.table.caption}`);
                lines.push(`      ${badge.table.columns.join(' | ')}`);
                for (const row of badge.table.rows) lines.push(`      ${row.join(' | ')}`);
            }
        }
        for (const window of provider.windows) {
            if (window.kind === 'balance') {
                lines.push(`    ${window.label}: ${formatMoney(window)}${window.usedPercent !== undefined ? `（已用 ${String(round2(window.usedPercent))}%）` : ''}`);
                continue;
            }
            const parts = [window.label];
            if (window.usedPercent !== undefined) parts.push(`已用 ${String(round2(window.usedPercent))}%`);
            if (window.remaining !== undefined) parts.push(`剩余 ${formatAmount(window.remaining)}${window.currency === undefined ? '' : ` ${window.currency}`}`);
            parts.push(`重置时间 ${formatInstant(window.resetAtMs)}`);
            if (window.pace !== undefined) parts.push(`配速 ${String(round1(window.pace * 100))}%${window.overPace === true ? '（超配速）' : ''}`);
            // 配速预算才是 agent 规划用量的依据：「时间预算还剩多少可花」
            // 不该让 agent 自己反复换算。
            if (window.paceRemainingPercent !== undefined) parts.push(`配速预算剩余 ${String(round1(window.paceRemainingPercent))}%`);
            if (window.resetInMs !== undefined) parts.push(`距重置 ${formatCountdown(window.resetInMs)}`);
            if (window.startIsEstimate === true) parts.push('起点为估算值');
            lines.push(`    ${parts.join('  ')}`);
        }
        if (provider.windowsTruncated !== undefined) {
            lines.push(`    … 仅显示 ${String(provider.windowsTruncated.shown)} / ${String(provider.windowsTruncated.total)} 个窗口`);
        }
        if (provider.pricing !== undefined && provider.pricing.length > 0) {
            lines.push('    模型价格（每百万 token）：');
            for (const row of provider.pricing) {
                const cache = row.cacheReadPer1M === undefined ? '' : ` 缓存读取 ${String(row.cacheReadPer1M)}`;
                lines.push(`      ${row.model}：输入 ${String(row.inputPer1M)}，输出 ${String(row.outputPer1M)}${cache} ${row.unit}${row.source === undefined ? '' : ` [${row.source}]`}`);
            }
            if (provider.pricingTruncated !== undefined) {
                lines.push(`      … 仅显示前 ${String(provider.pricingTruncated.shown)} / ${String(provider.pricingTruncated.total)} 个模型`);
            }
        }
        if (provider.rateMultipliers !== undefined && provider.rateMultipliers.length > 0) {
            for (const row of provider.rateMultipliers) lines.push(`    ${row.model}: x${row.rate.toFixed(2)}`);
        }
    }
    const body = lines.join('\n');
    const headText = head.join('\n');
    const footerText = footer.length > 0 ? `\n${footer.join('\n')}` : '';
    const whole = `${headText}\n${body}${footerText}`;
    if (whole.length <= MAX_TOOL_TEXT_CHARS) return whole;

    // 只截断数据主体部分并显式说明，让框架信息（供应商截断、备注）
    // 保持可读。
    const marker = '\n… 文本已截断';
    const budget = MAX_TOOL_TEXT_CHARS - headText.length - footerText.length - marker.length - 2;
    if (budget <= 0) return `${headText}${footerText}${marker}`;
    return `${headText}\n${body.slice(0, budget)}${marker}${footerText}`;
}

function round1(value: number): number {
    return Math.round(value * 10) / 10;
}
