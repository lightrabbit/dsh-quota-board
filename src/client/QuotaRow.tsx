/**
 * Session 面板共用行结构下，单个供应商的用量行：
 * 空的 `icon` 列 + 同一行内的 `[窗口标签] [重置开关] [百分比]`，
 * 进度条与配速线直接位于其下方。余额行保留面板的
 * `lines` / `detail` 两行结构（同样带空的 `icon` 列）。
 * 16px 的 `icon` 列保留不动，这样标签与进度条的缩进才不会移动。
 *
 * 本行使用面板的 `data-session-panel-row` 标记，因此其图标列、
 * 排版、悬停表面与焦点处理都与内置 Environment 行
 * 来自同一套规则。供应商标识由头部的首字母标识承担；
 * 那是数据色，而其余所有界面装饰都留在
 * `--dsw-alias-*` 主题令牌上。
 *
 * ## 本行绝不能打破的唯一规则：每根进度条最多一个轴
 *
 * 面板的 用量/剩余 与 完整/配速 开关选定读数口径，
 * `rowAxisView` 产出填充（以及存在时的标记），
 * 使两者永远不会落在不同的轴上：
 *
 * - **usage**（默认）：填充 = 已用百分比，标记 = 已过时间。
 *   `fill > marker` ⇒ 消耗跑在时钟前面。
 * - **left**：填充 = 剩余百分比，标记 = *应该*剩余的比例
 *   （`1 − pace`）。`fill < marker` ⇒ 消耗跑在前面。
 * - **pace**：填充 = 配速预算的剩余比例（`(pace − used)/pace`），
 *   且**完全不带标记** —— 配速就是该值的分母，旁边再放一条
 *   时间线等于比较两个轴，这正是 v0.2 随包发布的缺陷
 *   （剩余填充对着已过时间标记会颠倒判断：
 *   几乎没用的窗口看起来像已用尽）。
 *
 * - 标红规则始终基于最初的已用百分比（与模式无关）；
 *   pace 模式下没有标记，`isOverPace` 是唯一的「跑在前面」信号；
 * - 余额行只打印金额，什么都不画。
 *
 * @module dsh-quota-board/client/QuotaRow
 */

import { Fragment, useId } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { isOverPace, paceOf, remainingView, rowAxisView } from '../core/pace.js';
import type { PaceWindow, RowReading } from '../core/pace.js';
import { formatRelativeCountdown } from '../core/format.js';
import { windowIdForMs } from '../core/shared.js';
import type { ProviderQuota, QuotaWindow, PricingRow, RateMultiplier } from '../core/types.js';

import type { Translator } from './messages.js';
import { DEFAULT_RESET_TIME_MODE } from './panel-prefs.js';
import type { ResetTimeMode } from './panel-prefs.js';
import { providerColor } from './provider-colors.js';
import { BadgeTooltip } from './BadgeTooltip.js';
import { PercentTooltip } from './PercentTooltip.js';

/** 每个供应商最多渲染的倍率行数。 */
const MAX_RATE_MULTIPLIERS = 6;

/**
 * 每种 locale 一个格式化器，只创建一次。
 *
 * `formatReset` 会在每次渲染时对每个供应商的每个窗口执行，
 * 因此每次调用都新建 `Intl.DateTimeFormat` 属于热路径反模式。
 * `weekday: 'short'` 是参照 UI 展示的写法
 * （`12月3日周四` / `Tue`）。
 */
const RESET_FORMATTERS: Record<string, Intl.DateTimeFormat> = {
    zh: new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }),
    en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }),
};

/** 把重置时刻一次性校验为真实的本地 Date（或 undefined）。 */
function validResetDate(ms: number | undefined): Date | undefined {
    if (ms === undefined || !Number.isFinite(ms)) return undefined;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? undefined : date;
}

/** 按阅读者的 locale 格式化重置时刻，无效时返回 undefined。 */
export function formatReset(ms: number | undefined, locale: string): string | undefined {
    const date = validResetDate(ms);
    if (date === undefined) return undefined;
    const formatter = RESET_FORMATTERS[locale === 'zh' ? 'zh' : 'en'] as Intl.DateTimeFormat;
    return formatter.format(date);
}

function pad2(value: number): string {
    return value < 10 ? `0${String(value)}` : String(value);
}

