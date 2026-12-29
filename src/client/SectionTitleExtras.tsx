/**
 * 会话面板「额度面板」标题区的轻量增强：标题文字后的 GitHub 小图标，
 * 以及悬停/聚焦标题文字时展示未配置供应商汇总（计数 + 具体名称）的 tooltip。
 *
 * 为什么不用 `section.actions`：宿主只把 label 当纯文本渲染，而 `section.actions`
 * 渲染在标题行最右端（折叠箭头之后），且在非 Environment 分栏悬停时会被拖拽手柄
 * 替换为不可见（`--section-trailing-visibility: hidden`），放链接图标既不在标题文字
 * 后面、也无法在悬停时点击。
 *
 * 这里的做法只面向本插件自己的分栏（`data-session-panel-section="quota-board"`）：
 * - GitHub `<a>` 用 React portal 挂进本分栏 `<h2>` 末尾，参与原生 flex 排布，
 *   紧跟标题文字；卸载时 React 自动移除该节点，不改动宿主属性或类名。
 * - tooltip 参考元素设为标题折叠按钮，浮层经 `FloatingPortal` 挂到 `document.body`
 *   并用 `Floating UI` 定位；只在按钮上挂原生事件监听并在卸载时全部摘除。
 * - 组件在分栏主体里不渲染任何占位 DOM（只返回 portal），因此空看板时宿主按
 *   「slot 内容为空」隐藏整个分栏的行为完全不变。
 *
 * @module dsh-quota-board/client/SectionTitleExtras
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { autoUpdate, flip, FloatingPortal, offset, shift, size, useFloating } from '@floating-ui/react';
import type { ProviderQuota } from '../core/types.js';
import { createTranslator } from './messages.js';
import type { QuotaLocale, Translator } from './messages.js';
import { summarizeProviderNames } from './notices.js';

/** 仓库地址（标题后小广告图标的跳转目标）。 */
export const GITHUB_REPO_URL = 'https://github.com/lightrabbit/dsh-quota-board';
/** 悬停标题多久后打开汇总 tooltip（毫秒）。 */
export const TITLE_TOOLTIP_OPEN_DELAY_MS = 200;
/** 指针离开标题后延迟关闭 tooltip（毫秒），避免扫过边缘时闪烁。 */
export const TITLE_TOOLTIP_CLOSE_DELAY_MS = 100;
/** 标题 tooltip 每组最多列出的供应商名称数（保留「等 N 家」后缀，避免长浮层遮住半块面板）。 */
export const TITLE_TOOLTIP_NAME_LIMIT = 10;
/** tooltip 最大宽度上限（像素）；实际还会被本分栏宽度与视口宽度收窄。 */
const TITLE_TOOLTIP_MAX_WIDTH = 320;
/** tooltip 最小宽度下限（像素），仅在极窄分栏兜底。 */
const TITLE_TOOLTIP_MIN_WIDTH = 120;
/** tooltip 最小高度下限（像素）。 */
const TITLE_TOOLTIP_MIN_HEIGHT = 80;
/** tooltip 与标题按钮之间的间距（像素）。 */
const TITLE_TOOLTIP_GAP = 6;
/** tooltip 与视口边缘的最小留白（像素）。 */
const TITLE_TOOLTIP_VIEWPORT_PADDING = 8;

/** 一条未配置供应商汇总：计数主行 + 可选的具体名称副行。 */
export interface TitleSummaryItem {
    /** 如 `7 个供应商无凭据` / `33 个供应商没有额度接口`。 */
    countText: string;
    /** 折叠的具体供应商显示名（有上限截断）；为空时省略副行。 */
    namesText?: string;
}

/** {@link TitleGithubLink} 的 props。 */
export interface TitleGithubLinkProps {
    /** 链接的可访问名称与原生提示。 */
    label: string;
    /** 目标地址，默认本插件仓库。 */
    url?: string;
}

/** {@link TitleSummaryTooltipContent} 的 props。 */
export interface TitleSummaryTooltipContentProps {
    /** 要展示的汇总条目（顺序：无凭据在前，无额度接口在后）。 */
    items: readonly TitleSummaryItem[];
}

