/**
 * 经由供应商插件自有 RPC 获取 Codex 额度（DESIGN D2）。
 *
 * `dsh-codex-subscription` 插件在 Host Connection 的 fetch 注册表上注册了
 * `POST /api/codex-subscription/usage`，返回浏览器安全的投影
 * （`rateLimits[]` 含 `usedPercent`、`windowSeconds`、`resetsAt`）。
 * 本模块**进程内**调用该路由：它组合共享的 `/api` fetch handler，
 * 并交给它一个 owner Peer，因此这里既不需要 HTTP 跳数，也不需要
 * 浏览器 cookie 和 OAuth 刷新。
 *
 * 刷新职责留在供应商侧：未登录或待续期的应答只作为错误行呈现，
 * 绝不在本地修复。
 *
 * ## 安全说明（owner 级能力）
 *
 * `createPeer({ principal: { kind: 'owner' } })` 是 OWNER 级身份：共享的
 * `/api` handler 会放行它访问 Host 暴露的任意精确 Fetch 路由，而不只是
 * 这一条。因此本模块：
 *
 * - 只调用唯一一条硬编码的只读路径（{@link CODEX_USAGE_PATH}，无插值的
 *   常量），并使用固定包络；
 * - 在服务整个生命周期内复用同一个 Peer（{@link createCodexRpcClient}），
 *   而不是每周期新建一个，并随服务一起销毁；
 * - 不做任何其他 `/api` 分发。要在这里加第二处调用，必须先对目标端点
 *   的权限做安全评审。
 *
 * @module dsh-quota-board/host/codex-rpc
 */

import type { Context } from '@deepseek-ai/cordis';
import { parseCodexRateLimits } from '../core/providers/codex.js';
import { redactError, sanitizeError } from '../core/redaction.js';
import type { QuotaWindow } from '../core/types.js';

/** Codex RPC 端点路径（供应商插件契约）。 */
export const CODEX_USAGE_PATH = '/api/codex-subscription/usage';
/** 客户端包络中携带的 Codex RPC 方法名。 */
export const CODEX_USAGE_METHOD = 'codex-subscription/usage';
/** 单次进程内 RPC 调用的最长耗时。 */
export const CODEX_RPC_TIMEOUT_MS = 20_000;

/** 本模块组合的 Host connection 服务的那一部分。 */
interface SharedFetchConnection {
    createSharedFetchHandler(channel: '/api'): {
        fetch(request: Request, peer: unknown): Promise<Response>;
    };
    createPeer(options: { principal: { kind: 'owner' }; interactions?: 'answer' | 'none' }): { dispose?(): Promise<void> };
}

/** 一次 Codex 额度读取。 */
export interface CodexQuotaResult {
    windows: QuotaWindow[];
    planName?: string;
    errors: string[];
}

/**
 * 单次读取的选项。
 *
 * `force` 请求供应商绕过其自身的 TTL 缓存。只有用户显式刷新或
 * agent 传 `refresh:true` 才会设置它；定时周期必须尊重供应商
 * 自身的节奏。
 */
export interface CodexReadOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
    force?: boolean;
}

/** 长期存活的 Codex RPC 客户端：一个 owner Peer，跨周期复用。 */
export interface CodexRpcClient {
    read(options?: CodexReadOptions): Promise<CodexQuotaResult>;
    dispose(): Promise<void>;
}

function connectionService(ctx: Context): SharedFetchConnection | undefined {
    try {
        const get = (ctx as unknown as { get?: (key: string, strict?: boolean) => unknown }).get;
        if (typeof get !== 'function') return undefined;
        const value = get.call(ctx, 'connection', false) as Partial<SharedFetchConnection> | undefined;
        if (value === undefined || value === null) return undefined;
        if (typeof value.createSharedFetchHandler !== 'function' || typeof value.createPeer !== 'function') return undefined;
        return value as SharedFetchConnection;
    }
    catch {
        return undefined;
    }
}

let rpcSequence = 0;

/**
 * 创建一个长期存活的 Codex RPC 客户端。
 *
 * owner Peer 在首次读取时惰性创建，之后每个周期都**复用**：
 * 若每次轮询都新建 Peer，就会不断分配 owner 身份；若不及时
 * 销毁就会逐周期泄漏一个。复用同一个 Peer 并由 `dispose()`
 * 随服务统一释放，才能避免这类泄漏。
 *
 * @param ctx 暴露 connection 服务的 Host 上下文。
 */
