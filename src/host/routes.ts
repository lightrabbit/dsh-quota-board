/**
 * 本插件的两条 Host 路由（docs/DESIGN.md §5）：
 *
 * - `GET  /api/dsh-quota-board/overview` —— 返回当前快照。
 * - `POST /api/dsh-quota-board/refresh` —— 强制跑一轮探测，随后
 *   用刷新后的快照应答。
 *
 * 这些是裸 `ctx.webServer` 路由，门禁由插件自己把守：每个请求
 * 都先经过 Host 信任栅栏（`isRequestAllowed`），由它遵从 Host
 * 自身的准入判定，绝不把路由敞开。
 *
 * @module dsh-quota-board/host/routes
 */

import type { Context } from '@deepseek-ai/cordis';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type {} from '@deepseek-ai/dsh-host-webserver';
import { isRequestAllowed } from '../core/fence.js';
import { redactError } from '../core/redaction.js';
import type { QuotaService } from './quota-service.js';

/** 概览路由路径。 */
export const OVERVIEW_PATH = '/api/dsh-quota-board/overview';
/** 刷新路由路径。 */
export const REFRESH_PATH = '/api/dsh-quota-board/refresh';
/** Host 持有相同 revision 的最长时间；必须低于 Client 的 20s 超时。 */
export const OVERVIEW_LONG_POLL_MS = 15_000;

const JSON_HEADERS: OutgoingHttpHeaders = {
    'content-type': 'application/json; charset=utf-8',
    'referrer-policy': 'no-referrer',
};

/** 写一条 JSON 响应。 */
export function writeJson(
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: OutgoingHttpHeaders = {},
): void {
    res.writeHead(status, { ...JSON_HEADERS, ...headers });
    res.end(JSON.stringify(body));
}

/** 请求是否通过了 Host 信任栅栏。 */
export function requestAllowed(ctx: Context, req: IncomingMessage): boolean {
    return isRequestAllowed(ctx, {
        socket: { remoteAddress: req.socket.remoteAddress },
        headers: req.headers,
    });
}

/** 拒绝 Host 未准入的请求。 */
function refuse(res: ServerResponse): void {
    // 401/403 由 Host 自己回应；裸路由对两种情况一律报 403，
    // 使响应区分不出「没带 Cookie」还是「Origin 不一致」。
    writeJson(res, 403, { ok: false, error: '禁止访问' });
}

/** 方法门禁：方法不允许时写入 405 并返回 false。 */
function allowMethod(res: ServerResponse, req: IncomingMessage, methods: readonly string[]): boolean {
    const method = req.method ?? 'GET';
    if (methods.includes(method)) return true;
    res.setHeader('allow', methods.join(', '));
    writeJson(res, 405, { ok: false, error: '请求方法不允许' });
    return false;
}

function quotaEtag(revision: number): string {
    return `"quota-${String(revision)}"`;
}

function revisionFromEtag(value: string | string[] | undefined): number | undefined {
    const etag = Array.isArray(value) ? value[0] : value;
    if (etag === undefined) return undefined;
    const match = /^"quota-([0-9]+)"$/.exec(etag.trim());
    if (match?.[1] === undefined) return undefined;
    const revision = Number(match[1]);
    return Number.isSafeInteger(revision) ? revision : undefined;
}

function writeNotModified(res: ServerResponse, revision: number): void {
    res.writeHead(304, {
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'etag': quotaEtag(revision),
    });
    res.end();
}

/** 构建概览路由。 */
export function makeOverviewRoute(ctx: Context, service: QuotaService, longPollTimeoutMs = OVERVIEW_LONG_POLL_MS): {
    kind: 'exact';
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} {
    return {
        kind: 'exact',
        path: OVERVIEW_PATH,
        async handler(req, res) {
            if (!requestAllowed(ctx, req)) {
                refuse(res);
                return;
            }
            if (!allowMethod(res, req, ['GET', 'HEAD'])) return;
            const requestedRevision = req.method === 'GET' ? revisionFromEtag(req.headers['if-none-match']) : undefined;
            if (requestedRevision === service.revision) {
                const controller = new AbortController();
                const abort = (): void => controller.abort();
                req.once('aborted', abort);
                res.once('close', abort);
                try {
                    const changed = await service.waitForChange(requestedRevision, longPollTimeoutMs, controller.signal);
                    if (controller.signal.aborted || res.destroyed) return;
                    if (!changed) {
                        writeNotModified(res, service.revision);
                        return;
                    }
                }
                finally {
                    req.off('aborted', abort);
                    res.off('close', abort);
                }
            }
            writeJson(res, 200, service.overview(), {
                'cache-control': 'no-store',
                'etag': quotaEtag(service.revision),
            });
        },
    };
}

/** 构建刷新路由。 */
export function makeRefreshRoute(ctx: Context, service: QuotaService): {
    kind: 'exact';
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
} {
    return {
        kind: 'exact',
        path: REFRESH_PATH,
        async handler(req, res) {
            if (!requestAllowed(ctx, req)) {
                refuse(res);
                return;
            }
            if (!allowMethod(res, req, ['POST'])) return;
            try {
                const snapshot = await service.refresh(true);
                writeJson(res, 200, snapshot, { 'cache-control': 'no-store', 'etag': quotaEtag(service.revision) });
            }
            catch (error) {
                // 有意为之：本处理器不持有凭据，所以这里用不了
                // 字面量替换层，只有模式层可用。这已经足够，因为
                // `refresh()` 会把每次探测的错误先经
                // `redactError(err, secret)` 用该探测的凭据脱敏，
                // 之后才进入行数据；能走到这里的只有服务级错误，
                // 其消息由本插件自行拼装。（有意不修：从这儿传凭据
                // 进来，意味着扩大本处理器对机密的知悉范围，却换不来
                // 任何脱敏覆盖上的收益。）
                writeJson(res, 500, {
                    ok: false,
                    error: redactError(error),
                });
            }
        },
    };
}

/**
 * 当 Host 暴露了 Web 服务器时挂载这两条路由。
 *
 * 注册经 `ctx.inject(['webServer'])` 延后执行，所以没有 Web 服务器的
 * 组合就是没有路由，仅此而已。
 */
export function mountQuotaRoutes(ctx: Context, service: QuotaService): void {
    ctx.inject(['webServer'], (inner) => {
        inner.effect(() => {
            const webServer = inner.webServer;
            const disposers = [
                webServer.register(makeOverviewRoute(ctx, service)),
                webServer.register(makeRefreshRoute(ctx, service)),
            ];
            return () => {
                for (const dispose of disposers) {
                    try {
                        dispose();
                    }
                    catch {
                        // 过期的清理函数不得阻塞插件销毁。
                    }
                }
            };
        }, 'quota-board: routes');
    });
}