/** {@link SectionTitleExtras} 的 props。 */
export interface SectionTitleExtrasProps {
    /** 汇总条目；为空时悬停标题不弹出空 tooltip。 */
    items: readonly TitleSummaryItem[];
    /** GitHub 图标链接的提示文案。 */
    githubLabel: string;
    /** 本分栏 id，默认 `quota-board`。 */
    sectionId?: string;
}

/**
 * 把无凭据与无额度接口的供应商构建为标题 tooltip 条目。
 *
 * 与旧的面板底部 `<p>` 文案完全一致地复用 `panel.noCredentialCount` 和
 * `panel.noApiCount`，具体名称继续走 `summarizeProviderNames` 的有界截断，
 * 标题 tooltip 每组最多写 `TITLE_TOOLTIP_NAME_LIMIT` 个名称再加「等 N 家」，
 * 让浮层本身也保持紧凑；计数口径与旧面板底部汇总完全一致。
 *
 * @param providers 当前快照中的全部供应商。
 * @param locale 当前语言（决定名称分隔符与截断后缀）。
 * @param t 翻译器；缺省按 `locale` 创建。
 * @returns 非空分组对应的条目列表（没有隐藏行时为空数组）。
 */
export function buildTitleSummaryItems(
    providers: readonly ProviderQuota[],
    locale: QuotaLocale,
    t: Translator = createTranslator(locale),
): TitleSummaryItem[] {
    const withoutCredential = providers.filter(provider => provider.status === 'no-credential');
    const withoutApi = providers.filter(provider => provider.status === 'no-api');
    const items: TitleSummaryItem[] = [];
    if (withoutCredential.length > 0) {
        const namesText = summarizeProviderNames(withoutCredential.map(provider => provider.displayName), locale, TITLE_TOOLTIP_NAME_LIMIT);
        items.push({
            countText: t('panel.noCredentialCount', { count: String(withoutCredential.length) }),
            ...(namesText !== '' ? { namesText } : {}),
        });
    }
    if (withoutApi.length > 0) {
        const namesText = summarizeProviderNames(withoutApi.map(provider => provider.displayName), locale, TITLE_TOOLTIP_NAME_LIMIT);
        items.push({
            countText: t('panel.noApiCount', { count: String(withoutApi.length) }),
            ...(namesText !== '' ? { namesText } : {}),
        });
    }
    return items;
}

/**
 * 标题文字后的 GitHub 原版图标链接（12px 官方 Mark：实心圆底 + 内部镂空猫形，与 12px 标题文字字号一致）。
 *
 * @param props 链接属性。
 * @returns `<a>` 元素；`rel="noopener noreferrer"` 且新标签页打开。
 */
export function TitleGithubLink({ label, url = GITHUB_REPO_URL }: TitleGithubLinkProps) {
    return (
        <a
            className="quota-board__github-link"
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            title={label}
            onMouseDown={(event) => {
                event.stopPropagation();
            }}
            onClick={(event) => {
                event.stopPropagation();
            }}
        >
            {/* 图标造型：GitHub 官方原版 Mark（CC0 simple-icons github 原版图稿），
                实心圆底 + 内部镂空猫形，fill="currentColor" 随链接主题墨色自动适配明暗主题。 */}
            <svg
                className="quota-board__github-icon"
                viewBox="0 0 24 24"
                width="12"
                height="12"
                fill="currentColor"
                aria-hidden="true"
                focusable="false"
            >
                <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
            </svg>
        </a>
    );
}

/**
 * 标题 tooltip 的纯内容：每行汇总一个计数主行加名称副行，纯文本渲染。
 *
 * @param props 条目列表。
 * @returns 语义化纯文本块（不接受 HTML 注入）。
 */
export function TitleSummaryTooltipContent({ items }: TitleSummaryTooltipContentProps) {
    return (
        <div className="quota-board__title-tooltip-content">
            {items.map((item, index) => (
                <div className="quota-board__title-tooltip-item" key={`${String(index)}:${item.countText}`}>
                    <div className="quota-board__title-tooltip-count">{item.countText}</div>
                    {item.namesText === undefined || item.namesText === '' ? null : (
                        <div className="quota-board__title-tooltip-names">{item.namesText}</div>
                    )}
                </div>
            ))}
        </div>
    );
}

/** 本分栏 `<h2>` 与标题折叠按钮的定位结果。 */
interface HeaderTargets {
    section: HTMLElement;
    heading: HTMLElement;
    trigger: HTMLButtonElement;
}