/** 从已校验的 Date 生成紧凑的 `MM/DD HH:mm`（不再做额外有效性检查）。 */
function shortDateText(date: Date): string {
    return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * 窄侧栏用的紧凑内联重置时刻（`12/23 00:37`），与 {@link formatReset}
 * 使用同一本地时区，且不带星期（星期放在按钮的 `title` 里）。
 * 纯数字格式，一种格式同时服务 zh 与 en。
 */
export function formatResetShort(ms: number | undefined): string | undefined {
    const date = validResetDate(ms);
    return date === undefined ? undefined : shortDateText(date);
}

/**
 * 限额窗口行是否应当标红：要么用量跑在配速线前面，
 * 要么窗口已用尽。参照 UI 会把 100% 的窗口涂红，
 * 即使重置迫在眉睫（配速已超过 100%），所以 `blocked`/`100%`
 * 不能依赖标记。
 *
 * 刻意基于最初的已用百分比：这是对消耗本身的判断，
 * 与面板当前恰好显示哪种剩余视图无关。
 */
export function isHotWindow(
    window: PaceWindow,
    nowMs: number,
): boolean {
    if (window.kind !== 'rate') return false;
    if (window.usedPercent !== undefined && Number.isFinite(window.usedPercent) && window.usedPercent >= 100) return true;
    return isOverPace(window, nowMs);
}

/** 为余额行格式化金额。 */
export function formatAmount(window: QuotaWindow, t: Translator): string {
    const currency = window.currency ?? '';
    const value = window.remaining;
    if (value === undefined) return '—';
    if (currency === 'credits') return t('panel.credits', { value: formatNumber(value) });
    const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : '';
    const suffix = symbol === '' && currency !== '' ? ` ${currency}` : '';
    return `${symbol}${formatNumber(value)}${suffix}`;
}

/** 面板与工具卡共用的数字格式（千分位、最多两位小数、去掉末尾零）。 */
export function formatNumber(value: number): string {
    if (!Number.isFinite(value)) return '—';
    const [whole = '0', fraction = ''] = value.toFixed(2).split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const trimmed = fraction.replace(/0+$/, '');
    return trimmed === '' ? grouped : `${grouped}.${trimmed}`;
}

/** 四舍五入到 `decimals` 位小数，再去掉小数部分末尾的零（`12.80` → `12.8`、`18.0` → `18`）。 */
function fixedTrimmed(value: number, decimals: 1 | 2): string {
    return String(Number(value.toFixed(decimals)));
}

/**
 * 百分比文本（钳制在 0..100）。
 *
 * - `decimals` 为 1 或 2：四舍五入到该精度并去掉末尾的零。
 * - 省略（默认）：≥10 取整数，低于 10 最多保留一位小数
 *   （这是为没有特定精度规则的窗口保留的参照 UI 规则）。
 */
export function formatPercent(percent: number, decimals?: 1 | 2): string {
    if (!Number.isFinite(percent)) return '—';
    const value = Math.max(0, Math.min(100, percent));
    if (decimals === 1 || decimals === 2) return `${fixedTrimmed(value, decimals)}%`;
    return value >= 10 ? `${String(Math.round(value))}%` : `${String(Math.round(value * 10) / 10)}%`;
}

/**
 * 单个窗口显示百分比的小数位数：
 * - Kimi For Coding 月度积分池（`kimi-coding` + `month`）：2 位小数 ——
 *   官方 `used_ratio` 携带 4 位比率小数（= 2 位百分比小数）。
 * - 所有供应商的 5 小时 / 每周限额窗口：1 位小数。以权威的
 *   `windowLengthMs` 匹配（±5% 容差，共用 `windowIdForMs`，
 *   因此 Codex `limitId:5h` 与自定义 `7d:amount_usd` 窗口也能匹配）；
 *   没有可用长度时，回退到按 `:` 分隔的窗口 id 段
 *   （`5h`、`week`、`7d`）。
 *   注意：非 Kimi 供应商的 `month` 刻意不做特殊处理。
 * - 其它情况（`undefined`）：使用 `formatPercent` 的默认规则。
 */
export function percentDecimalsForWindow(
    window: Pick<QuotaWindow, 'kind' | 'id'> & { windowLengthMs?: number },
    providerId: string,
): 1 | 2 | undefined {
    if (window.kind !== 'rate') return undefined;
    const byLength = windowIdForMs(window.windowLengthMs);
    if (providerId === 'kimi-coding' && (window.id === 'month' || byLength === 'month')) return 2;
    if (byLength === '5h' || byLength === 'week') return 1;
    if (byLength !== undefined) return undefined;
    const segments = window.id.split(':');
    if (segments.includes('5h') || segments.includes('week') || segments.includes('7d')) return 1;
    return undefined;
}

/**
 * 按窗口自己的精度规则格式化其显示百分比。
 * 展开行的尾部百分比、折叠头部摘要与余额详情行共用它，
 * 保证三处的位数永不打架。
 */
export function formatWindowPercent(
    window: QuotaWindow,
    percent: number | undefined,
    providerId: string,
): string {
    if (percent === undefined) return '—';
    return formatPercent(percent, percentDecimalsForWindow(window, providerId));
}

/**
 * 按连接器自己选择器的样式格式化一个计费倍率：
 * 倍率为零显示「免费」，其余显示 `×1.00`。
 *
 * 倍率不是单价（DESIGN §3）：它缩放的是套餐的积分池，
 * 因此以比率形式渲染，绝不混进价格行里。
 */
export function formatRateMultiplier(rate: number, t: Translator): string {
    if (!Number.isFinite(rate)) return '—';
    if (rate === 0) return t('panel.freeModel');
    return `×${rate.toFixed(2)}`;
}

/** 通过 `window.*` key 本地化窗口 id，否则用供应商标签。 */
export function windowLabel(window: QuotaWindow, t: Translator): string {
    const key = `window.${window.id}`;
    if (t.has(key)) return t(key);
    return window.label === window.id ? window.id : window.label;
}

/** 折叠的供应商头部内联显示的窗口摘要最大条数。 */
const MAX_COLLAPSED_SUMMARIES = 2;

/** 折叠的供应商头部的一条可读窗口摘要条目。 */
export interface CollapsedSummaryEntry {
    key: string;
    label: string;
    text: string;
    overPace: boolean;
}

/**
 * 按供应商原始窗口顺序排列的可读窗口值。
 *
 * - `rate`：`rowAxisView(window, nowMs, mode).fillPercent` 经
 *   `formatWindowPercent` 格式化 —— 与展开行 `trailing` 百分比
 *   在同一 `mode` 下（含 2×2 读数轴与配速回退）完全一致的
 *   数字、精度与读数。
 *   没有可读 `fillPercent` 的窗口跳过。
 * - `balance`：`remaining` 为有限数时用 `formatAmount(window, t)`；
 *   否则跳过（绝不把孤零零的「—」渲染成假的摘要值）。
 */
export function collapsedSummaryEntries(
    windows: readonly QuotaWindow[],
    nowMs: number,
    mode: RowReading,
    t: Translator,
    providerId = '',
): CollapsedSummaryEntry[] {
    const entries: CollapsedSummaryEntry[] = [];
    for (let index = 0; index < windows.length; index++) {
        const window = windows[index];
        if (window === undefined) continue;
        const label = windowLabel(window, t);
        const key = `${window.id}:${String(index)}`;
        if (window.kind === 'balance') {
            if (window.remaining !== undefined && Number.isFinite(window.remaining)) {
                entries.push({ key, label, text: formatAmount(window, t), overPace: false });
            }
            continue;
        }
        const fillPercent = rowAxisView(window, nowMs, mode).fillPercent;
        if (fillPercent !== undefined && Number.isFinite(fillPercent)) {
            entries.push({
                key,
                label,
                text: formatWindowPercent(window, fillPercent, providerId),
                overPace: isHotWindow(window, nowMs),
            });
        }
    }
    return entries;
}

/**
 * 渲染折叠头部摘要的视觉项（`text` + 紧凑的 `·` 分隔符），
 * 最多两条，还有更多有效窗口时其后跟 `+N`。
 *
 * 纯装饰（`aria-hidden="true"`，自身没有 `title`/`aria-label`）：
 * 头部的尾部区域是 `pointer-events: none`，其子元素永远收不到
 * 悬停，普通的 span 也无法为辅助技术命名。披露信息放在头部
 * `<button>` 上 —— 它是悬停/指针测试命中的元素、也是手风琴的
 * 可访问名称 —— 而按压它仍然切换该行。
 *
 * 没有可摘要的内容时返回 null，因此不会渲染空的摘要标签。
 */
function collapsedSummaryNode(entries: readonly CollapsedSummaryEntry[]): ReactElement | null {
    if (entries.length === 0) return null;
    const shown = entries.slice(0, MAX_COLLAPSED_SUMMARIES);
    const hiddenCount = entries.length - shown.length;
    return (
        <span className="quota-board__summary" aria-hidden="true">
            {shown.map((entry, index) => (
                <Fragment key={entry.key}>
                    {index === 0 ? null : <span className="quota-board__summary-sep" aria-hidden="true">·</span>}
                    <span className="quota-board__summary-item" data-over-pace={entry.overPace ? 'true' : 'false'}>{entry.text}</span>
                </Fragment>
            ))}
            {hiddenCount > 0 ? (
                <>
                    <span className="quota-board__summary-sep" aria-hidden="true">·</span>
                    <span className="quota-board__summary-more">
                        +
                        {hiddenCount}
                    </span>
                </>
            ) : null}
        </span>
    );
}

/** title 提示框用的原始百分比：默认 1 位小数，或用窗口自己的精度。 */
function rawPercent(value: number | undefined, decimals?: 1 | 2): string {
    if (value === undefined || !Number.isFinite(value)) return '—';
    if (decimals === 1 || decimals === 2) return fixedTrimmed(Math.max(0, Math.min(100, value)), decimals);
    return String(Math.round(value * 10) / 10);
}

/** 单行的 props。 */
export interface QuotaRowProps {
    window: QuotaWindow;
    /** 所属供应商 id（同时是身份色的 key）。 */
    providerId: string;
    nowMs: number;
    t: Translator;
    locale: string;
    /** 本行显示的轴 × 口径读数。 */
    mode: RowReading;
    /** 看板级的重置时刻模式（默认：绝对）。 */
    resetTimeMode?: ResetTimeMode;
    /** 切换看板级的重置时刻模式（必需：每个按钮都必须能用）。 */
    onToggleResetTimeMode: () => void;
    /** 是否为该供应商块的最后一个窗口且后面不再跟价格/倍率块（末行进度条底边距归零，块间距统一交给供应商间距）。 */
    isLastWindow?: boolean;
}

/**
 * 进度百分比自定义 tooltip 的正文：时钟事实与两个剩余数字。
 *
 * 刻意与显示模式无关：行自身的读数从不改变，
 * 所以它的 tooltip 一次性解释两个比率，
 * 而不是在开关变化时就重新给自己贴标签。
 */
export function rowPercentTooltipText(
    window: QuotaWindow,
    nowMs: number,
    t: Translator,
    mode: RowReading,
    providerId: string,
): string | undefined {
    const pace = paceOf(window, nowMs);
    const used = window.usedPercent;
    const decimals = percentDecimalsForWindow(window, providerId);
    const parts: string[] = [];
    if (used === undefined || !Number.isFinite(used)) return undefined;
    if (mode.scale === 'pace') {
    // pace 读数就是进度条自身的值；tooltip 说明它来自哪两个原始轴，
    // 以及不得不回退时的原因。
        if (pace === undefined || pace <= 0) {
            parts.push(t('panel.paceFallbackHint'));
        }
        else {
            parts.push(t('panel.paceHint', { used: rawPercent(used, decimals), pace: rawPercent(pace * 100) }));
            const view = remainingView(window, nowMs, 'pace');
            parts.push(t('panel.paceAxisHint', {
                paceLeft: rawPercent((view.ratio ?? 0) * 100, decimals),
                paceSpent: rawPercent(100 - (view.ratio ?? 0) * 100, decimals),
                used: rawPercent(used, decimals),
            }));
        }
        return parts.join(' · ');
    }
    if (pace === undefined) {
        parts.push(t('panel.paceFallbackHint'));
    }
    else {
    // 两个原始数字都留在 title 里：进度条/配速线一对是用量轴，
    // 两个剩余值分别是另外的读数轴。
        parts.push(t('panel.paceHint', { used: rawPercent(used, decimals), pace: rawPercent(pace * 100) }));
        parts.push(t('panel.paceRemainingHint', {
            full: rawPercent(100 - used, decimals),
            paceLeft: rawPercent((remainingView(window, nowMs, 'pace').ratio ?? 0) * 100),
        }));
    }
    return parts.join(' · ');
}

/** 一条用量行。 */
export function QuotaRow({
    window,
    providerId,
    nowMs,
    t,
    locale,
    mode,
    resetTimeMode = DEFAULT_RESET_TIME_MODE,
    onToggleResetTimeMode,
    isLastWindow = false,
}: QuotaRowProps) {
    const label = windowLabel(window, t);

    if (window.kind === 'balance') {
        return (
            <div className="quota-board__row" data-kind="balance" data-provider={providerId}>
                <div data-session-panel-row="">
                    <span data-row-part="body">
                        <span data-row-part="icon" aria-hidden="true" />
                        <span data-row-part="lines">
                            <span data-row-part="content">{label}</span>
                            {window.usedPercent === undefined || !Number.isFinite(window.usedPercent) ? null : (
                                <span data-row-part="detail">{formatWindowPercent(window, window.usedPercent, providerId)}</span>
                            )}
                        </span>
                    </span>
                    <span data-row-part="trailing">
                        <span className="quota-board__row-amount">{formatAmount(window, t)}</span>
                    </span>
                </div>
            </div>
        );
    }

    // 只做一次有效性检查：标签与倒计时都只从有效的 Date 派生。
    const resetDate = validResetDate(window.resetAtMs);
    const resetAtMs = resetDate === undefined ? 0 : resetDate.getTime();
    const fullReset = resetDate === undefined ? undefined : formatReset(resetAtMs, locale);
    const shortReset = resetDate === undefined ? '' : shortDateText(resetDate);
    const resetText = fullReset === undefined
        ? undefined
        : resetTimeMode === 'relative'
            ? t('panel.resetsIn', { duration: formatRelativeCountdown(resetAtMs - nowMs, locale) })
            : t('panel.resetsAt', { time: shortReset });
    const overPace = isHotWindow(window, nowMs);
    // 填充与标记来自同一次调用，因此永远不会落在不同的轴上。
    const axis = rowAxisView(window, nowMs, mode);
    const tooltipText = rowPercentTooltipText(window, nowMs, t, mode, providerId);

    // 单行结构（没有 `lines`/`detail`）：宿主 `body` 只有在其内部存在
    // `detail` 部分时才切换为两行几何。窗口标签与尾部百分比是
    // `flex: none`；重置文本是唯一可收缩的项。
    return (
        <div className="quota-board__row" data-kind="rate" data-provider={providerId}>
            <div data-session-panel-row="">
                <span data-row-part="body">
                    <span data-row-part="icon" aria-hidden="true" />
                    <span className="quota-board__window-label" data-row-part="content">{label}</span>
                    {resetText === undefined ? (
                        <span className="quota-board__reset quota-board__reset--static">{t('panel.noReset')}</span>
                    ) : (
                        <button
                            type="button"
                            className="quota-board__reset"
                            data-reset-mode={resetTimeMode}
                            title={fullReset}
                            aria-label={`${resetText} · ${t(resetTimeMode === 'absolute' ? 'panel.showRelativeReset' : 'panel.showAbsoluteReset')}`}
                            onClick={() => onToggleResetTimeMode?.()}
                        >
                            {resetText}
                        </button>
                    )}
                </span>
                <span data-row-part="trailing">
                    <PercentTooltip
                        text={tooltipText}
                        overPace={overPace}
                        view={`${mode.axis}+${mode.scale}`}
                    >
                        {formatWindowPercent(window, axis.fillPercent, providerId)}
                    </PercentTooltip>
                </span>
            </div>
            <div
                className={isLastWindow && window.blocked !== true ? 'quota-board__bar quota-board__bar--last' : 'quota-board__bar'}
                role="progressbar"
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={axis.fillPercent === undefined ? undefined : Math.round(axis.fillPercent)}
            >
                <div
                    className="quota-board__bar-fill"
                    data-over-pace={overPace ? 'true' : 'false'}
                    style={{ width: `${String(axis.fillPercent ?? 0)}%` }}
                />
                {axis.linePercent === undefined ? null : (
                    <div
                        className="quota-board__pace"
                        data-testid="pace-marker"
                        // 与填充放在同一根轴上（见 rowAxisView）：usage 模式下
                        // 是已过时间，left 模式下是应该剩余的比例。
                        style={{ left: `${String(Math.round(axis.linePercent * 10) / 10)}%` }}
                        aria-hidden="true"
                    />
                )}
            </div>
            {window.blocked === true ? <span className="quota-board__provider-error">{t('panel.exhausted')}</span> : null}
        </div>
    );
}

/** 单个供应商块的 props。 */
export interface ProviderBlockProps {
    provider: ProviderQuota;
    nowMs: number;
    t: Translator;
    locale: string;
    maxPricingRows: number;
    /** 该供应商的行是否折叠（ARIA 手风琴）。 */
    collapsed: boolean;
    onToggleCollapsed(providerId: string): void;
    /** 各行显示的轴 × 口径读数。 */
    mode: RowReading;
    /** 所有限额窗口行共用的看板级重置时刻模式（默认：绝对）。 */
    resetTimeMode?: ResetTimeMode;
    /** 切换看板级的重置时刻模式（必需：传给每一行）。 */
    onToggleResetTimeMode: () => void;
}

/**
 * 供应商折叠箭头：与 DSH 官方 `IconChevronDownOutlineRegular` / `IconChevronRightOutlineRegular`
 * 完全相同的输出结构——引用 `ui-theme` 维护的官方 SVG sprite 符号（1px 圆角描边轮廓箭头），
 * 不用文字实心三角 `▾`/`▸`，主题替换 sprite 时也能跟随；折叠指向右、展开指向下（同宿主分栏头）。
 */
function ProviderCaret({ collapsed }: { collapsed: boolean }) {
    const iconId = collapsed ? 'dsw-icon-chevron-right-outline-regular' : 'dsw-icon-chevron-down-outline-regular';
    return (
        <span className="quota-board__provider-caret" aria-hidden="true">
            <svg width="14" height="14" data-icon={iconId} aria-hidden="true">
                <use href={`#${iconId}`} />
            </svg>
        </span>
    );
}

/**
 * 单个供应商块：一个 Session 面板行头部（切换其窗口与价格），
 * 后面跟着这些行。它不是独立的浮动卡片 —— Session 面板已经
 * 拥有表面，所以头部是面板的原生行之一，
 * 详情行使用面板的字级体系。
 */
export function ProviderBlock({
    provider,
    nowMs,
    t,
    locale,
    maxPricingRows,
    collapsed,
    onToggleCollapsed,
    mode,
    resetTimeMode = DEFAULT_RESET_TIME_MODE,
    onToggleResetTimeMode,
}: ProviderBlockProps) {
    const bodyId = useId();
    const summaryEntries = collapsedSummaryEntries(provider.windows, nowMs, mode, t, provider.providerId);
    const badges = provider.badges ?? [];
    const warnings = provider.warnings ?? [];
    // 披露信息放在可命中测试、有名称的头部按钮上（尾部区域是
    // pointer-events:none）。保留展开动作 + 供应商名，并列出
    // 每一个有效窗口的 `label=value`（包括藏在「+N」后面的）。
    // 已展开或没有摘要的头部保留其原有 title 与隐式名称。
    const headerSummaryTitle = collapsed && summaryEntries.length > 0
        ? `${t('panel.expand', { name: provider.displayName })} · ${summaryEntries.map(entry => `${entry.label}=${entry.text}`).join(' · ')}`
        : undefined;
    const pricing: PricingRow[] = provider.pricing ?? [];
    const shown = pricing.slice(0, maxPricingRows);
    const multipliers: RateMultiplier[] = provider.rateMultipliers ?? [];
    const shownRates = multipliers.slice(0, MAX_RATE_MULTIPLIERS);
    // 窗口后面若还有价格或倍率块，块尾是列表而不是进度条，bar 保持普通 4px 间距。
    const hasFooterAfterWindows = shown.length > 0 || shownRates.length > 0;
    const statusNote = provider.status === 'no-credential'
        ? t('panel.noCredential')
        : provider.status === 'no-api'
            ? t('panel.noApi')
            : undefined;
    // 身份色是为这棵子树注入的数据色；头部
    // 首字母标识读取这个自定义属性。
    const style = { '--qb-provider-color': providerColor(provider.providerId) } as CSSProperties;
    return (
        <div
            className="quota-board__provider"
            data-provider={provider.providerId}
            data-status={provider.status}
            style={style}
        >
            <div className="quota-board__provider-head" data-session-panel-row="">
                <button
                    type="button"
                    data-row-part="body"
                    aria-expanded={collapsed ? 'false' : 'true'}
                    aria-controls={bodyId}
                    aria-label={headerSummaryTitle}
                    title={headerSummaryTitle ?? (collapsed ? t('panel.expand', { name: provider.displayName }) : t('panel.collapse', { name: provider.displayName }))}
                    onClick={() => onToggleCollapsed(provider.providerId)}
                >
                    <span data-row-part="icon" aria-hidden="true">
                        <span className="quota-board__monogram">{provider.displayName.slice(0, 1).toUpperCase()}</span>
                    </span>
                    <span data-row-part="content">
                        <span className="quota-board__provider-name" title={provider.providerId}>{provider.displayName}</span>
                    </span>
                </button>
                {badges.length === 0 ? null : (
                    <span className="quota-board__badges">
                        {badges.map(badge => (
                            <BadgeTooltip key={badge.id} badge={badge} />
                        ))}
                    </span>
                )}
                <span data-row-part="trailing">
                    {collapsed ? collapsedSummaryNode(summaryEntries) : null}
                    <ProviderCaret collapsed={collapsed} />
                </span>
            </div>
            <div id={bodyId} hidden={collapsed} className="quota-board__provider-body">
                {statusNote === undefined ? null : <p className="quota-board__provider-note">{statusNote}</p>}
                {provider.error === undefined ? null : <p className="quota-board__provider-error">{provider.error}</p>}
                {warnings.map((warning, index) => (
                    <p key={`${String(index)}:${warning}`} className="quota-board__provider-warning">{warning}</p>
                ))}
                {provider.windows.map((window, index) => (
                    <QuotaRow
                        key={`${window.id}:${String(index)}`}
                        window={window}
                        providerId={provider.providerId}
                        nowMs={nowMs}
                        t={t}
                        locale={locale}
                        mode={mode}
                        resetTimeMode={resetTimeMode}
                        onToggleResetTimeMode={onToggleResetTimeMode}
                        isLastWindow={index === provider.windows.length - 1 && !hasFooterAfterWindows}
                    />
                ))}
                {shown.length === 0 ? null : (
                    <ul className="quota-board__pricing">
                        {shown.map(row => (
                            <li key={row.model}>
                                <span className="quota-board__pricing-model" title={row.model}>{row.model}</span>
                                <span className="quota-board__pricing-price">
                                    {`${formatNumber(row.inputPer1M)} / ${formatNumber(row.outputPer1M)} ${row.unit}`}
                                </span>
                            </li>
                        ))}
                        {pricing.length > shown.length ? (
                            <li className="quota-board__pricing-more">
                                {t('panel.pricingTruncated', { shown: String(shown.length), total: String(pricing.length) })}
                            </li>
                        ) : null}
                    </ul>
                )}
                {shownRates.length === 0 ? null : (
                // 倍率有自己带标题的块：倍率缩放的是套餐的
                // 积分池，不是每 token 价格，把两者放进同一个列表
                // 会错报模型的成本。
                    <div className="quota-board__rates">
                        <span className="quota-board__rates-title">{t('panel.rateMultipliers')}</span>
                        <ul className="quota-board__pricing">
                            {shownRates.map(row => (
                                <li key={row.model}>
                                    <span className="quota-board__pricing-model" title={row.model}>{row.model}</span>
                                    <span className="quota-board__pricing-price">{formatRateMultiplier(row.rate, t)}</span>
                                </li>
                            ))}
                            {multipliers.length > shownRates.length ? (
                                <li className="quota-board__pricing-more">
                                    {t('panel.pricingTruncated', { shown: String(shownRates.length), total: String(multipliers.length) })}
                                </li>
                            ) : null}
                        </ul>
                    </div>
                )}
            </div>
        </div>
    );
}
