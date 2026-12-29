/**
 * `query_model_quota` Web 工具卡的纯视图模型。
 *
 * 负责参数摘要、结果摘要、阶段状态、meta 校验与原始文本回退；
 * 不含 React，便于用 node:test 直接断言。所有来自会话记录的数据都是
 * `unknown`，在这里收窄后再交给组件。
 *
 * @module dsh-quota-board/client/quota-tool-view
 */

import { formatRelativeCountdown } from '../core/format.js';
import { parseToolCardMeta } from '../core/tool-card-meta.js';
import type { ToolCardMeta } from '../core/tool-card-meta.js';
import type { Translator } from './messages.js';

/** 工具卡使用的最小翻译函数面（框架注入的 `t` 或测试里的 `createTranslator` 都满足）。 */
export type CardTranslate = (key: string, params?: Record<string, string | number>) => string;

/** 工具卡生命周期状态：准备、执行中、成功、失败、中止。 */
export type QuotaToolState = 'preparing' | 'running' | 'ok' | 'error' | 'stopped';

/** 工具卡阶段（来自 owner props 的 `phase`）。 */
export type QuotaToolPhase = 'preparing' | 'start' | 'result';

/** 解析后的工具参数（只保留卡片摘要需要的字段）。 */
export interface QuotaToolArgs {
    provider?: string;
    refresh: boolean;
    includePricing: boolean;
    includeUnconfigured: boolean;
}

/** 工具卡渲染所需的全部派生数据。 */
export interface QuotaToolModel {
    state: QuotaToolState;
    /** 折叠行上的参数摘要（运行中/无 meta 回退时使用）。 */
    argsSummary?: string;
    /** 折叠行上的最终摘要。 */
    summary?: string;
    /** 校验通过的结构化 meta（仅成功且调用参数仍在窗口内时存在）。 */
    meta?: ToolCardMeta;
    /** 回退文本区：格式化后的输入 JSON。 */
    argsText?: string;
    /** 回退文本区：输出文本。 */
    outputText?: string;
    /** 是否有可展开内容。 */
    expandable: boolean;
}

/** 把未知输入收窄为普通对象。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 把框架注入的 `t` 适配成面板共用的 `Translator`（补上 `has`）。 */
export function cardTranslator(t: CardTranslate): Translator {
    const translate = ((key: string, params?: Record<string, string | number>) => t(key, params)) as Translator;
    translate.has = (key: string) => t(key) !== key;
    return translate;
}

/**
 * 解析工具参数 JSON。
 *
 * @param argsRaw 原始参数字符串。
 * @returns 识别出的字段；空串或非法 JSON 返回 `undefined`。
 */
export function parseQuotaToolArgs(argsRaw: string | undefined): QuotaToolArgs | undefined {
    if (argsRaw === undefined) return undefined;
    const trimmed = argsRaw.trim();
    if (trimmed === '') return undefined;
    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    }
    catch {
        // 流式或截断的参数不是完整 JSON：按未知处理，回退文本仍会原样保留。
        return undefined;
    }
    if (!isRecord(parsed)) return undefined;
    const provider = typeof parsed.provider === 'string' && parsed.provider.trim() !== ''
        ? parsed.provider.trim()
        : undefined;
    return {
        ...(provider !== undefined ? { provider } : {}),
        refresh: parsed.refresh === true,
        includePricing: parsed.include_pricing === true,
        includeUnconfigured: parsed.include_unconfigured === true,
    };
}

/** 把参数摘要拼成折叠行文案；全默认调用显示「全部供应商」。 */
export function argsSummaryText(args: QuotaToolArgs, t: CardTranslate): string {
    const parts: string[] = [];
    if (args.provider !== undefined) parts.push(args.provider.slice(0, 80));
    if (args.refresh) parts.push(t('tool.args.refresh'));
    if (args.includePricing) parts.push(t('tool.args.pricing'));
    if (args.includeUnconfigured) parts.push(t('tool.args.unconfigured'));
    if (parts.length === 0) parts.push(t('tool.args.allProviders'));
    return parts.join(' · ');
}

/** 把参数 JSON 格式化成可读文本；非法 JSON 原样保留。 */
export function prettyArgs(argsRaw: string | undefined): string | undefined {
    if (argsRaw === undefined) return undefined;
    const trimmed = argsRaw.trim();
    if (trimmed === '') return undefined;
    try {
        const parsed: unknown = JSON.parse(trimmed);
        const formatted = JSON.stringify(parsed, null, 2);
        return typeof formatted === 'string' ? formatted : argsRaw;
    }
    catch {
        return argsRaw;
    }
}

/** 把结果 content 数组压成纯文本（非文本块用 JSON 展示，不丢信息）。 */
export function contentText(content: unknown): string | undefined {
    if (!Array.isArray(content)) return undefined;
    const parts: string[] = [];
    for (const item of content) {
        if (isRecord(item) && item.type === 'text' && typeof item.text === 'string') {
            parts.push(item.text);
        }
        else {
            const formatted = JSON.stringify(item, null, 2);
            parts.push(typeof formatted === 'string' ? formatted : String(item));
        }
    }
    const joined = parts.join('\n');
    return joined === '' ? undefined : joined;
}

