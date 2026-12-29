/**
 * `query_model_quota` 在会话里的专用工具卡（keyed `tool.call.toolview`）。
 *
 * 折叠行与官方 `skill` 等工具行同构：图标 + 标题 + 摘要 + 展开箭头；
 * 展开后在结构化 meta 上渲染供应商/窗口/价格/倍率，
 * 无 meta（历史会话、错误结果、参数已滚出窗口、meta 被省略）时回退到
 * 原始输入/输出文本。不依赖任何 DSH Client 运行时包，样式只用宿主令牌。
 *
 * @module dsh-quota-board/client/QuotaToolRow
 */

import { useId } from 'react';
import type { ReactElement } from 'react';
import { formatRelativeCountdown } from '../core/format.js';
import type {
    ToolCardMeta,
    ToolCardMultiplier,
    ToolCardPricingRow,
    ToolCardProvider,
    ToolCardTruncation,
    ToolCardWindow,
} from '../core/tool-card-meta.js';
import { BadgeTooltip } from './BadgeTooltip.js';
import { QUOTA_TOOL_CSS } from './quota-tool-styles.js';
import {
    formatAmount,
    formatNumber,
    formatPercent,
    formatRateMultiplier,
    formatResetShort,
    formatWindowPercent,
} from './QuotaRow.js';
import { buildQuotaToolModel, cardTranslator, formatCardTime } from './quota-tool-view.js';
import type { CardTranslate, QuotaToolModel, QuotaToolState } from './quota-tool-view.js';

/** 工具卡组件从 owner props 消费的字段（其余字段由框架透传、这里忽略）。 */
export interface QuotaToolRowProps {
    phase: 'preparing' | 'start' | 'result';
    block: unknown;
    useDisclosure: () => {
        readonly expanded: boolean;
        readonly setExpanded: (open: boolean) => void;
        readonly toggle: () => void;
    };
    inspect?: (() => void) | undefined;
    t: CardTranslate;
    /** 当前激活 locale（由 main.tsx 的注册包装器注入）。 */
    locale: string;
}

const STATE_TEXT_KEYS: Partial<Record<QuotaToolState, string>> = {
    preparing: 'tool.state.preparing',
    running: 'tool.state.running',
    error: 'tool.state.failed',
    stopped: 'tool.state.stopped',
};

const PROVIDER_STATUS_KEYS: Record<ToolCardProvider['status'], string> = {
    'ok': 'tool.providerStatus.ok',
    'error': 'tool.providerStatus.error',
    'no-api': 'tool.providerStatus.noApi',
    'no-credential': 'tool.providerStatus.noCredential',
};

/** 与额度/仪表盘语义相符的自绘内联图标。 */
function QuotaGaugeIcon(): ReactElement {
    return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
            <path d="M2.75 11.25a5.25 5.25 0 1 1 10.5 0" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            <path d="M8 11.25 10.9 6.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            <circle cx="8" cy="11.25" r="1.05" fill="currentColor" />
        </svg>
    );
}

/** 与面板 fold caret 一致的宿主 SVG sprite 轮廓箭头。 */
function ToolCaret({ open }: { open: boolean }): ReactElement {
    const iconId = open ? 'dsw-icon-chevron-down-outline-regular' : 'dsw-icon-chevron-right-outline-regular';
    return (
        <svg width="14" height="14" data-icon={iconId} aria-hidden="true">
            <use href={`#${iconId}`} />
        </svg>
    );
}

/** 窗口标签本地化：优先随包 `window.*` 词条，否则退回窗口自己的标签。 */
function windowLabelFor(window: { id: string; label: string }, t: CardTranslate): string {
    const key = `window.${window.id}`;
    const localized = t(key);
    if (localized !== key) return localized;
    return window.label === window.id ? window.id : window.label;
}

