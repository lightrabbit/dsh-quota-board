/**
 * 作为 Session 面板分栏的额度看板。
 *
 * DSH 0.3.0 的 Session 面板拥有浮层容器、其停靠/浮层位置、分栏标题、
 * 折叠手势与行样式。本组件只提供分栏主体：一行紧凑的控制区
 * （新鲜度、两个读数开关、刷新），
 * 随后是每个供应商一行原生外观的行，
 * 每个限额窗口一行并配一条进度条。
 * 不再有浮动触发器、对话框、拖拽几何或独立的面板表面 ——
 * 看板就放在用户本就习惯查看会话信息的地方。
 *
 * store 仍随 Client 半启动（这样首次打开就有数据），
 * 分栏挂载时会触发一次额外读取，让时间戳保持新鲜。
 *
 * @module dsh-quota-board/client/QuotaPanel
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ProviderBlock } from './QuotaRow.js';
import { createTranslator } from './messages.js';
import type { Translator } from './messages.js';
import { buildTitleSummaryItems, SectionTitleExtras } from './SectionTitleExtras.js';
import {
    flipAxis,
    flipResetTimeMode,
    flipScale,
    readStoredCollapse,
    readStoredDisplayMode,
    readStoredResetTimeMode,
    writeStoredCollapse,
    writeStoredDisplayMode,
    writeStoredResetTimeMode,
} from './panel-prefs.js';
import type { ClientStorage, DisplayMode, ResetTimeMode } from './panel-prefs.js';
import type { QuotaStore } from './store.js';
import { PANEL_CSS } from './styles.js';

/** 单个供应商块最多渲染的价格行数。 */
export const PANEL_MAX_PRICING = 6;

/** 两个开关按当前状态对应的 locale key。 */
const AXIS_LABEL_KEYS = { used: 'panel.modeUsage', left: 'panel.modeLeft' } as const;
const SCALE_LABEL_KEYS = { full: 'panel.modeFull', pace: 'panel.modePace' } as const;
/** 点击每个开关将产生的效果（用作按钮的 title）。 */
const AXIS_NEXT_KEYS = { used: 'panel.switchToLeft', left: 'panel.switchToUsage' } as const;
const SCALE_NEXT_KEYS = { full: 'panel.switchToPace', pace: 'panel.switchToFull' } as const;

/** 分栏组件的 props。 */
export interface QuotaPanelProps {
    store: QuotaStore;
    storage?: ClientStorage;
    /** 是否在标题旁显示 GitHub 仓库图标（来自设置项 `showGithubLink` 的热同步值，默认显示）。 */
    showGithubLink?: boolean;
}

function formatSecondsAgo(seconds: number, t: Translator): string {
    if (seconds < 5) return t('panel.updatedJustNow');
    return t('panel.updated', { seconds: String(seconds) });
}

