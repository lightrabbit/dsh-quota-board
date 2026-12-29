/**
 * 供应商徽标（峰/谷）的可访问 tooltip。
 *
 * 仅徽标本身是触发器：hover 延迟打开、键盘 focus 打开、Escape / 移出 / 焦点
 * 离开关闭；浮层通过 FloatingPortal 挂到 body，使用 @floating-ui/react 的
 * autoUpdate + offset/flip/shift/size 保证宽表格不遮出视口、窄栏内可滚动而
 * 不撑破布局。内容只渲染纯文本与语义 `<table>`，不接受 HTML/样式/组件注入。
 *
 * @module dsh-quota-board/client/BadgeTooltip
 */

import { useState } from 'react';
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
import type { ProviderBadge } from '../contract/index.js';

/** 悬停多久后打开徽标 tooltip（毫秒）。 */
export const BADGE_TOOLTIP_OPEN_DELAY_MS = 220;
/** 指针离开徽标或浮层后保留多久再关闭（毫秒），便于移动到表格上阅读。 */
export const BADGE_TOOLTIP_CLOSE_DELAY_MS = 100;
/** tooltip 与徽标之间的间距（像素）。 */
const BADGE_TOOLTIP_GAP = 8;
/** tooltip 与视口边缘的最小留白（像素）。 */
const BADGE_TOOLTIP_VIEWPORT_PADDING = 8;
/** 宽屏下 tooltip 的最大宽度（像素），超宽表格由内部滚动容器处理。 */
const BADGE_TOOLTIP_MAX_WIDTH = 360;

/** {@link BadgeTooltip} 的 props。 */
export interface BadgeTooltipProps {
    /** 适配器决定的徽标（纯文本、可选摘要与表格）。 */
    badge: ProviderBadge;
}

/**
 * 渲染一个徽标触发器及其可访问 tooltip。
 *
 * 触发器不带 `title` 属性，可访问名里也不含 tooltip 文本：`useRole` 只在
 * tooltip 打开期间才追加 `aria-describedby`。
 *
 * @param props.badge 要渲染的徽标。
 * @returns 触发器 span，以及打开时挂到 body 的 tooltip。
 */
export function BadgeTooltip({ badge }: BadgeTooltipProps) {
    const [open, setOpen] = useState(false);
    const { refs, floatingStyles, context } = useFloating({
        open,
        onOpenChange: setOpen,
        placement: 'bottom-start',
        strategy: 'fixed',
        whileElementsMounted: autoUpdate,
        middleware: [
            offset(BADGE_TOOLTIP_GAP),
            flip({ padding: BADGE_TOOLTIP_VIEWPORT_PADDING }),
            shift({ padding: BADGE_TOOLTIP_VIEWPORT_PADDING }),
            size({
                padding: BADGE_TOOLTIP_VIEWPORT_PADDING,
                apply({ availableWidth, availableHeight, elements }) {
                    const width = Math.min(BADGE_TOOLTIP_MAX_WIDTH, Math.max(120, availableWidth));
                    const height = Math.max(80, availableHeight);
                    elements.floating.style.maxWidth = `${String(width)}px`;
                    elements.floating.style.maxHeight = `${String(height)}px`;
                },
            }),
        ],
    });
    const hover = useHover(context, {
        delay: { open: BADGE_TOOLTIP_OPEN_DELAY_MS, close: BADGE_TOOLTIP_CLOSE_DELAY_MS },
        handleClose: safePolygon(),
    });
    const focus = useFocus(context, { visibleOnly: false });
    const dismiss = useDismiss(context, { enabled: open, escapeKey: true, outsidePress: true });
    const role = useRole(context, { role: 'tooltip' });
    const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, dismiss, role]);

    return (
        <>
            <span
                ref={refs.setReference}
                className="quota-board__badge"
                data-badge-id={badge.id}
                tabIndex={0}
                {...getReferenceProps({
                    // 徽标紧挨行折叠开关：用户查看 tooltip 时，点击徽标
                    // 不能顺带把该供应商折叠起来。
                    onClick: (event: React.MouseEvent<HTMLSpanElement>) => {
                        event.stopPropagation();
                    },
                })}
            >
                {badge.text}
            </span>
            {open ? (
                <FloatingPortal>
                    <div
                        ref={refs.setFloating}
                        className="quota-board__badge-tooltip"
                        style={floatingStyles}
                        {...getFloatingProps()}
                    >
                        <BadgeTooltipContent badge={badge} />
                    </div>
                </FloatingPortal>
            ) : null}
        </>
    );
}

/**
 * Tooltip 的纯内容：可选的纯文本摘要 + 可选的语义表格。
 *
 * 该组件不依赖 Floating UI 或浏览器定位，便于 SSR/结构测试直接断言。
 *
 * @param props.badge - 要展示的徽标内容。
 * @returns 纯文本摘要与语义 `<table>`（无 HTML/样式注入）。
 */
export function BadgeTooltipContent({ badge }: BadgeTooltipProps) {
    const table = badge.table;
    return (
        <div className="quota-board__badge-tooltip-content">
            {badge.tooltip === undefined ? null : (
                <div className="quota-board__badge-tooltip-text">{badge.tooltip}</div>
            )}
            {table === undefined ? null : (
                <div className="quota-board__badge-table-scroll">
                    <table className="quota-board__badge-table">
                        {table.caption === undefined ? null : <caption>{table.caption}</caption>}
                        <thead>
                            <tr>
                                {table.columns.map((column, index) => (
                                    <th key={`${String(index)}:${column}`} scope="col">{column}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {table.rows.map((row, rowIndex) => (
                                <tr key={String(rowIndex)}>
                                    {row.map((cell, cellIndex) => (
                                        <td key={String(cellIndex)}>{cell}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