/** 单个窗口行（余额行只显示金额，周期性窗口画已用条与配速线）。 */
function WindowRow({ window, providerId, t, locale, tr }: {
    window: ToolCardWindow;
    providerId: string;
    t: CardTranslate;
    locale: string;
    tr: ReturnType<typeof cardTranslator>;
}): ReactElement {
    const label = windowLabelFor(window, t);
    if (window.kind === 'balance') {
        return (
            <div className="quota-board__tool-window" data-kind="balance">
                <div className="quota-board__tool-window-line">
                    <span className="quota-board__tool-window-label">{label}</span>
                    {window.usedPercent !== undefined ? (
                        <span className="quota-board__tool-window-fact">
                            {t('tool.used', { percent: formatWindowPercent(window, window.usedPercent, providerId) })}
                        </span>
                    ) : null}
                    <span className="quota-board__tool-window-fact">{formatAmount(window, tr)}</span>
                </div>
            </div>
        );
    }
    const usedPercent = window.usedPercent;
    const overPace = window.overPace === true || (usedPercent !== undefined && usedPercent >= 100);
    const exhausted = usedPercent !== undefined && usedPercent >= 100;
    const fill = usedPercent === undefined ? 0 : Math.max(0, Math.min(100, usedPercent));
    const resetDate = window.resetAtMs === undefined ? undefined : formatResetShort(window.resetAtMs);
    const resetDuration = window.resetInMs === undefined
        ? undefined
        : formatRelativeCountdown(window.resetInMs, locale);
    return (
        <div className="quota-board__tool-window" data-kind="rate" data-over-pace={overPace ? 'true' : 'false'}>
            <div className="quota-board__tool-window-line">
                <span className="quota-board__tool-window-label">{label}</span>
                {usedPercent !== undefined ? (
                    <span className="quota-board__tool-window-fact">
                        {t('tool.used', { percent: formatWindowPercent(window, usedPercent, providerId) })}
                    </span>
                ) : null}
                {window.remaining !== undefined ? (
                    <span className="quota-board__tool-window-fact">
                        {t('tool.remaining', { amount: formatAmount(window, tr) })}
                    </span>
                ) : null}
                {window.pace !== undefined ? (
                    <span className="quota-board__tool-window-fact">
                        {t('tool.pace', { percent: formatPercent(window.pace * 100) })}
                    </span>
                ) : null}
                {overPace ? (
                    <span className="quota-board__tool-window-fact" data-over-pace="true">{t('tool.overPace')}</span>
                ) : null}
                {window.paceRemainingPercent !== undefined ? (
                    <span className="quota-board__tool-window-fact">
                        {t('tool.paceBudgetLeft', { percent: formatPercent(window.paceRemainingPercent) })}
                    </span>
                ) : null}
                {exhausted ? (
                    <span className="quota-board__tool-window-fact" data-over-pace="true">{t('panel.exhausted')}</span>
                ) : null}
            </div>
            <div
                className="quota-board__tool-bar"
                role="progressbar"
                aria-label={label}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={usedPercent === undefined ? undefined : Math.round(fill)}
            >
                <div
                    className="quota-board__tool-bar-fill"
                    data-over-pace={overPace ? 'true' : 'false'}
                    style={{ width: `${String(fill)}%` }}
                />
                {window.pace === undefined ? null : (
                    <div
                        className="quota-board__tool-pace-line"
                        style={{ left: `${String(Math.round(Math.max(0, Math.min(1, window.pace)) * 1000) / 10)}%` }}
                        aria-hidden="true"
                    />
                )}
            </div>
            <div className="quota-board__tool-window-foot">
                {resetDate === undefined ? (
                    <span>{t('panel.noReset')}</span>
                ) : (
                    <>
                        <span>{t('panel.resetsAt', { time: resetDate })}</span>
                        {resetDuration === undefined ? null : <span>{t('panel.resetsIn', { duration: resetDuration })}</span>}
                    </>
                )}
                {window.startIsEstimate === true ? <span>{t('tool.startEstimated')}</span> : null}
            </div>
        </div>
    );
}

