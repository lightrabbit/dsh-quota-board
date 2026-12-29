/**
 * 额度探测的凭据解析（`docs/DESIGN.md` §2「凭据链」）。
 *
 * 凭据链沿用 dsh-usage 已审计的方案：先查 pi-ai 凭据记录
 * （api-key 记录，或 OAuth 授权——供应商专用路径可能使用
 * 其中的 `access` 令牌），再经 Host 凭据服务解析 profile
 * 的 `apiKeyEnv` 引用，然后是 DeepSeek 专用默认值，最后无凭据。
 *
 * 只有凭据的种类（`kind`）会离开本模块。值只交给探测构建后
 * 即丢弃；这里绝不记录、持久化凭据，也绝不把秘密返回给
 * 会序列化的调用方。
 *
 * Codex 是特例（D2）：本插件不探测 chatgpt.com、不刷新
 * OAuth，因此 Codex 凭据检测只按该行的凭据种类回答
 * 「是否已登录」。
 *
 * @module dsh-quota-board/host/credentials
 */

import type { Context } from '@deepseek-ai/cordis';
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials';
import { codexAccountId } from '../core/providers/codex.js';
import type { CredentialKind } from '../core/types.js';
import { deepseekApiKeyEnv, piAiProfile, piAiProfileFromSection } from './namespace.js';

/** 本插件用到的 Host 凭据服务子集。 */
export interface CredentialSeam {
    readRecord(key: unknown): Promise<{ kind: string; key?: string; payload?: unknown } | undefined>;
    resolve(ref: unknown): Promise<{ value: string } | undefined>;
}

/** 已解析的凭据：种类加上仅限本次请求的秘密值（绝不序列化）。 */
export interface ResolvedCredential {
    kind: CredentialKind;
    /** 仅在探测构建时存在；绝不复制进快照。 */
    key?: string;
    accountId?: string;
    envName?: string;
}

/** Host 凭据服务：仅当当前宿主环境提供该服务时可用。 */
export function credentialsService(ctx: Context): CredentialSeam | undefined {
    try {
        const get = (ctx as unknown as { get?: (key: string, strict?: boolean) => unknown }).get;
        if (typeof get !== 'function') return undefined;
        const value = get.call(ctx, 'credentials', false) as Partial<CredentialSeam> | undefined;
        if (value === undefined || value === null) return undefined;
        if (typeof value.readRecord !== 'function' || typeof value.resolve !== 'function') return undefined;
        return value as CredentialSeam;
    }
    catch {
        return undefined;
    }
}

function readString(record: Record<string, unknown>, ...names: string[]): string | undefined {
    for (const name of names) {
        const value = record[name];
        if (typeof value === 'string' && value !== '') return value;
    }
    return undefined;
}

/**
 * 解析一条路由背后的凭据。
 *
 * @param ctx 宿主上下文。
 * @param provider 供应商路由 key。
 * @param options `envFallback` 名称会在 profile 自身的 `apiKeyEnv`
 *   之后按顺序尝试，这样 profile 缺失时路由仍能解析出凭据。
 */
export async function resolveProviderCredential(
    ctx: Context,
    provider: string,
    options: { envFallback?: readonly string[]; allowOauth?: boolean; piAiSection?: () => unknown } = {},
): Promise<ResolvedCredential> {
    const credentials = credentialsService(ctx);
    if (credentials === undefined) return { kind: 'none' };
    try {
        const record = await credentials.readRecord(credentialKey('llm-pi-ai', provider));
        if (record?.kind === 'api-key' && typeof record.key === 'string' && record.key !== '') {
            return { kind: 'api-key', key: record.key };
        }
        if (record?.kind === 'grant' && typeof record.payload === 'object' && record.payload !== null) {
            const payload = record.payload as Record<string, unknown>;
            const access = readString(payload, 'access');
            const accountId = codexAccountId(payload);
            if (access !== undefined && options.allowOauth === true) {
                return { kind: 'oauth', key: access, ...(accountId !== undefined ? { accountId } : {}) };
            }
            return { kind: 'oauth', ...(accountId !== undefined ? { accountId } : {}) };
        }
    }
    catch {
    // 无效的凭据记录 id 一律按缺失处理。
    }
    try {
        const profile = options.piAiSection !== undefined
            ? piAiProfileFromSection(options.piAiSection(), provider)
            : piAiProfile(ctx, provider);
        const candidates: string[] = [];
        if (typeof profile?.apiKeyEnv === 'string' && profile.apiKeyEnv !== '') candidates.push(profile.apiKeyEnv);
        for (const name of options.envFallback ?? []) if (!candidates.includes(name)) candidates.push(name);
        for (const envName of candidates) {
            try {
                const resolved = await credentials.resolve(credentialRef(envName));
                if (resolved?.value !== undefined && resolved.value !== '') {
                    return { kind: 'env', key: resolved.value, envName };
                }
            }
            catch {
                // 引用格式错误按缺失处理；继续尝试下一个候选。
            }
        }
    }
    catch {
    // profile 格式错误按缺失处理。
    }
    return { kind: 'none' };
}

