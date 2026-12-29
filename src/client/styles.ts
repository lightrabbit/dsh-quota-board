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

/* 供应商块之间不画内部发丝线（发丝线只留给宿主的分栏边界，与子智能体/后台任务一致），
   块间距由统一的相邻 margin-top 给出；flex column 让块底位置可预期。 */
.quota-board__provider {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.quota-board__provider + .quota-board__provider {
  margin-top: 2px;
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
  height: 16px;
  color: var(--dsw-alias-label-tertiary);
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
  /* 末窗口 blocked 提示用的是 inline <span>，需显式 block 让上下 margin 生效。 */
  display: block;
  color: var(--dsw-alias-state-warn-label);
}
.quota-board__row > .quota-board__provider-error {
  /* blocked 尾注自身不留下方底边距，块间距统一由相邻供应商 margin-top 给出。 */
  margin-bottom: 0;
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
.quota-board__row-percent[tabindex="0"] {
  cursor: help;
}
.quota-board__row-percent:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
  border-radius: var(--dsw-radius-sm);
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
/* 末行进度条底边距归零：块尾不再残留内部行距，供应商块外底边就是最后可见内容的底边，
   因此上一家以进度条、余额还是折叠标题收尾，到下一家行盒的间距都严格等于 margin-top: 2px。 */
.quota-board__bar--last {
  margin-bottom: 0;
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
.quota-board__provider-body > :last-child {
  /* 价格列表或尾注作为块尾时同样去掉底外边距，保证块间距只有一个来源。 */
  margin-bottom: 0;
}
.quota-board__provider-body > .quota-board__rates:last-child .quota-board__pricing {
  /* 倍率块内部的列表若作块尾，嵌套 ul 的底边距也不许穿透撑高块底。 */
  margin-bottom: 0;
}
.quota-board__rates-title {
  display: block;
  margin: 0 0 2px 30px;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
}

/* 标题文字后的 GitHub 链接：portal 进本分栏 h2 作为其 flex 末子项，紧贴标题文字。
   宿主 .headToggle::after 有一层覆盖整行的伪元素按压面，z-index:2 确保图标可点。 */
.quota-board__github-link {
  position: relative;
  z-index: 2;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-inline-start: 3px;
  border-radius: var(--dsw-radius-sm);
  /* 原版圆底图标用三级标签墨色（不抢标题主体文字），悬停再加深到 label-primary。 */
  color: var(--dsw-alias-label-tertiary);
  text-decoration: none;
  cursor: pointer;
}
.quota-board__github-link:hover {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}
.quota-board__github-link:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
/* 视觉尺寸不变，向外扩大隐形点击热区，降低点在边缘缝隙误触标题折叠的概率。 */
.quota-board__github-link::before {
  position: absolute;
  inset: -4px -4px -4px -1px;
  content: '';
}
.quota-board__github-icon {
  display: block;
  /* 12px 图标与标题文字字号一致，在 16px 链接盒里由 flex 居中；不加固定 px 垂直偏移。 */
  width: 12px;
  height: 12px;
}

/* 标题悬停 tooltip：复用徽标 tooltip 的主题浮层表面，盖在正文上时不拦截指针。 */
.quota-board__title-tooltip {
  max-width: min(320px, calc(100vw - 16px));
  padding: 8px 10px;
  pointer-events: none;
}
.quota-board__title-tooltip-item + .quota-board__title-tooltip-item {
  margin-top: 6px;
}
.quota-board__title-tooltip-count {
  color: var(--dsw-alias-label-primary);
}
.quota-board__title-tooltip-names {
  margin-top: 2px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}

/* GitHub 图标自定义 tooltip：链接说明主行 + 设置关闭引导副行，样式沿用主题浮层。 */
.quota-board__github-tooltip {
  max-width: min(280px, calc(100vw - 16px));
  padding: 8px 10px;
}
.quota-board__github-tooltip-label {
  color: var(--dsw-alias-label-primary);
}
.quota-board__github-tooltip-hint {
  margin-top: 4px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}

/* 进度百分比自定义 tooltip：复用徽标浮层主题，宽度收在分栏内、按口径逐行排版。 */
.quota-board__row-tooltip {
  max-width: min(280px, calc(100vw - 16px));
}
.quota-board__row-tooltip-line {
  white-space: normal;
  overflow-wrap: anywhere;
}
.quota-board__row-tooltip-line + .quota-board__row-tooltip-line {
  margin-top: 4px;
}
`;
