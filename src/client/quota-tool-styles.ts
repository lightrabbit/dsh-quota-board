/**
 * `query_model_quota` 工具卡的样式表（字符串形式，随卡片渲染为 `<style>`）。
 *
 * 视觉基调对齐官方工具行与 `SkillRow`：24px 披露行 + 浅边框代码块表面。
 * 颜色/圆角只用宿主 `--dsw-alias-*` / `--dsw-radius-*` 令牌；
 * 进度条底槽、填充、超配速与配速线沿用面板的同一组令牌，
 * 保证面板与工具卡在明暗主题下读数观感一致。
 *
 * @module dsh-quota-board/client/quota-tool-styles
 */

/** 工具卡 CSS。 */
export const QUOTA_TOOL_CSS = String.raw`
.quota-board__tool {
  display: flex;
  flex-direction: column;
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xs-13);
}
.quota-board__tool-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
.quota-board__tool-row {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  height: calc(24px + var(--dsh-content-font-delta, 0px));
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  text-align: start;
  transition: color 100ms ease;
}
button.quota-board__tool-row {
  cursor: pointer;
}
@media (hover: hover) {
  button.quota-board__tool-row:hover {
    color: var(--dsw-alias-label-secondary);
  }
}
.quota-board__tool-row:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
  border-radius: var(--dsw-radius-sm);
}
.quota-board__tool-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
  margin-inline-end: 6px;
  color: inherit;
}
.quota-board__tool-icon svg {
  width: calc(14px + var(--dsh-content-font-delta, 0px));
  height: calc(14px + var(--dsh-content-font-delta, 0px));
}
.quota-board__tool-title {
  flex: none;
  color: inherit;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
}
.quota-board__tool-sep {
  flex: none;
  width: 2px;
  height: 2px;
  margin: 0 8px;
  border-radius: 1px;
  background: var(--dsw-alias-label-caption);
}
.quota-board__tool-summary {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  font-variant-numeric: tabular-nums;
}
.quota-board__tool-summary[data-tone="error"] {
  color: var(--dsw-alias-state-error-primary);
}
.quota-board__tool-summary[data-tone="stopped"] {
  color: var(--dsw-alias-state-warn-label);
}
.quota-board__tool-caret {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-inline-start: auto;
  color: var(--dsw-alias-label-tertiary);
}
.quota-board__tool[data-state="preparing"] .quota-board__tool-title,
.quota-board__tool[data-state="running"] .quota-board__tool-title,
.quota-board__tool[data-state="running"] .quota-board__tool-summary {
  animation: quota-tool-shimmer 1.6s ease-in-out infinite;
}
@keyframes quota-tool-shimmer {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .quota-board__tool-row {
    transition: none;
  }
  .quota-board__tool[data-state="preparing"] .quota-board__tool-title,
  .quota-board__tool[data-state="running"] .quota-board__tool-title,
  .quota-board__tool[data-state="running"] .quota-board__tool-summary {
    animation: none;
  }
}
.quota-board__tool-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 4px 0 6px 4px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xs-13);
  overflow: hidden;
}
.quota-board__tool-meta-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  color: var(--dsw-alias-label-caption);
  font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
}
.quota-board__tool-notices {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--dsw-alias-state-warn-label);
  font: var(--dsw-font-xxs-12);
  overflow-wrap: anywhere;
}
.quota-board__tool-provider {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.quota-board__tool-provider + .quota-board__tool-provider {
  padding-top: 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.quota-board__tool-provider-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
}
.quota-board__tool-provider-name {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.quota-board__tool-provider-id {
  color: var(--dsw-alias-label-caption);
  font: var(--dsw-font-xxs-12);
  overflow-wrap: anywhere;
}
.quota-board__tool-status {
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 16px;
  padding: 0 4px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 3px;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  line-height: 16px;
  white-space: nowrap;
}
.quota-board__tool-status[data-status="error"] {
  color: var(--dsw-alias-state-error-primary);
}
.quota-board__tool-status[data-status="no-api"],
.quota-board__tool-status[data-status="no-credential"] {
  color: var(--dsw-alias-label-tertiary);
}
.quota-board__tool-chip {
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
  overflow-wrap: anywhere;
}
.quota-board__tool-error,
.quota-board__tool-warning {
  margin: 0;
  font: var(--dsw-font-xxs-12);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.quota-board__tool-error {
  color: var(--dsw-alias-state-error-primary);
}
.quota-board__tool-warning {
  color: var(--dsw-alias-state-warn-label);
}
.quota-board__tool-windows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.quota-board__tool-window {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.quota-board__tool-window-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}
.quota-board__tool-window-label {
  color: var(--dsw-alias-label-primary);
}
.quota-board__tool-window-fact {
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  overflow-wrap: anywhere;
}
.quota-board__tool-window-fact[data-over-pace="true"] {
  color: var(--dsw-alias-state-error-primary);
}
.quota-board__tool-bar {
  position: relative;
  height: 4px;
  border-radius: 2px;
  background: var(--dsw-alias-border-l2);
  overflow: hidden;
}
.quota-board__tool-bar-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 2px;
  background: var(--dsw-alias-state-business-primary);
}
.quota-board__tool-bar-fill[data-over-pace="true"] {
  background: var(--dsw-alias-state-error-primary);
}
.quota-board__tool-pace-line {
  position: absolute;
  top: -1px;
  bottom: -1px;
  width: 2px;
  margin-left: -1px;
  border-radius: 1px;
  background: var(--dsw-alias-label-primary);
}
.quota-board__tool-window-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
}
.quota-board__tool-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
  font-style: italic;
  overflow-wrap: anywhere;
}
.quota-board__tool-section {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.quota-board__tool-section-title {
  margin: 0;
  color: var(--dsw-alias-label-caption);
  font: var(--dsw-font-xxs-12);
  font-weight: 500;
}
.quota-board__tool-table-wrap {
  max-width: 100%;
  overflow-x: auto;
}
.quota-board__tool-table {
  width: 100%;
  border-collapse: collapse;
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
}
.quota-board__tool-table th,
.quota-board__tool-table td {
  padding: 2px 8px 2px 0;
  text-align: start;
  white-space: nowrap;
}
.quota-board__tool-table th {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-tertiary);
  font-weight: 500;
}
.quota-board__tool-table th:last-child,
.quota-board__tool-table td:last-child {
  padding-inline-end: 0;
  text-align: end;
}
.quota-board__tool-model-cell {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.quota-board__tool-source {
  margin-inline-start: 4px;
  color: var(--dsw-alias-label-tertiary);
  font-style: italic;
}
.quota-board__tool-actions {
  display: flex;
  justify-content: flex-end;
}
.quota-board__tool-inspect {
  height: 24px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
.quota-board__tool-inspect:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.quota-board__tool-inspect:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.quota-board__tool-raw-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.quota-board__tool-raw-label {
  color: var(--dsw-alias-label-caption);
  font: var(--dsw-font-xxs-12);
  font-weight: 500;
}
.quota-board__tool-raw {
  max-height: 260px;
  margin: 0;
  padding: 8px 10px;
  overflow: auto;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-markdown-code-block-banner);
  color: var(--dsw-alias-label-secondary);
  font: var(--dsw-font-markdown-code-block-small);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.quota-board__tool-raw[data-error] {
  color: var(--dsw-alias-state-error-primary);
}
`;