/** Codex 登录的事实信息；绝不返回令牌。 */
export interface CodexCredentialFacts {
    /** 任一受管存储中存有 Codex OAuth 访问令牌时为真。 */
    present: boolean;
    /** 账户 id，仅限请求内保留（D2 复用供应商插件的 RPC）。 */
    accountId?: string;
    source?: 'accounts-record' | 'oauth-ref' | 'pi-ai-record';
}

/**
 * 检测是否存在 Codex 登录，不使用也不刷新令牌。
 *
 * 接受的来源：codex-subscription 账户凭据库、旧版 OAuth
 * 引用，以及 pi-ai 授权记录。账户 id 从 `accountId`
 * 或 `chatgpt_account_id` 读取（pi-ai 写入前者）。
 */
export async function readCodexCredential(ctx: Context): Promise<CodexCredentialFacts> {
    const credentials = credentialsService(ctx);
    if (credentials === undefined) return { present: false };
    try {
        const record = await credentials.readRecord(credentialKey('codex-subscription', 'accounts'));
        if (record?.kind === 'grant' && typeof record.payload === 'object' && record.payload !== null) {
            const payload = record.payload as Record<string, unknown>;
            const accounts = Array.isArray(payload.accounts) ? payload.accounts : [];
            const activeId = readString(payload, 'activeId', 'legacyAccountId');
            const candidates = accounts.filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null);
            const ordered = activeId === undefined
                ? candidates
                : [...candidates].sort((left, right) => Number(readString(right, 'id') === activeId) - Number(readString(left, 'id') === activeId));
            for (const account of ordered) {
                const credential = account.credential;
                if (typeof credential !== 'object' || credential === null) continue;
                const inner = credential as Record<string, unknown>;
                const access = readString(inner, 'access');
                const accountId = codexAccountId(inner);
                if (access !== undefined) {
                    return { present: true, source: 'accounts-record', ...(accountId !== undefined ? { accountId } : {}) };
                }
            }
        }
    }
    catch {
    // 缺失或无效的凭据记录一律视为未登录。
    }
    try {
        const resolved = await credentials.resolve(credentialRef('OPENAI_CODEX_SUBSCRIPTION_OAUTH'));
        if (resolved?.value !== undefined && resolved.value !== '') {
            let parsed: unknown;
            try {
                parsed = JSON.parse(resolved.value);
            }
            catch {
                parsed = undefined;
            }
            if (typeof parsed === 'object' && parsed !== null) {
                const payload = parsed as Record<string, unknown>;
                const access = readString(payload, 'access');
                const accountId = codexAccountId(payload);
                if (access !== undefined) {
                    return { present: true, source: 'oauth-ref', ...(accountId !== undefined ? { accountId } : {}) };
                }
            }
        }
    }
    catch {
    // 未设置的引用按缺失处理。
    }
    try {
        const record = await credentials.readRecord(credentialKey('llm-pi-ai', 'openai-codex'));
        if (record?.kind === 'grant' && typeof record.payload === 'object' && record.payload !== null) {
            const payload = record.payload as Record<string, unknown>;
            const access = readString(payload, 'access');
            const accountId = codexAccountId(payload);
            if (access !== undefined) {
                return { present: true, source: 'pi-ai-record', ...(accountId !== undefined ? { accountId } : {}) };
            }
        }
    }
    catch {
    // 记录缺失时按缺失处理。
    }
    return { present: false };
}

/** DeepSeek 官方环境变量引用（供没有 profile 时兜底）。 */
export function deepseekEnvFallback(ctx: Context): string {
    return deepseekApiKeyEnv(ctx);
}