/**
 * 按公开的 `data-session-panel-section` 属性找到本分栏自己的标题节点。
 *
 * 只读属性匹配、不修改宿主 DOM，也不跨到其它分栏；同时有多个候选时优先取可见的那个。
 *
 * @param doc 当前 document。
 * @param sectionId 本分栏 id。
 * @returns `<h2>` 与标题按钮；尚未挂载时返回 `null`。
 */
function findHeaderTargets(doc: Document, sectionId: string): HeaderTargets | null {
    let fallback: HeaderTargets | null = null;
    for (const section of Array.from(doc.querySelectorAll<HTMLElement>('section[data-session-panel-section]'))) {
        if (section.getAttribute('data-session-panel-section') !== sectionId) continue;
        const heading = section.querySelector('h2');
        const trigger = heading?.querySelector('button[data-section-collapse]') ?? heading?.querySelector('button');
        if (!(heading instanceof HTMLElement) || !(trigger instanceof HTMLButtonElement)) continue;
        const found = { section, heading, trigger };
        if (section.getClientRects().length > 0) return found;
        if (fallback === null) fallback = found;
    }
    return fallback;
}

/**
 * 渲染标题 GitHub 图标 portal 与标题悬停汇总 tooltip。
 *
 * @param props 组件属性。
 * @returns 仅由 portal 组成的 fragment（不在分栏正文里产生任何 DOM）。
 */
