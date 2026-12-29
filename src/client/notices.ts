/**
 * 面板提示：把无凭据或无额度接口的行汇总成一行计数说明。
 *
 * 摘要的 `title` 带着具体名称，因此计数保持紧凑，
 * 细节一次悬停即可看到。列表有长度上限：即便
 * 一台机器挂着几十家无凭据供应商，
 * 也不能产出一个长度无界的标题。
 *
 * @module dsh-quota-board/client/notices
 */

import type { QuotaLocale } from './messages.js';

/** 摘要标题中最多写出几个名称。 */
export const NOTICE_NAME_LIMIT = 20;

/**
 * 拼接供应商展示名称，用作通知标题。
 *
 * @param names 展示名称，按面板顺序排列。
 * @param locale 提供分隔符与截断后缀。
 * @param limit 写出多少个名称后，其余的做汇总。
 * @returns 空列表时返回 `''`；否则返回拼接结果，超过 `limit`
 *   的部分截断并附上剩余数量（`等 N 家` / `and N more`）。
 */
export function summarizeProviderNames(
    names: readonly string[],
    locale: QuotaLocale,
    limit: number = NOTICE_NAME_LIMIT,
): string {
    const cleaned = names.map(name => name.trim()).filter(name => name !== '');
    if (cleaned.length === 0) return '';
    const bound = Math.max(1, Math.floor(limit));
    const separator = locale === 'zh' ? '、' : ', ';
    if (cleaned.length <= bound) return cleaned.join(separator);
    const shown = cleaned.slice(0, bound).join(separator);
    const rest = cleaned.length - bound;
    return locale === 'zh' ? `${shown}等 ${String(rest)} 家` : `${shown} and ${String(rest)} more`;
}
