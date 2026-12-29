/**
 * 进度百分比文本的自定义 tooltip，替代浏览器原生 `title`（alt 样式）提示。
 *
 * 交互沿用同仓 `BadgeTooltip` 的 Floating UI 方案：hover 延迟打开、移出延迟关闭、
 * `safePolygon` 允许指针移入浮层、键盘 focus 打开、`FloatingPortal` 挂到 body 并
 * 用 `autoUpdate` + `offset/flip/shift/size` 保证不遮出视口、不横向翻出右侧分栏。
 * 两处刻意差异：
 * - `useDismiss` 关闭自带 Escape（`escapeKey: false`），改由 `window` 捕获阶段
 *   监听 Escape 并 `preventDefault() + stopPropagation()`：这样 Session 面板处于
 *   overlay 浮层模式时，第一次 Escape 只关 tooltip、不会连带关掉整个浮层面板。
 * - 触发器 `<span>` 保留原 `quota-board__row-percent` 类与 `data-*` 标记，绝不带
 *   `title` 属性；`text` 为空时降级为纯文本 span（不可聚焦、不弹 tooltip）。
 *
 * @module dsh-quota-board/client/PercentTooltip
 */

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import {
    autoUpdate,
    flip,
    FloatingPortal,
    offset,
    safePolygon,
    shift,
    size,
    useDismiss,
    useFloating,
    useFocus,
    useHover,
    useInteractions,
    useRole,
} from '@floating-ui/react';
import { BADGE_TOOLTIP_CLOSE_DELAY_MS, BADGE_TOOLTIP_OPEN_DELAY_MS } from './BadgeTooltip.js';

/** tooltip 与百分比文本之间的间距（像素）。 */
const ROW_TOOLTIP_GAP = 8;
/** tooltip 与视口边缘的最小留白（像素）。 */
const ROW_TOOLTIP_VIEWPORT_PADDING = 8;
/** tooltip 最大宽度上限（像素），同时不超过本分栏宽度。 */
const ROW_TOOLTIP_MAX_WIDTH = 280;
/** tooltip 最小高度下限（像素）。 */
const ROW_TOOLTIP_MIN_HEIGHT = 80;

/** {@link PercentTooltip} 的 props。 */
export interface PercentTooltipProps {
    /** tooltip 正文；为 `undefined` 时不挂 tooltip，只渲染普通百分比 span。 */
    text: string | undefined;
    /** 超配速/窗口已用尽标红标记（渲染为 `data-over-pace`）。 */
    overPace: boolean;
    /** 当前读数视图（渲染为 `data-view`，如 `used+full`）。 */
    view: string;
    /** 百分比显示文本。 */
    children: ReactNode;
}

/** {@link PercentTooltipContent} 的 props。 */
export interface PercentTooltipContentProps {
    /** 以 ` · ` 分隔的多条读数说明，分行纯文本展示。 */
    text: string;
}

/**
 * Tooltip 的纯文本内容：把 ` · ` 分隔的几组口径说明拆成独立行，阅读比一长串连排清晰。
 *
 * @param props 文本属性。
 * @returns 多行纯文本 `<div>`（不接受 HTML 注入）。
 */
export function PercentTooltipContent({ text }: PercentTooltipContentProps) {
    const lines = text.split(' · ').map(line => line.trim()).filter(line => line !== '');
    return (
        <div className="quota-board__row-tooltip-content">
            {lines.map((line, index) => (
                <div className="quota-board__row-tooltip-line" key={`${String(index)}:${line}`}>{line}</div>
            ))}
        </div>
    );
}

/**
 * 渲染进度百分比触发器及其自定义 tooltip（触发器不带原生 `title`）。
 *
 * @param props 组件属性。
 * @returns 触发器 span（无包裹节点），以及打开时挂到 body 的 tooltip。
 */
export function PercentTooltip({ text, overPace, view, children }: PercentTooltipProps) {
    const [open, setOpen] = useState(false);
    const hasTip = text !== undefined && text.trim() !== '';
    const { refs, floatingStyles, context } = useFloating({
        open: open && hasTip,
        onOpenChange: (nextOpen) => {
            setOpen(hasTip ? nextOpen : false);
        },
        placement: 'bottom-end',
        strategy: 'fixed',
        whileElementsMounted: autoUpdate,
        middleware: [
            offset(ROW_TOOLTIP_GAP),
            // 只允许上下翻转（bottom-end ↔ top-end）：crossAxis 翻成 bottom-start 会让
            // 右侧窄触发器后面的浮层向右伸出分栏，因此关掉并交给 shift 兜底。
            flip({ crossAxis: false, padding: ROW_TOOLTIP_VIEWPORT_PADDING }),
            shift({ padding: ROW_TOOLTIP_VIEWPORT_PADDING }),
            size({
                padding: ROW_TOOLTIP_VIEWPORT_PADDING,
                apply({ availableHeight, elements }) {
                    const referenceEl = elements.reference;
                    let maxWidth = Math.min(ROW_TOOLTIP_MAX_WIDTH, window.innerWidth - ROW_TOOLTIP_VIEWPORT_PADDING * 2);
                    if (referenceEl instanceof Element) {
                        const sectionEl = referenceEl.closest('section[data-session-panel-section]');
                        if (sectionEl !== null) maxWidth = Math.min(maxWidth, sectionEl.clientWidth);
                    }
                    elements.floating.style.maxWidth = `${String(Math.round(Math.max(120, maxWidth)))}px`;
                    elements.floating.style.maxHeight = `${String(Math.round(Math.max(ROW_TOOLTIP_MIN_HEIGHT, availableHeight)))}px`;
                },
            }),
        ],
    });
    const hover = useHover(context, {
        enabled: hasTip,
        delay: { open: BADGE_TOOLTIP_OPEN_DELAY_MS, close: BADGE_TOOLTIP_CLOSE_DELAY_MS },
        handleClose: safePolygon(),
    });
    const focus = useFocus(context, { enabled: hasTip, visibleOnly: false });
    const dismiss = useDismiss(context, {
        enabled: open && hasTip,
        escapeKey: false,
        outsidePress: true,
    });
    const role = useRole(context, { role: 'tooltip', enabled: hasTip });
    const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, dismiss, role]);

    // Escape 在 window 捕获阶段吃掉，避免 overlay 模式下宿主连同整个面板一起关闭。
    useEffect(() => {
        if (!open || !hasTip) return undefined;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [open, hasTip]);

    const trigger = (
        <span
            ref={hasTip ? refs.setReference : undefined}
            className="quota-board__row-percent"
            data-over-pace={overPace ? 'true' : 'false'}
            data-view={view}
            tabIndex={hasTip ? 0 : undefined}
            {...(hasTip ? getReferenceProps() : {})}
        >
            {children}
        </span>
    );

    return (
        <>
            {trigger}
            {open && hasTip ? (
                <FloatingPortal>
                    <div
                        ref={refs.setFloating}
                        className="quota-board__badge-tooltip quota-board__row-tooltip"
                        style={floatingStyles}
                        {...getFloatingProps()}
                    >
                        <PercentTooltipContent text={text} />
                    </div>
                </FloatingPortal>
            ) : null}
        </>
    );
}