/** 结果里的错误摘要（用于输出为空时的兜底）。 */
function errorText(error: unknown): string | undefined {
    if (!isRecord(error)) return undefined;
    const name = typeof error.name === 'string' ? error.name.trim() : '';
    const code = typeof error.code === 'string' ? error.code.trim() : '';
    if (name === '' && code === '') return undefined;
    if (name !== '' && code !== '') return `${name}: ${code}`;
    return name !== '' ? name : code;
}

/** 去掉首尾空白后的第一条非空行。 */
export function firstLine(text: string | undefined): string | undefined {
    if (text === undefined) return undefined;
    for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed !== '') return trimmed;
    }
    return undefined;
}

/** 从结果节点抽取输出文本；content 为空时退回错误名/码。 */
export function resultTextFromBlock(block: Record<string, unknown>): string | undefined {
    const joined = contentText(block.content);
    if (joined !== undefined) return joined;
    return errorText(block.error);
}

/** 成功结果的折叠行摘要（按当前 locale 生成）。 */
export function summarizeMeta(meta: ToolCardMeta, t: CardTranslate): string {
    if (meta.requestedProvider !== undefined) {
        if (meta.totalProviders === 0 || !meta.requestedMatched) return t('tool.summary.notFound');
        const first = meta.providers[0];
        if (first === undefined) return t('tool.summary.notFound');
        const windowsTotal = first.windowsTruncated?.total ?? first.windows.length;
        return t('tool.summary.providerWindows', { provider: first.displayName, count: windowsTotal });
    }
    if (meta.totalProviders === 0) return t('tool.summary.noReadings');
    return t('tool.summary.providers', { count: meta.totalProviders });
}

/** 工具卡模型输入。 */
export interface QuotaToolModelInput {
    phase: unknown;
    block: unknown;
    t: CardTranslate;
}

/**
 * 从 owner props 的阶段与 block 派生完整视图模型。
 *
 * - `preparing`：只有标题，不可展开；
 * - `start`：展示参数摘要，可展开查看输入；
 * - `result`：成功且有结构化 meta 时展示卡片；错误、中止、meta 缺失或
 *   调用参数已滚出窗口（`call === null`）时回退原始输入/输出文本。
 *
 * @param input 阶段、block 与翻译函数。
 * @returns 视图模型（任何异常输入都不会抛错）。
 */
export function buildQuotaToolModel(input: QuotaToolModelInput): QuotaToolModel {
    const { phase, block, t } = input;
    if (phase === 'preparing') return { state: 'preparing', expandable: false };
    if (phase === 'start') {
        const record = isRecord(block) ? block : {};
        const argsRaw = typeof record.argsRaw === 'string' ? record.argsRaw : undefined;
        const args = parseQuotaToolArgs(argsRaw);
        const argsSummary = args === undefined ? undefined : argsSummaryText(args, t);
        const argsText = prettyArgs(argsRaw);
        return {
            state: 'running',
            ...(argsSummary !== undefined ? { argsSummary, summary: argsSummary } : {}),
            ...(argsText !== undefined ? { argsText } : {}),
            expandable: argsText !== undefined,
        };
    }
    if (phase !== 'result') return { state: 'ok', expandable: false };
    const record = isRecord(block) ? block : {};
    const outputText = resultTextFromBlock(record);
    const isError = record.isError === true;
    const errorCode = isRecord(record.error) && typeof record.error.code === 'string'
        ? record.error.code
        : undefined;
    const state: QuotaToolState = errorCode === 'interrupted' ? 'stopped' : isError ? 'error' : 'ok';
    // `call === null` 表示调用头已滚出加载窗口：没有参数也没有可信输入，按计划回退原始文本。
    const callRecord = isRecord(record.call) ? record.call : undefined;
    const argsRaw = callRecord !== undefined && typeof callRecord.argsRaw === 'string'
        ? callRecord.argsRaw
        : undefined;
    const args = parseQuotaToolArgs(argsRaw);
    const argsSummary = args === undefined ? undefined : argsSummaryText(args, t);
    const argsText = prettyArgs(argsRaw);
    const meta = state === 'ok' && callRecord !== undefined ? parseToolCardMeta(record.meta) : undefined;
    let summary: string | undefined;
    if (state === 'stopped') {
        summary = t('tool.summary.stopped');
    }
    else if (state === 'error') {
        summary = firstLine(outputText) ?? errorText(record.error) ?? t('tool.state.failed');
    }
    else if (meta !== undefined) {
        summary = summarizeMeta(meta, t);
    }
    else {
        summary = argsSummary;
    }
    const expandable = meta !== undefined || argsText !== undefined || outputText !== undefined;
    return {
        state,
        ...(argsSummary !== undefined ? { argsSummary } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(meta !== undefined ? { meta } : {}),
        ...(argsText !== undefined ? { argsText } : {}),
        ...(outputText !== undefined ? { outputText } : {}),
        expandable,
    };
}

const TIME_FORMATTERS: Record<'zh' | 'en', Intl.DateTimeFormat> = {
    zh: new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }),
    en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }),
};

/** 按 locale 格式化本地时间（工具卡生成时间）。 */
export function formatCardTime(ms: number, locale: string): string {
    if (!Number.isFinite(ms)) return '—';
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return '—';
    const formatter = TIME_FORMATTERS[locale.toLowerCase().startsWith('zh') ? 'zh' : 'en'];
    return formatter.format(date);
}

/** 卡片里的重置倒计时文案（复用 `formatRelativeCountdown` 的时间分解）。 */
export function resetCountdownText(ms: number, locale: string): string {
    return formatRelativeCountdown(ms, locale);
}