function TruncationHint({ text }: { text: string }): ReactElement {
    return <p className="quota-board__tool-hint">{text}</p>;
}

function PricingSection({ rows, truncated, t }: {
    rows: ToolCardPricingRow[];
    truncated: ToolCardTruncation | undefined;
    t: CardTranslate;
}): ReactElement {
    return (
        <section className="quota-board__tool-section" aria-label={t('tool.section.pricing')}>
            <h4 className="quota-board__tool-section-title">{t('tool.section.pricing')}</h4>
            <div className="quota-board__tool-table-wrap">
                <table className="quota-board__tool-table">
                    <thead>
                        <tr>
                            <th>{t('tool.col.model')}</th>
                            <th>{t('tool.col.input')}</th>
                            <th>{t('tool.col.output')}</th>
                            <th>{t('tool.col.cacheRead')}</th>
                            <th>{t('tool.col.unit')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row, index) => (
                            <tr key={`${row.model}:${String(index)}`}>
                                <td className="quota-board__tool-model-cell" title={row.model}>
                                    <span>{row.model}</span>
                                    {row.source === undefined ? null : (
                                        <span
                                            className="quota-board__tool-source"
                                            title={t('tool.pricingSource', { source: row.source })}
                                        >
                                            {row.source}
                                        </span>
                                    )}
                                </td>
                                <td>{formatNumber(row.inputPer1M)}</td>
                                <td>{formatNumber(row.outputPer1M)}</td>
                                <td>{row.cacheReadPer1M === undefined ? '—' : formatNumber(row.cacheReadPer1M)}</td>
                                <td>{row.unit}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {truncated === undefined ? null : (
                <TruncationHint text={t('tool.truncatedPricing', { shown: truncated.shown, total: truncated.total })} />
            )}
        </section>
    );
}

function MultiplierSection({ rows, truncated, t }: {
    rows: ToolCardMultiplier[];
    truncated: ToolCardTruncation | undefined;
    t: CardTranslate;
}): ReactElement {
    const tr = cardTranslator(t);
    return (
        <section className="quota-board__tool-section" aria-label={t('tool.section.multipliers')}>
            <h4 className="quota-board__tool-section-title">{t('tool.section.multipliers')}</h4>
            <div className="quota-board__tool-table-wrap">
                <table className="quota-board__tool-table">
                    <thead>
                        <tr>
                            <th>{t('tool.col.model')}</th>
                            <th>{t('tool.col.multiplier')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row, index) => (
                            <tr key={`${row.model}:${String(index)}`}>
                                <td className="quota-board__tool-model-cell" title={row.model}>{row.model}</td>
                                <td>{formatRateMultiplier(row.rate, tr)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {truncated === undefined ? null : (
                <TruncationHint text={t('tool.truncatedMultipliers', { shown: truncated.shown, total: truncated.total })} />
            )}
        </section>
    );
}

function ProviderSection({ provider, t, locale, tr }: {
    provider: ToolCardProvider;
    t: CardTranslate;
    locale: string;
    tr: ReturnType<typeof cardTranslator>;
}): ReactElement {
    return (
        <section className="quota-board__tool-provider" data-provider={provider.providerId} data-status={provider.status}>
            <header className="quota-board__tool-provider-head">
                <span className="quota-board__tool-provider-name">{provider.displayName}</span>
                {provider.providerId === provider.displayName ? null : (
                    <span className="quota-board__tool-provider-id">{provider.providerId}</span>
                )}
                <span className="quota-board__tool-status" data-status={provider.status}>
                    {t(PROVIDER_STATUS_KEYS[provider.status])}
                </span>
                {provider.planName === undefined ? null : (
                    <span className="quota-board__tool-chip">{t('tool.plan', { name: provider.planName })}</span>
                )}
                {provider.credentialKind === undefined ? null : (
                    <span className="quota-board__tool-chip">{t('tool.credential', { kind: provider.credentialKind })}</span>
                )}
                {provider.badges?.map(badge => <BadgeTooltip key={badge.id} badge={badge} />)}
            </header>
            {provider.error === undefined ? null : <p className="quota-board__tool-error">{provider.error}</p>}
            {provider.warnings?.map((warning, index) => (
                <p key={`${String(index)}:${warning}`} className="quota-board__tool-warning">{warning}</p>
            ))}
            {provider.warningsTruncated === undefined ? null : (
                <TruncationHint
                    text={t('tool.truncatedWarnings', {
                        shown: provider.warningsTruncated.shown,
                        total: provider.warningsTruncated.total,
                    })}
                />
            )}
            {provider.badgesTruncated === undefined ? null : (
                <TruncationHint
                    text={t('tool.truncatedBadges', {
                        shown: provider.badgesTruncated.shown,
                        total: provider.badgesTruncated.total,
                    })}
                />
            )}
            {provider.windows.length === 0 ? null : (
                <div className="quota-board__tool-windows" aria-label={t('tool.section.readings')}>
                    {provider.windows.map((window, index) => (
                        <WindowRow
                            key={`${window.id}:${String(index)}`}
                            window={window}
                            providerId={provider.providerId}
                            t={t}
                            locale={locale}
                            tr={tr}
                        />
                    ))}
                </div>
            )}
            {provider.windowsTruncated === undefined ? null : (
                <TruncationHint
                    text={t('tool.truncatedWindows', {
                        shown: provider.windowsTruncated.shown,
                        total: provider.windowsTruncated.total,
                    })}
                />
            )}
            {provider.pricing === undefined || provider.pricing.length === 0 ? null : (
                <PricingSection rows={provider.pricing} truncated={provider.pricingTruncated} t={t} />
            )}
            {provider.rateMultipliers === undefined || provider.rateMultipliers.length === 0 ? null : (
                <MultiplierSection
                    rows={provider.rateMultipliers}
                    truncated={provider.rateMultipliersTruncated}
                    t={t}
                />
            )}
        </section>
    );
}

/** 结构化 meta 上的提示条目（隐藏数、点名未命中、价格省略、截断）。 */
export function metaNotices(meta: ToolCardMeta, t: CardTranslate): string[] {
    const notices: string[] = [];
    if (meta.hiddenProviders !== undefined && meta.hiddenProviders > 0) {
        notices.push(t('tool.hiddenProviders', { count: meta.hiddenProviders }));
    }
    if (meta.requestedProvider !== undefined && meta.totalProviders === 0) {
        notices.push(t('tool.noMatch', { provider: meta.requestedProvider }));
    }
    if (meta.pricingOmitted === true) notices.push(t('tool.pricingOmitted'));
    if (meta.providersTruncated !== undefined) {
        notices.push(t('tool.truncatedProviders', {
            shown: meta.providersTruncated.shown,
            total: meta.providersTruncated.total,
        }));
    }
    if (meta.providers.length === 0 && meta.totalProviders === 0 && meta.requestedProvider === undefined) {
        notices.push(t('tool.noReadings'));
    }
    return notices;
}

function InspectAction({ inspect, t }: { inspect: () => void; t: CardTranslate }): ReactElement {
    return (
        <div className="quota-board__tool-actions">
            <button type="button" className="quota-board__tool-inspect" onClick={inspect}>{t('tool.inspect')}</button>
        </div>
    );
}

function StructuredBody({ meta, t, locale, tr, inspect }: {
    meta: ToolCardMeta;
    t: CardTranslate;
    locale: string;
    tr: ReturnType<typeof cardTranslator>;
    inspect: (() => void) | undefined;
}): ReactElement {
    const notices = metaNotices(meta, t);
    return (
        <>
            <div className="quota-board__tool-meta-line">
                <span>{t('tool.generatedAt', { time: formatCardTime(meta.generatedAtMs, locale) })}</span>
                <span>{t('tool.summary.providers', { count: meta.totalProviders })}</span>
            </div>
            {notices.length === 0 ? null : (
                <ul className="quota-board__tool-notices">
                    {notices.map(notice => <li key={notice}>{notice}</li>)}
                </ul>
            )}
            {meta.providers.map((provider, index) => (
                <ProviderSection
                    key={`${provider.providerId}:${String(index)}`}
                    provider={provider}
                    t={t}
                    locale={locale}
                    tr={tr}
                />
            ))}
            {inspect === undefined ? null : <InspectAction inspect={inspect} t={t} />}
        </>
    );
}

function RawSection({ label, text, error }: { label: string; text: string; error: boolean }): ReactElement {
    return (
        <section className="quota-board__tool-raw-section" aria-label={label}>
            <div className="quota-board__tool-raw-label">{label}</div>
            <pre className="quota-board__tool-raw" data-error={error || undefined}>{text}</pre>
        </section>
    );
}

function FallbackBody({ model, t, inspect }: {
    model: QuotaToolModel;
    t: CardTranslate;
    inspect: (() => void) | undefined;
}): ReactElement {
    return (
        <>
            {model.argsText === undefined ? null : (
                <RawSection label={t('tool.section.input')} text={model.argsText} error={false} />
            )}
            {model.outputText === undefined ? null : (
                <RawSection
                    label={t('tool.section.output')}
                    text={model.outputText}
                    error={model.state === 'error'}
                />
            )}
            {inspect === undefined ? null : <InspectAction inspect={inspect} t={t} />}
        </>
    );
}

/**
 * 渲染一次 `query_model_quota` 调用的工具卡。
 *
 * @param props keyed toolview owner props（phase/block/useDisclosure/inspect）、
 *   locale 座位（`t`）与当前激活 locale。
 * @returns 折叠行与可展开的结构化/回退正文。
 */
export function QuotaToolRow(props: QuotaToolRowProps): ReactElement {
    const { phase, block, useDisclosure, inspect, t, locale } = props;
    const disclosure = useDisclosure();
    const bodyId = useId();
    const model = buildQuotaToolModel({ phase, block, t });
    const open = model.expandable && disclosure.expanded;
    const tr = cardTranslator(t);
    const stateTextKey = STATE_TEXT_KEYS[model.state];
    const tone = model.state === 'error' ? 'error' : model.state === 'stopped' ? 'stopped' : undefined;
    const row = (
        <>
            <span className="quota-board__tool-icon" aria-hidden="true"><QuotaGaugeIcon /></span>
            <span className="quota-board__tool-title">{t('tool.title')}</span>
            {model.summary === undefined ? null : (
                <>
                    <span className="quota-board__tool-sep" aria-hidden="true" />
                    <span className="quota-board__tool-summary" data-tone={tone}>{model.summary}</span>
                </>
            )}
            {model.expandable ? (
                <span className="quota-board__tool-caret" aria-hidden="true"><ToolCaret open={open} /></span>
            ) : null}
        </>
    );
    return (
        <div
            className="quota-board__tool"
            data-tool="query_model_quota"
            data-state={model.state}
            data-inspect-scope
        >
            <style>{QUOTA_TOOL_CSS}</style>
            {stateTextKey === undefined ? null : (
                <span className="quota-board__tool-sr">{t(stateTextKey)}</span>
            )}
            {model.expandable ? (
                <button
                    type="button"
                    className="quota-board__tool-row"
                    aria-expanded={open}
                    aria-controls={bodyId}
                    onClick={disclosure.toggle}
                >
                    {row}
                </button>
            ) : (
                <div className="quota-board__tool-row">{row}</div>
            )}
            {open ? (
                <div id={bodyId} className="quota-board__tool-body">
                    {model.state === 'ok' && model.meta !== undefined ? (
                        <StructuredBody meta={model.meta} t={t} locale={locale} tr={tr} inspect={inspect} />
                    ) : (
                        <FallbackBody model={model} t={t} inspect={inspect} />
                    )}
                </div>
            ) : null}
        </div>
    );
}
