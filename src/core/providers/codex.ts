/**
 * Codex 纯解析（`rateLimits[]` 投影与账号 id 读取）。
 *
 * 传输层是供应商插件的 RPC（`src/host/codex-rpc.ts`）；本模块保持为纯
 * 叶子模块，使其规则无需真实连接即可测试。
 *
 * @module dsh-quota-board/core/providers/codex
 */

import type { PeriodicQuota, QuotaAdapter } from '../../contract/index.js';
import { credentialMissingError, markConnectorAdapter, readForceFlag } from '../adapter-internals.js';
import {
    clampPercent,
    rateWindow,
    str,
    toIsoMs,
    toNum,
    WINDOW_TOLERANCE,
} from '../shared.js';
import type { QuotaWindow } from '../types.js';

/**
 * 把 Codex 以秒计的窗口长度映射到共享窗口词表。
 *
 * 匹配按数值 ±5% 容差进行、绝不按位置匹配：实测真实 API 时*主*
 * 窗口是周窗口；若假定主窗口为 5h，就会把每一个窗口
 * 都标错分类。
 */
export function codexWindowKey(seconds: number | undefined): string {
    if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return 'window';
    const known: ReadonlyArray<readonly [number, string]> = [
        [18000, '5h'],
        [86400, 'day'],
        [604800, 'week'],
        [2592000, 'month'],
        [31536000, 'year'],
    ];
    for (const [expected, key] of known) {
        if (seconds >= expected * (1 - WINDOW_TOLERANCE) && seconds <= expected * (1 + WINDOW_TOLERANCE)) return key;
    }
    const hours = seconds / 3600;
    return hours >= 24 ? `${String(Math.round(hours / 24))}d` : `${String(Math.max(1, Math.round(hours)))}h`;
}

/**
 * 把 Codex 插件的用量投影（`rateLimits[]`）转成限额窗口。
 *
 * 该投影中的 `resetsAt` 是 epoch **秒**；窗口长度来自
 * `windowSeconds`。两者共同用于推导起点，并标记为估算值。
 */
export function parseCodexRateLimits(rateLimits: unknown): QuotaWindow[] {
    if (!Array.isArray(rateLimits)) return [];
    const windows: QuotaWindow[] = [];
    for (const entry of rateLimits) {
        if (typeof entry !== 'object' || entry === null) continue;
        const limit = entry as Record<string, unknown>;
        const limitId = str(limit.id) ?? 'codex';
        const limitName = str(limit.name);
        const rows = Array.isArray(limit.windows) ? limit.windows : [];
        for (const row of rows) {
            if (typeof row !== 'object' || row === null) continue;
            const window = row as Record<string, unknown>;
            const usedPercent = toNum(window.usedPercent);
            const seconds = toNum(window.windowSeconds);
            const resetsAt = toNum(window.resetsAt);
            const key = codexWindowKey(seconds);
            const id = limitId === 'codex' ? key : `${limitId}:${key}`;
            windows.push(rateWindow({
                id,
                label: limitName === undefined || limitId === 'codex' ? key : `${limitName} · ${key}`,
                ...(usedPercent !== undefined ? { usedPercent: clampPercent(usedPercent) } : {}),
                ...(resetsAt !== undefined ? { resetAtMs: toIsoMs(resetsAt) } : {}),
                ...(seconds !== undefined ? { windowLengthMs: seconds * 1000 } : {}),
            }));
        }
    }
    return windows;
}

/**
 * 从已存储的 Codex OAuth 授权载荷中读取 ChatGPT 账号 id。
 *
 * pi-ai 写入 `accountId`；较旧记录（以及 dsh-usage 的读法）使用
 * `chatgpt_account_id`。两个名字都接受，按此顺序优先。
 */
export function codexAccountId(payload: unknown): string | undefined {
    if (typeof payload !== 'object' || payload === null) return undefined;
    const record = payload as Record<string, unknown>;
    return str(record.accountId) ?? str(record.chatgpt_account_id);
}

/** Codex 连接器返回的 RPC 读取结果（兼容旧 wire 投影再投影为契约额度）。 */
export interface CodexConnectorReadResult {
    planName?: string;
    windows: readonly QuotaWindow[];
    errors: readonly string[];
}

/** 宿主注入的 Codex 连接器能力（只复用 RPC 客户端与登录检测）。 */
export interface CodexConnector {
    /** 是否存在 Codex 登录；不存在时适配器抛出结构性凭据缺失。 */
    hasSignIn(): Promise<boolean>;
    /** 通过供应商插件 RPC 读取一次用量投影。 */
    read(options: { force: boolean; signal: AbortSignal }): Promise<CodexConnectorReadResult>;
    /** 释放连接器持有的 Peer/客户端资源。 */
    dispose(): Promise<void>;
}

/** Codex 适配器构造结果（含内置客户端清理钩子）。 */
export interface CodexAdapterHandle {
    adapter: QuotaAdapter;
    dispose(): Promise<void>;
}

/** 将 RPC wire 窗口转回契约周期额度（起点估算统一交给投影层）。 */
function codexWireToQuota(window: QuotaWindow): PeriodicQuota | undefined {
    if (window.kind !== 'rate') return undefined;
    const usedPercent = window.usedPercent;
    const used = window.used;
    const remaining = window.remaining;
    if (usedPercent === undefined && used === undefined && remaining === undefined) return undefined;
    return {
        id: window.id,
        label: window.label,
        kind: 'periodic',
        ...(usedPercent !== undefined ? { usedPercent } : {}),
        ...(used !== undefined ? { used } : {}),
        ...(remaining !== undefined ? { remaining } : {}),
        ...(window.limit !== undefined ? { limit: window.limit } : {}),
        ...(window.currency !== undefined ? { unit: window.currency } : {}),
        ...(window.windowLengthMs !== undefined ? { periodMs: window.windowLengthMs } : {}),
        ...(window.resetAtMs !== undefined ? { resetAtMs: window.resetAtMs } : {}),
        ...(window.windowStartMs !== undefined && window.startIsEstimate !== true
            ? { windowStartMs: window.windowStartMs }
            : {}),
        ...(window.blocked === true ? { blocked: true } : {}),
    };
}

/**
 * 将 Codex 供应商插件的 RPC 封装为标准 `QuotaAdapter`。
 *
 * 常驻 owner Peer 由注入的 `connector` 持有；宿主卸载时调用返回的 `dispose` 释放。
 */
export function createCodexAdapter(connector: CodexConnector): CodexAdapterHandle {
    const adapter: QuotaAdapter = markConnectorAdapter({
        apiVersion: 1,
        id: 'openai-codex',
        displayName: 'Codex (ChatGPT)',
        match: {
            routeIds: ['openai-codex'],
        },
        credential: { allowOAuth: true },
        async read(ctx) {
            if (!(await connector.hasSignIn())) {
                throw credentialMissingError('Codex 订阅未登录');
            }
            const result = await connector.read({ force: readForceFlag(ctx), signal: ctx.signal });
            const quotas: PeriodicQuota[] = [];
            for (const window of result.windows) {
                const quota = codexWireToQuota(window);
                if (quota !== undefined) quotas.push(quota);
            }
            if (quotas.length === 0) {
                throw new Error(result.errors[0] ?? 'Codex 额度暂不可用');
            }
            return {
                ...(result.planName !== undefined ? { planName: result.planName } : {}),
                quotas,
            };
        },
    });
    return {
        adapter,
        dispose: async () => {
            await connector.dispose();
        },
    };
}