/** Session 面板分栏的主体。 */
export function QuotaPanel({ store, storage, showGithubLink = true }: QuotaPanelProps) {
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
    const t = useMemo(() => createTranslator(state.locale), [state.locale]);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [collapsed, setCollapsed] = useState<string[]>(() => readStoredCollapse(storage));
    const [mode, setMode] = useState<DisplayMode>(() => readStoredDisplayMode(storage));
    const [resetTimeMode, setResetTimeMode] = useState<ResetTimeMode>(() => readStoredResetTimeMode(storage));

    // 分栏挂载期间持续走时钟：新鲜度时间戳是相对值，
    // 配速线也是当下时刻的函数。
    useEffect(() => {
        const timer = setInterval(() => setNowMs(Date.now()), 10_000);
        return () => clearInterval(timer);
    }, []);

    // 面板刚挂载（用户打开了 Session 面板）：不等下一轮轮询再读一次，
    // 免得时间戳最多落后 30 秒。
    useEffect(() => {
        store.open();
    }, [store]);

    const toggleCollapsed = useCallback((providerId: string) => {
        setCollapsed((previous) => {
            const next = previous.includes(providerId)
                ? previous.filter(id => id !== providerId)
                : [...previous, providerId];
            writeStoredCollapse(storage, next);
            return next;
        });
    }, [storage]);

    /** 提交一次开关切换，另一个开关保持原样不动。 */
    const applyReading = useCallback((update: (current: DisplayMode) => DisplayMode) => {
        setMode((current) => {
            const next = update(current);
            if (next.axis === current.axis && next.scale === current.scale) return current;
            writeStoredDisplayMode(storage, next);
            return next;
        });
    }, [storage]);

    // 所有重置时刻按钮共用一个开关：点击任何一行都会翻转整个看板的
    // 绝对 ↔ 相对模式并持久化。倒计时直接读上面已有的 10 秒 `nowMs`
    // 心跳 —— 不需要额外的定时器。
    const toggleResetTimeMode = useCallback(() => {
        setResetTimeMode((current) => {
            const next = flipResetTimeMode(current);
            writeStoredResetTimeMode(storage, next);
            return next;
        });
    }, [storage]);

    const providers = state.snapshot.providers;
    // 有读数（ok）或有值得查看的失败的供应商单独成行；没有读数
    // （无 API / 无凭据）的行不再占用面板底部行，移入标题悬停 tooltip。
    const listedProviders = providers.filter(provider => provider.status === 'ok' || provider.status === 'error');
    const secondsAgo = Math.max(0, Math.round((nowMs - state.snapshot.generatedAtMs) / 1000));
    const stale = state.phase === 'error';
    const summaryItems = useMemo(
        () => buildTitleSummaryItems(providers, state.locale, t),
        [providers, state.locale, t],
    );
    // 全部供应商都是无凭据/无接口时，正文没有窗口行可画：隐藏无意义的读数开关，
    // 用一行紧凑引导告诉用户去悬停标题（不把红框计数搬回正文，也不留一片空白）。
    const showEmptySummaryHint = listedProviders.length === 0
        && summaryItems.length > 0
        && state.phase !== 'loading'
        && state.error === undefined;
    // SectionTitleExtras 只返回 portal，不产生 slot 内占位 DOM；
    // 因此空看板返回它时主体仍为空，宿主照常隐藏整个空分栏。
    const titleExtras = (
        <SectionTitleExtras
            githubLabel={t('section.githubLink')}
            githubHint={t('section.githubHideHint')}
            items={summaryItems}
            showGithubLink={showGithubLink}
        />
    );
    // 既没有供应商也没有失败的看板无话可说，不在 slot 里渲染主体。
    if (providers.length === 0 && state.phase !== 'loading' && state.error === undefined) return titleExtras;

    return (
        <>
            {titleExtras}
            <div className="quota-board__section">
                <style>{PANEL_CSS}</style>
                <div className="quota-board__meta">
                    <span className="quota-board__stamp" data-stale={stale ? 'true' : 'false'}>
                        {state.phase === 'loading' ? t('panel.loading') : stale ? t('panel.stale') : formatSecondsAgo(secondsAgo, t)}
                    </span>
                    {/* 两个相互独立的开关，不是三选一：第一个切换
            轴，第二个切换口径，互不干扰。
            每个按钮显示的是它当前所处的状态。 */}
                    {showEmptySummaryHint ? null : (
                        <div className="quota-board__mode-group" role="group" aria-label={t('panel.modeGroupLabel')}>
                            <button
                                type="button"
                                className="quota-board__mode-toggle"
                                aria-label={`${t(AXIS_LABEL_KEYS[mode.axis])} · ${t(AXIS_NEXT_KEYS[mode.axis])}`}
                                data-switch="axis"
                                data-value={mode.axis}
                                data-active={mode.axis === 'left' ? 'true' : 'false'}
                                title={t(AXIS_NEXT_KEYS[mode.axis])}
                                onClick={() => applyReading(flipAxis)}
                            >
                                {t(AXIS_LABEL_KEYS[mode.axis])}
                            </button>
                            <button
                                type="button"
                                className="quota-board__mode-toggle"
                                aria-label={`${t(SCALE_LABEL_KEYS[mode.scale])} · ${t(SCALE_NEXT_KEYS[mode.scale])}`}
                                data-switch="scale"
                                data-value={mode.scale}
                                data-active={mode.scale === 'pace' ? 'true' : 'false'}
                                title={t(SCALE_NEXT_KEYS[mode.scale])}
                                onClick={() => applyReading(flipScale)}
                            >
                                {t(SCALE_LABEL_KEYS[mode.scale])}
                            </button>
                        </div>
                    )}
                    <button
                        type="button"
                        className="quota-board__refresh"
                        disabled={state.refreshing}
                        onClick={() => {
                            void store.refresh();
                        }}
                    >
                        {state.refreshing ? t('panel.refreshing') : t('panel.refresh')}
                    </button>
                </div>
                {state.error === undefined ? null : (
                    <p className="quota-board__notice quota-board__notice--error" role="status">{t('panel.error', { message: state.error })}</p>
                )}
                {state.phase === 'loading' && providers.length === 0 ? (
                    <p className="quota-board__notice" role="status">{t('panel.loading')}</p>
                ) : null}
                {showEmptySummaryHint ? (
                    <p className="quota-board__notice" role="status">{t('panel.emptyUnconfigured')}</p>
                ) : null}
                {listedProviders.map(provider => (
                    <ProviderBlock
                        key={provider.providerId}
                        provider={provider}
                        nowMs={nowMs}
                        t={t}
                        locale={state.locale}
                        maxPricingRows={PANEL_MAX_PRICING}
                        collapsed={collapsed.includes(provider.providerId)}
                        onToggleCollapsed={toggleCollapsed}
                        mode={mode}
                        resetTimeMode={resetTimeMode}
                        onToggleResetTimeMode={toggleResetTimeMode}
                    />
                ))}
            </div>
        </>
    );
}
