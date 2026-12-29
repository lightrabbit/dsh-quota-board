/**
 * 内置适配器与宿主之间的**非公开**协调符号。
 *
 * 这些符号不进入 `src/contract` 的公开契约，也不应被第三方适配器依赖：
 * - 连接器型适配器（QwenWork / Codex）自行持有认证状态，宿主在缺少普通
 *   凭据记录时仍应调用它们，并在结构性未登录时将其错误归为
 *   `no-credential`；
 * - Codex 需要知道本次刷新是否由显式 `refresh:true` 触发。
 *
 * @module dsh-quota-board/core/adapter-internals
 */

import type { QuotaAdapter } from '../contract/index.js';

/** 标记适配器是自带认证的连接器型适配器（QwenWork / Codex）。 */
export const CONNECTOR_ADAPTER: unique symbol = Symbol.for('dsh-quota-board/connector-adapter');

/** 标记一次适配器读取由显式刷新触发（Codex RPC 的 `force`）。 */
export const FORCED_READ: unique symbol = Symbol.for('dsh-quota-board/forced-read');

/** 内部扩展后的适配器视图（公开契约仍是 `QuotaAdapter`）。 */
export interface InternalQuotaAdapter extends QuotaAdapter {
    readonly [CONNECTOR_ADAPTER]?: true;
}

/** 标记适配器为连接器型适配器，返回同一个对象。 */
export function markConnectorAdapter<T extends QuotaAdapter>(adapter: T): T {
    Object.defineProperty(adapter, CONNECTOR_ADAPTER, { value: true, enumerable: false });
    return adapter;
}

/** 该适配器是否自带连接器认证。 */
export function isConnectorAdapter(adapter: QuotaAdapter): boolean {
    return (adapter as InternalQuotaAdapter)[CONNECTOR_ADAPTER] === true;
}

/** 在一次读取上下文对象上附加显式刷新标记。 */
export function readForceFlag(ctx: object): boolean {
    return (ctx as { [FORCED_READ]?: unknown })[FORCED_READ] === true;
}

/** 结构性的“未登录 / 无凭据”内部错误码（沿用 QwenWork seam 的约定）。 */
export const CREDENTIAL_MISSING_CODE = 'CREDENTIALS_MISSING';

/**
 * 构造结构性的“凭据缺失”错误，让宿主把它映射成 `no-credential` 而不是
 * 普通错误（不保留陈旧数字）。
 */
export function credentialMissingError(message = '缺少凭据'): Error {
    const error = new Error(message) as Error & { code?: string };
    error.code = CREDENTIAL_MISSING_CODE;
    return error;
}

/**
 * 判断一个适配器错误是否表示结构性未登录/无凭据。
 *
 * 只识别明确的内部错误码，正文模式不作为通用契约（连接器实现会先把自身
 * 的结构性错误规范化为 {@link CREDENTIAL_MISSING_CODE}）。
 */
export function isCredentialMissingFailure(error: unknown): boolean {
    if (error === null || typeof error !== 'object') return false;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' && code.toUpperCase().includes(CREDENTIAL_MISSING_CODE);
}
