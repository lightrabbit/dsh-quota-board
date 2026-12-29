/**
 * 内置适配器使用的 HTTP 传输与运行期注入（测试可用 `fetchImpl`/`now`）。
 *
 * 该模块只服务仓库内置的受信任适配器：公开契约不限定传输方式，外部适配器
 * 可以直接使用 `fetch`、SDK 或 RPC。宿主在一次 `adapter.read(ctx)` 调用期间
 * 通过 AsyncLocalStorage 提供测试用的 `fetchImpl` 与逻辑时钟，不把它们塞进
 * 公开的 `AdapterReadContext`。
 *
 * @module dsh-quota-board/core/http
 */

import { AsyncLocalStorage } from 'node:async_hooks';

/** 默认单请求超时（与既有探测层一致）。 */
export const HTTP_TIMEOUT_MS = 10_000;
/** 默认单响应体上限（2 MiB）。 */
export const HTTP_MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface BuiltinRuntimeOptions {
    fetchImpl?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
}

const runtimeStorage = new AsyncLocalStorage<BuiltinRuntimeOptions>();

/** 在给定的内置适配器运行期（fetch/时钟）下执行一段调用。 */
export function withBuiltinRuntime<T>(options: BuiltinRuntimeOptions | undefined, run: () => T): T {
    if (options === undefined || (options.fetchImpl === undefined && options.now === undefined && options.timeoutMs === undefined)) return run();
    return runtimeStorage.run(options, run);
}

/** 内置适配器读取逻辑时钟（测试可注入，否则使用真实时间）。 */
export function builtinNow(): number {
    const now = runtimeStorage.getStore()?.now;
    return now === undefined ? Date.now() : now();
}

/** 内置适配器执行 HTTP 时使用的 fetch（可被宿主测试注入）。 */
export function builtinFetch(): typeof fetch {
    const impl = runtimeStorage.getStore()?.fetchImpl;
    if (impl !== undefined) return impl;
    return (input, init) => globalThis.fetch(input, init);
}

/** 一次 JSON HTTP 响应（只暴露状态、ok 与已解析 body）。 */
export interface HttpResponse {
    status: number;
    ok: boolean;
    body: unknown;
}

export interface HttpRequestOptions {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
}

/**
 * 发起一次受界定的 HTTP 请求并读取 JSON body。
 *
 * 内置适配器默认使用它；不跟随重定向、10 秒超时、2 MiB body 上限。它不承担
 * 第三方传输限制或网络白名单职责——可信适配器可以自由选择自己的传输。
 */
export async function requestJson(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
    const timeoutMs = options.timeoutMs ?? runtimeStorage.getStore()?.timeoutMs ?? HTTP_TIMEOUT_MS;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal === undefined
        ? timeoutSignal
        : AbortSignal.any([options.signal, timeoutSignal]);
    const method = options.method ?? 'GET';
    const response = await builtinFetch()(url, {
        method,
        headers: { ...(options.headers ?? {}), 'accept-encoding': 'identity' },
        redirect: 'error',
        signal,
        ...(options.body !== undefined ? { body: options.body } : {}),
    });
    const body: unknown = await readBoundedJson(response);
    return { status: response.status, ok: response.ok, body };
}

/**
 * 在 {@link HTTP_MAX_BODY_BYTES} 上限内读取 JSON 响应体。
 *
 * 声明的 `content-length` 会先短路掉最直观的情况；流式读取路径
 * 在达到上限时停止计数，因此即使上游少报自身长度，也无法让这里
 * 无界地分配内存。
 */
export async function readBoundedJson(
    response: {
        json?: () => Promise<unknown>;
        body?: ReadableStream<Uint8Array> | null;
        headers?: { get(name: string): string | null };
    },
): Promise<unknown> {
    const declared = Number(response.headers?.get('content-length') ?? Number.NaN);
    if (Number.isFinite(declared) && declared > HTTP_MAX_BODY_BYTES) return undefined;
    if (response.body === undefined || response.body === null || typeof response.json !== 'function') {
        return response.json === undefined ? undefined : response.json().catch(() => undefined);
    }
    try {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value === undefined) continue;
            total += value.byteLength;
            if (total > HTTP_MAX_BODY_BYTES) {
                await reader.cancel().catch(() => undefined);
                return undefined;
            }
            chunks.push(value);
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return JSON.parse(new TextDecoder().decode(merged));
    }
    catch {
        return undefined;
    }
}