export function createCodexRpcClient(ctx: Context): CodexRpcClient {
    let peer: { dispose?(): Promise<void> } | undefined;
    let disposed = false;

    return {
        async read(options = {}) {
            const result: CodexQuotaResult = { windows: [], errors: [] };
            if (disposed) {
                result.errors.push('Codex 额度 RPC 客户端已销毁');
                return result;
            }
            const connection = connectionService(ctx);
            if (connection === undefined) {
                result.errors.push('Codex 额度 RPC 不可用（供应商插件未连接）');
                return result;
            }
            try {
                const handler = connection.createSharedFetchHandler('/api');
                peer ??= connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' });
                const timeoutMs = options.timeoutMs ?? CODEX_RPC_TIMEOUT_MS;
                const signal = options.signal === undefined
                    ? AbortSignal.timeout(timeoutMs)
                    : AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]);
                rpcSequence += 1;
                const request = new Request(`http://dsh.invalid${CODEX_USAGE_PATH}`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({
                        type: 'client-request',
                        rpcId: `dsh-quota-board-${String(rpcSequence)}`,
                        method: CODEX_USAGE_METHOD,
                        // 供应商读取 `payload.force === true`；空 payload 走它的
                        // 缓存路径。只在被要求时才传 force，让两种意图在 wire
                        // 上可区分。
                        payload: options.force === true ? { force: true } : {},
                    }),
                    signal,
                });
                const response = await handler.fetch(request, peer);
                if (!response.ok) {
                    result.errors.push(`Codex 额度 RPC 请求失败：HTTP ${String(response.status)}`);
                    return result;
                }
                const envelope: unknown = await response.json().catch(() => undefined);
                const parsed = parseRpcEnvelope(envelope);
                if (parsed === undefined) {
                    result.errors.push('Codex 额度 RPC 返回了无效的包络');
                    return result;
                }
                if (!parsed.ok) {
                    result.errors.push(sanitizeError(`Codex: ${parsed.error}`));
                    return result;
                }
                const value = parsed.value;
                if (typeof value !== 'object' || value === null) {
                    result.errors.push('Codex 额度 RPC 未返回用量数据');
                    return result;
                }
                const record = value as Record<string, unknown>;
                const windows = parseCodexRateLimits(record.rateLimits);
                if (windows.length === 0) {
                    result.errors.push('Codex 额度 RPC 未返回限额窗口');
                    return result;
                }
                result.windows.push(...windows);
                if (typeof record.planType === 'string' && record.planType !== '') result.planName = record.planType;
                return result;
            }
            catch (error) {
                result.errors.push(redactError(error));
                return result;
            }
        },
        async dispose() {
            disposed = true;
            const current = peer;
            peer = undefined;
            try {
                await current?.dispose?.();
            }
            catch {
                // Peer 的销毁绝不允许掩盖额度读取结果。
            }
        },
    };
}

/**
 * 用临时客户端读取一次 Codex 额度投影。
 *
 * 方便一次性调用方（测试、探测）使用。长期使用者（额度服务）
 * 必须持有 {@link createCodexRpcClient} 实例，让 owner Peer 被复用
 * 并随服务一起销毁。
 */
export async function readCodexQuota(
    ctx: Context,
    options: CodexReadOptions = {},
): Promise<CodexQuotaResult> {
    const client = createCodexRpcClient(ctx);
    try {
        return await client.read(options);
    }
    finally {
        await client.dispose();
    }
}

/** RPC 包络的成功/失败两半；格式不合规范时为 undefined。 */
export function parseRpcEnvelope(value: unknown): { ok: true; value: unknown } | { ok: false; error: string } | undefined {
    if (typeof value !== 'object' || value === null) return undefined;
    const envelope = value as Record<string, unknown>;
    if (envelope.type !== 'server-response') return undefined;
    const result = envelope.result;
    if (typeof result !== 'object' || result === null) return undefined;
    const body = result as Record<string, unknown>;
    if (body.ok === true) return { ok: true, value: body.value };
    if (body.ok === false) {
        const error = body.error;
        const message = typeof error === 'object' && error !== null
            ? (error as Record<string, unknown>).message
            : undefined;
        if (typeof message === 'string') return { ok: false, error: message };
        return { ok: false, error: '请求失败' };
    }
    return undefined;
}