export function SectionTitleExtras({ items, githubLabel, sectionId = 'quota-board' }: SectionTitleExtrasProps) {
    const [targets, setTargets] = useState<HeaderTargets | null>(null);
    const [open, setOpen] = useState(false);
    const canOpen = items.length > 0;
    const canOpenRef = useRef(canOpen);
    const timersRef = useRef<{
        open?: ReturnType<typeof setTimeout>;
        close?: ReturnType<typeof setTimeout>;
    }>({});

    canOpenRef.current = canOpen;

    const clearTimers = useCallback(() => {
        const timers = timersRef.current;
        if (timers.open !== undefined) clearTimeout(timers.open);
        if (timers.close !== undefined) clearTimeout(timers.close);
        timers.open = undefined;
        timers.close = undefined;
    }, []);

    // 初次提交时宿主标题 DOM 已在文档中；若插槽渲染器先挂到脱离文档的节点，
    // 用有上界的 rAF 重试等它入文档，卸载时取消未执行的重试。
    useEffect(() => {
        let frame = 0;
        let attempts = 0;
        const locate = () => {
            const found = findHeaderTargets(document, sectionId);
            if (found !== null) {
                setTargets(found);
                return;
            }
            attempts += 1;
            if (attempts < 20) frame = requestAnimationFrame(locate);
        };
        locate();
        return () => {
            if (frame !== 0) cancelAnimationFrame(frame);
        };
    }, [sectionId]);

    useEffect(() => {
        if (!canOpen) {
            clearTimers();
            setOpen(false);
        }
    }, [canOpen, clearTimers]);

    // 只在标题按钮自身挂/摘监听；按钮点击本身负责折叠分栏，这里绝不拦截它的默认行为。
    useEffect(() => {
        const trigger = targets?.trigger;
        if (trigger == null) return undefined;
        const scheduleOpen = (delay: number) => {
            if (!canOpenRef.current || !trigger.isConnected || trigger.getClientRects().length === 0) return;
            clearTimers();
            timersRef.current.open = setTimeout(() => {
                timersRef.current.open = undefined;
                if (trigger.isConnected && trigger.getClientRects().length > 0) setOpen(true);
            }, delay);
        };
        const scheduleClose = (delay: number) => {
            if (timersRef.current.open !== undefined) clearTimeout(timersRef.current.open);
            timersRef.current.open = undefined;
            if (timersRef.current.close !== undefined) clearTimeout(timersRef.current.close);
            timersRef.current.close = setTimeout(() => {
                timersRef.current.close = undefined;
                setOpen(false);
            }, delay);
        };
        const onEnter = () => scheduleOpen(TITLE_TOOLTIP_OPEN_DELAY_MS);
        const onLeave = () => scheduleClose(TITLE_TOOLTIP_CLOSE_DELAY_MS);
        // 仅键盘可见焦点自动弹出，避免鼠标点标题折叠时也顺带弹一次。
        const onFocus = () => {
            if (trigger.matches(':focus-visible')) {
                clearTimers();
                if (canOpenRef.current && trigger.getClientRects().length > 0) setOpen(true);
            }
        };
        const onBlur = () => {
            clearTimers();
            setOpen(false);
        };
        const onClick = () => {
            clearTimers();
            setOpen(false);
        };

        trigger.addEventListener('mouseenter', onEnter);
        trigger.addEventListener('mouseleave', onLeave);
        trigger.addEventListener('focus', onFocus);
        trigger.addEventListener('blur', onBlur);
        trigger.addEventListener('click', onClick);
        return () => {
            clearTimers();
            trigger.removeEventListener('mouseenter', onEnter);
            trigger.removeEventListener('mouseleave', onLeave);
            trigger.removeEventListener('focus', onFocus);
            trigger.removeEventListener('blur', onBlur);
            trigger.removeEventListener('click', onClick);
        };
    }, [targets, clearTimers]);

    // Escape 在 window 捕获阶段优先处理并阻止继续传播：宿主 overlay 模式的
    // `useOverlayDismissal` 挂在 document 冒泡阶段且先于本组件注册，若只在冒泡阶段
    // 关闭 tooltip，按一次 Escape 会把 tooltip 连同整个 Session 浮层面板一起关掉。
    useEffect(() => {
        if (!open) return undefined;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [open]);

    const isOpen = open && canOpen && targets !== null;
    const { refs, floatingStyles } = useFloating({
        open: isOpen,
        elements: { reference: targets?.trigger ?? null },
        placement: 'bottom-start',
        strategy: 'fixed',
        whileElementsMounted: autoUpdate,
        middleware: [
            offset(TITLE_TOOLTIP_GAP),
            // 关闭 crossAxis 翻转：窄标题按钮右侧剩余宽度不足 tooltip 宽度时，默认 crossAxis
            // 会把对齐从 bottom-start 翻成 bottom-end，导致 tooltip 甩到左侧聊天正文上。
            flip({ crossAxis: false, padding: TITLE_TOOLTIP_VIEWPORT_PADDING }),
            shift({ padding: TITLE_TOOLTIP_VIEWPORT_PADDING }),
            // 宽度收进本分栏右边界以内（从标题按钮左缘量到分栏右缘），使 tooltip 与
            // 下方额度行右缘对齐、不超出面板、不触发横向 shift 侵入聊天区；
            // maxHeight 用 Floating UI 算出的可用高度，避免矮视口下浮层越界且无法滚动。
            // 注意必须从回调的 `elements.reference` 实时向上找本分栏，不能闭包引用
            // React state `targets`（useFloating 首次创建中间件时 targets 还是 null）。
            size({
                padding: TITLE_TOOLTIP_VIEWPORT_PADDING,
                apply({ availableHeight, elements }) {
                    const referenceEl = elements.reference;
                    let width = Math.min(TITLE_TOOLTIP_MAX_WIDTH, window.innerWidth - TITLE_TOOLTIP_VIEWPORT_PADDING * 2);
                    if (referenceEl instanceof Element) {
                        const sectionEl = referenceEl.closest('section[data-session-panel-section]');
                        if (sectionEl !== null) {
                            const sectionRight = sectionEl.getBoundingClientRect().right;
                            const triggerLeft = referenceEl.getBoundingClientRect().left;
                            width = Math.min(width, sectionRight - triggerLeft);
                        }
                    }
                    width = Math.max(TITLE_TOOLTIP_MIN_WIDTH, Math.min(width, TITLE_TOOLTIP_MAX_WIDTH));
                    elements.floating.style.maxWidth = `${String(Math.round(width))}px`;
                    elements.floating.style.maxHeight = `${String(Math.round(Math.max(TITLE_TOOLTIP_MIN_HEIGHT, availableHeight)))}px`;
                },
            }),
        ],
    });

    return (
        <>
            {targets !== null ? createPortal(<TitleGithubLink label={githubLabel} />, targets.heading) : null}
            {isOpen ? (
                <FloatingPortal>
                    <div
                        ref={refs.setFloating}
                        className="quota-board__badge-tooltip quota-board__title-tooltip"
                        role="tooltip"
                        style={floatingStyles}
                    >
                        <TitleSummaryTooltipContent items={items} />
                    </div>
                </FloatingPortal>
            ) : null}
        </>
    );
}
