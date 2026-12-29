/**
 * Session panel 分栏的样式表，以字符串形式提供，渲染为分栏内部的
 * `<style>` 元素，随插件一起卸载（Harness 不向静态 bundle 暴露
 * `ctx.styles`）。
 *
 * DSH 0.3.0 的 Session panel 已负责容器表面、分栏标题与行结构，
 * 本样式表只负责额度面板特有的样式：
 *
 * - 供应商行与窗口行使用面板的 `data-session-panel-row` 标记，其
 *   图标列、字体排版、hover 与 focus 处理与内置 Environment 行
 *   共用同一套规则；
 * - 界面装饰色一律取解析后的 `--dsw-alias-*` 令牌，绝不写死颜色字面量：
 *   进度条底槽用侧栏的发丝线墨色（`border-l2`，明暗主题下均
 *   可见），填充用 `state-business-primary`，超配速状态用
 *   `state-error-primary`，配速线用 `label-primary`——任一主题下
 *   侧栏的主墨色；
 * - 供应商标识色是数据，以 `--qb-provider-color` 注入；只有表头
 *   首字母标识读取它（窗口行的图标列留空）。
 *
 * @module dsh-quota-board/client/styles
 */

/** 该分栏的 CSS。 */
export const PANEL_CSS = String.raw`
.quota-board__section {
  display: flex;
  flex-direction: column;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xs-13);
}
.quota-board__section *,
.quota-board__section *::before,
.quota-board__section *::after {
  box-sizing: border-box;
}

/* Freshness, reading switches and refresh share the native row inset. */
.quota-board__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 0 6px;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
}
.quota-board__stamp {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quota-board__stamp[data-stale="true"] {
  color: var(--dsw-alias-state-warn-label);
}
.quota-board__mode-group {
  display: inline-flex;
  flex: none;
  align-items: center;
  padding: 2px;
  border-radius: calc(var(--dsw-radius-sm) - 2px);
  background: var(--dsw-alias-interactive-bg-hover);
}
.quota-board__mode-toggle {
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: calc(var(--dsw-radius-sm) - 3px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
.quota-board__mode-toggle:hover {
  color: var(--dsw-alias-label-primary);
}
.quota-board__mode-toggle[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.quota-board__mode-toggle:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.quota-board__refresh {
  flex: none;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
.quota-board__refresh:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.quota-board__refresh:disabled {
  opacity: 0.55;
  cursor: default;
}
.quota-board__refresh:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}

.quota-board__notice {
  margin: 2px 6px 4px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
}
.quota-board__notice--error {
  color: var(--dsw-alias-state-error-primary);
}

/* Provider groups are separated by the panel's own hairline ink, never a card. */
.quota-board__provider {
  min-width: 0;
}
.quota-board__provider + .quota-board__provider {
  margin-top: 1px;
  padding-top: 1px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

/* The trailing summary and caret must not steal the row's press area. */
.quota-board__provider-head [data-row-part="trailing"] {
  flex: none;
  margin-inline-start: auto;
  pointer-events: none;
}
.quota-board__provider-caret {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10px;
  line-height: 1;
}
.quota-board__provider-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Narrow sidebar: the provider name ellipsizes first (host body/content are
   min-width:0), while summary + caret stay flex:none and never get squeezed
   away; overflow:hidden on the head is the last-resort non-overflow guard. */
.quota-board__provider-head {
  overflow: hidden;
}
.quota-board__provider-head > button[data-row-part="body"] {
  flex: 0 1 auto;
  min-width: 0;
}
.quota-board__provider-head [data-row-part="content"] {
  flex: 0 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
}
.quota-board__badges {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
  position: relative;
  z-index: 1;
}
.quota-board__badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  height: 16px;
  padding: 0 3px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 3px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  line-height: 16px;
  white-space: nowrap;
}
.quota-board__badge:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.quota-board__badge-tooltip {
  z-index: 1100;
  box-sizing: border-box;
  max-width: min(360px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-elevation-panel);
  font: var(--dsw-font-xxs-12);
  line-height: 1.45;
  white-space: normal;
}
.quota-board__badge-tooltip-text {
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.quota-board__badge-tooltip-text + .quota-board__badge-table-scroll {
  margin-top: 6px;
}
.quota-board__badge-table-scroll {
  max-width: 100%;
  overflow-x: auto;
}
.quota-board__badge-table {
  width: 100%;
  border-collapse: collapse;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-variant-numeric: tabular-nums;
}
.quota-board__badge-table caption {
  caption-side: top;
  padding: 0 0 4px;
  color: var(--dsw-alias-label-secondary);
  text-align: start;
}
.quota-board__badge-table th,
.quota-board__badge-table td {
  padding: 2px 5px 2px 0;
  text-align: start;
  white-space: nowrap;
}
.quota-board__badge-table th:last-child,
.quota-board__badge-table td:last-child {
  padding-inline-end: 0;
  text-align: end;
}
.quota-board__badge-table thead th {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-tertiary);
  font-weight: 500;
}
.quota-board__summary {
  display: inline-flex;
  flex: none;
  align-items: center;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary);
}
.quota-board__summary-item {
  flex: none;
  white-space: nowrap;
}
.quota-board__summary-item[data-over-pace="true"] {
  color: var(--dsw-alias-state-error-primary);
}
.quota-board__summary-sep {
  flex: none;
  padding: 0 4px;
  color: var(--dsw-alias-label-tertiary);
}
.quota-board__summary-more {
  flex: none;
  white-space: nowrap;
}

/* Identity chip: a data color, not chrome. */
.quota-board__monogram {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--qb-provider-color, var(--dsw-alias-label-tertiary)) 20%, transparent);
  color: var(--qb-provider-color, var(--dsw-alias-label-secondary));
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
}
.quota-board__provider-note,
.quota-board__provider-error,
.quota-board__provider-warning {
  margin: 2px 6px 4px 30px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  word-break: break-word;
}
.quota-board__provider-error {
  color: var(--dsw-alias-state-warn-label);
}
.quota-board__provider-warning {
  color: var(--dsw-alias-state-warn-label);
}

.quota-board__row {
  min-width: 0;
}
.quota-board__row-percent {
  flex: none;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.quota-board__row-percent[data-over-pace="true"] {
  color: var(--dsw-alias-state-error-primary);
}

/* Rate rows are one 28px line: label and percent never shrink; the reset text
   is the only flexible item and ellipsizes instead of overflowing the sidebar.
   Specificity stays above the host's .panel :where([data-row-part=...]) rules. */
.quota-board__row .quota-board__window-label {
  flex: none;
}
.quota-board__reset {
  display: block;
  flex: 0 1 auto;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  overflow: hidden;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.quota-board__reset:hover {
  color: var(--dsw-alias-label-primary);
}
.quota-board__reset:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.quota-board__reset--static,
.quota-board__reset--static:hover {
  color: var(--dsw-alias-label-tertiary);
  cursor: default;
}
.quota-board__row-amount {
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

/* The bar sits under the row's text column. The trough follows the sidebar's
   hairline ink, not a layer token that can collide with the panel background
   in one of the two themes. */
.quota-board__bar {
  position: relative;
  height: 4px;
  margin: 0 6px 4px 30px;
  border-radius: 2px;
  background: var(--dsw-alias-border-l2);
  overflow: hidden;
}
.quota-board__bar-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 2px;
  background: var(--dsw-alias-state-business-primary);
  transition: width 240ms ease;
}
.quota-board__bar-fill[data-over-pace="true"] {
  background: var(--dsw-alias-state-error-primary);
}
/* The pace marker is a 2px vertical line in the sidebar's primary ink, so it
   stays legible against the trough in both light and dark themes. */
.quota-board__pace {
  position: absolute;
  top: -1px;
  bottom: -1px;
  width: 2px;
  margin-left: -1px;
  border-radius: 1px;
  background: var(--dsw-alias-label-primary);
}

.quota-board__pricing {
  margin: 2px 6px 6px 30px;
  padding: 0;
  list-style: none;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
}
.quota-board__pricing li {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  padding: 1px 0;
}
.quota-board__pricing-model {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quota-board__pricing-price {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary);
}
.quota-board__pricing-more {
  color: var(--dsw-alias-label-tertiary);
  font-style: italic;
}
.quota-board__rates {
  margin-top: 2px;
}
.quota-board__rates-title {
  display: block;
  margin: 0 0 2px 30px;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
}
`;
