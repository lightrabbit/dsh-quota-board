/**
 * Client 侧额度 API 请求封装。
 *
 * 请求路径一律用**文档相对路径**（`api/dsh-quota-board/overview`，不带前导
 * `/`）：GUI 页面配置了 `<base href="./">`，若使用绝对路径，部署在子路径
 * 下时请求会打到错误的位置。
 *
 * @module dsh-quota-board/client/api
 */

import { parseSnapshot } from '../core/types.js';
import type { QuotaSnapshot } from '../core/types.js';

/** 轻量概览读取的超时时间（毫秒）。 */
export const OVERVIEW_TIMEOUT_MS = 20_000;
/** @deprecated 请使用 {@link OVERVIEW_TIMEOUT_MS}。 */
export const FETCH_TIMEOUT_MS = OVERVIEW_TIMEOUT_MS;
/** 一次手动 Host 探测周期的超时时间（可能并发调用多个适配器）。 */
export const REFRESH_TIMEOUT_MS = 60_000;

/** 浏览器应使用的文档相对概览路径。 */
export const OVERVIEW_PATH = 'api/dsh-quota-board/overview';
/** 浏览器应使用的文档相对刷新路径。 */
export const REFRESH_PATH = 'api/dsh-quota-board/refresh';

/** HTTP 元数据与可选快照；304 时 snapshot 缺席，body 仍是既有 wire v1。 */
export interface QuotaApiResult {
    readonly snapshot?: QuotaSnapshot;
    readonly etag?: string;
}

/** 条件请求与卸载取消信号。 */
export interface QuotaRequestOptions {
    readonly ifNoneMatch?: string;
    readonly signal?: AbortSignal;
}

function responseEtag(response: Response): string | undefined {
    const value = response.headers.get('etag') ?? undefined;
    return value !== undefined && value.length <= 96 && !/[\r\n]/.test(value) ? value : undefined;
}

async function request(
    path: string,
    method: 'GET' | 'POST',
    timeoutMs: number,
    options: QuotaRequestOptions = {},
): Promise<QuotaApiResult> {
    let response: Response;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal === undefined
        ? timeoutSignal
        : AbortSignal.any([timeoutSignal, options.signal]);
    try {
        response = await fetch(path, {
            ...(method === 'POST' ? { method: 'POST' } : {}),
            headers: {
                accept: 'application/json',
                ...(options.ifNoneMatch !== undefined ? { 'if-none-match': options.ifNoneMatch } : {}),
            },
            signal,
        });
    }
    catch (error) {
        const name = typeof error === 'object' && error !== null && 'name' in error
            ? (error as { name?: unknown }).name
            : undefined;
        if (name === 'TimeoutError' || name === 'AbortError') {
            throw new Error(`${path} 请求超时（${String(timeoutMs)}ms）`);
        }
        throw error;
    }
    if (response.status === 304) {
        const etag = responseEtag(response);
        // 即使上游遗漏 ETag，也必须保留 snapshot 这个判别字段；否则 `{}`
        // 会被 store 误当成 QuotaSnapshot 并进入渲染错误态。
        return { snapshot: undefined, ...(etag !== undefined ? { etag } : {}) };
    }
    if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`${String(response.status)} ${detail.slice(0, 160)}`.trim());
    }
    const body: unknown = await response.json().catch(() => undefined);
    // 绝不盲信 wire 上的结构：畸形文档一旦漏到渲染器，就会变成 `NaN` 宽度
    // 和非法的 ARIA 属性值。`parseSnapshot` 正是 Host 用来校验自身持久化文件
    // 的同一个校验器。
    const snapshot = parseSnapshot(body);
    if (snapshot === undefined) throw new Error(`来自 ${path} 的快照数据格式异常`);
    const etag = responseEtag(response);
    return { snapshot, ...(etag !== undefined ? { etag } : {}) };
}

/** 读取当前快照。 */
export function fetchOverview(options: QuotaRequestOptions = {}): Promise<QuotaApiResult> {
    return request(OVERVIEW_PATH, 'GET', OVERVIEW_TIMEOUT_MS, options);
}

/** 强制触发一次 Host 探测周期并返回刷新后的快照。 */
export function fetchRefresh(options: QuotaRequestOptions = {}): Promise<QuotaApiResult> {
    return request(REFRESH_PATH, 'POST', REFRESH_TIMEOUT_MS, options);
}
