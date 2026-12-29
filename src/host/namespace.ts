/**
 * 从 Host 读取外部配置命名空间，覆盖 DSH 已发布过的几种形态：
 * `settings` 服务（`get` 或 `describe`）、在线 Loader 条目
 * 与 `configEditor` 快照。
 *
 * 移植自已审查的 dsh-usage reader，让供应商 `apiKeyEnv`/`baseURL`
 * 等事实无需手读 profile YAML 即可在本 Host 上解析。
 *
 * @module dsh-quota-board/host/namespace
 */

import type { Context } from '@deepseek-ai/cordis';

interface LoaderEntry {
    options: { id: string; name?: string; config?: unknown };
    fiber?: { config?: unknown; effectiveConfig?: unknown };
}

interface LoaderLike {
    entries(): Iterable<LoaderEntry>;
}

/** cosmokit 跨 ESM/CJS 共用的 volatile 引用标记（与 `isVolatile` 同源，避免为此新增包依赖）。 */
const VOLATILE_WRITE_KEY = Symbol.for('cosmokit.volatile.write');

function service<T>(ctx: Context, name: string): T | undefined {
    try {
        const get = (ctx as unknown as { get?: (key: string, strict?: boolean) => unknown }).get;
        if (typeof get !== 'function') return undefined;
        return get.call(ctx, name, false) as T | undefined;
    }
    catch {
        return undefined;
    }
}

function unwrapVolatiles(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
    if (value === null || typeof value !== 'object') return value;
    const getter = (value as { get?: unknown }).get;
    if (VOLATILE_WRITE_KEY in value && typeof getter === 'function') {
        return unwrapVolatiles(getter.call(value), seen);
    }
    if (seen.has(value)) return undefined;
    if (Array.isArray(value)) {
        seen.add(value);
        return value.map(item => unwrapVolatiles(item, seen));
    }
    // 只展开普通对象：Map / Date / 类实例等非配置对象原样保留，绝不误调其 `.get()`。
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    seen.add(value);
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = unwrapVolatiles(item, seen);
    return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepMerge(base: unknown, patch: unknown): unknown {
    if (!isPlainObject(base) || !isPlainObject(patch)) return patch !== undefined ? patch : base;
    const result: Record<string, unknown> = { ...base };
    for (const [key, item] of Object.entries(patch)) {
        if (item === undefined) continue;
        result[key] = isPlainObject(item) && isPlainObject(result[key]) ? deepMerge(result[key], item) : item;
    }
    return result;
}

function matchesNamespace(id: string | undefined, name: string | undefined, ns: string): boolean {
    if (id === ns) return true;
    if (name === `@deepseek-ai/dsh-${ns}`) return true;
    if (name?.endsWith(`/${ns}`) === true) return true;
    if (ns === 'llm-pi-ai' && (id === 'llm' || name === '@deepseek-ai/dsh-llm-pi-ai')) return true;
    if (ns === 'llm-deepseek' && (id === 'llm-deepseek-api-key' || name === '@deepseek-ai/dsh-llm-deepseek-api-key')) return true;
    return false;
}

/**
 * Loader `entry.options.id` 的严格匹配：绝不能用 `id === 'llm'` 匹配 `llm-pi-ai` ——
 * 核心 `@deepseek-ai/dsh-llm` 条目的 id 就是 `'llm'` 且排在 `llm-pi-ai` 前面，误匹配会挡住真正的 pi-ai 配置。
 */
function matchesLoaderNamespace(id: string | undefined, name: string | undefined, ns: string): boolean {
    if (id === ns) return true;
    if (name === `@deepseek-ai/dsh-${ns}` || name?.endsWith(`/${ns}`) === true) return true;
    if (ns === 'llm-pi-ai' && name === '@deepseek-ai/dsh-llm-pi-ai') return true;
    if (ns === 'llm-deepseek' && (id === 'llm-deepseek-api-key' || name === '@deepseek-ai/dsh-llm-deepseek-api-key')) return true;
    return false;
}

/** 防止同名/近似 id 条目的配置结构不对而提前返回，挡住真正的命名空间。 */
function loaderConfigShapeOk(value: unknown, ns: string): boolean {
    if (ns === 'llm-pi-ai') return isPlainObject(value) && isPlainObject(value.providers);
    if (ns === 'llm-deepseek') return isPlainObject(value);
    return value !== undefined;
}

/** 脱敏 describe 可能用来顶替真实值的打码占位符。 */
const REDACTION_MARKERS = ['[redacted]', '***', '<redacted>'];

/** 判断描述值看起来是被隐去/打码，而非真实值。 */
export function looksRedacted(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    const lowered = value.toLowerCase();
    return REDACTION_MARKERS.some(marker => lowered.includes(marker));
}

/**
 * 读取外部配置命名空间已解析的值。
 *
 * 未注册的命名空间读出来是 `undefined`；这里没有代码会把异常抛进
 * 轮询循环。
 *
 * 热路径优先读内存里的 Loader `entry.fiber.effectiveConfig`（激活时传给插件的完整解析值，含
 * schema 默认值与 volatile 实时引用；`fiber.config` 只是不含默认值的原始输入，不能优先用）。
 * 在 DSH 0.3 上 `settings` 服务没有 `get()`，`settings.describe()` 每次都会经
 * `configEditor.configuration()` 同步重读并用 YAML parser 解析全部 profile patch、
 * 再为所有插件条目跑 schema 投影与序列化（单次可达百毫秒级主线程 CPU）。本模块只取
 * 凭据引用名（`apiKeyEnv`）与 `baseURL`，直接从活动 fiber 配置读取即可。
 *
 * 兜底 `settings.describe()` 仍然只用默认（脱敏）视图、绝不传 `{redactSecrets: false}`，
 * 且所有 `apiKeyEnv` 读取仍经 `looksRedacted` 拒绝脱敏占位符。
 */
export function readNamespace(ctx: Context, ns: string): unknown {
    // 注意：不能访问 `ctx.root` / `ctx.loader` 属性（Cordis 代理对未声明 inject 的属性访问会同步抛错），
    // 统一走 `ctx.get(name, false)` 的 `service()` 安全查询；且每个分支独立 try/catch，单分支失败绝不截断后续兜底。
    try {
        const loader = service<LoaderLike>(ctx, 'loader');
        if (loader !== undefined && typeof loader.entries === 'function') {
            for (const entry of loader.entries()) {
                if (!matchesLoaderNamespace(entry.options?.id, entry.options?.name, ns)) continue;
                const raw = entry.fiber?.effectiveConfig ?? entry.fiber?.config ?? entry.options?.config;
                if (raw === undefined) continue;
                const unwrapped = unwrapVolatiles(raw);
                if (loaderConfigShapeOk(unwrapped, ns)) return unwrapped;
            }
        }
    }
    catch {
    // loader 分支失败不阻断 settings / configEditor 兜底。
    }

    try {
        const settings = service<{
            get?(ns: unknown): unknown;
            describe?(options?: unknown): Array<{ ns: string; value: unknown }>;
        }>(ctx, 'settings');
        if (settings !== undefined) {
            if (typeof settings.get === 'function') {
                const value = settings.get(ns);
                if (value !== undefined) return unwrapVolatiles(value);
            }
            if (typeof settings.describe === 'function') {
                const descriptors = settings.describe();
                if (Array.isArray(descriptors)) {
                    const match = descriptors.find(descriptor => matchesNamespace(descriptor.ns, undefined, ns)
                        || (ns === 'llm-pi-ai' && isPlainObject((descriptor.value as { providers?: unknown })?.providers)));
                    if (match !== undefined && match.value !== undefined) return unwrapVolatiles(match.value);
                }
            }
        }
    }
    catch {
    // settings 分支失败继续尝试 configEditor。
    }

    try {
        const editor = service<{
            configuration?(): Array<{
                entry: LoaderEntry;
                inherited: Record<string, unknown>;
                override: Record<string, unknown>;
            }>;
        }>(ctx, 'configEditor');
        if (editor !== undefined && typeof editor.configuration === 'function') {
            const rows = editor.configuration();
            const match = rows.find(row => matchesNamespace(row.entry.options?.id, row.entry.options?.name, ns));
            if (match !== undefined) {
                if (match.entry.fiber?.config !== undefined) return unwrapVolatiles(match.entry.fiber.config);
                return unwrapVolatiles(deepMerge(match.inherited, match.override));
            }
        }
    }
    catch {
    // 所有读取方式都失败时返回 undefined。
    }
    return undefined;
}

/** pi-ai 供应商配置档：凭据引用与来源设置。 */
export interface PiAiProfile {
    apiKeyEnv?: string;
    baseURL?: string;
}

/** 可用的字符串字段：存在、非空且不是脱敏占位符。 */
function readUsableString(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.trim() === '') return undefined;
    return looksRedacted(value) ? undefined : value;
}

/** 在已配置时读取单个供应商的 pi-ai 配置档（llm-pi-ai 命名空间）。 */
/** 从已读取（已解 volatile）的 `llm-pi-ai` section 中提取单个 provider 的引用事实，供批量循环复用。 */
export function piAiProfileFromSection(section: unknown, provider: string): PiAiProfile | undefined {
    if (!isPlainObject(section) || !isPlainObject(section.providers)) return undefined;
    const raw = section.providers[provider] as Record<string, unknown> | undefined;
    if (raw === undefined || raw === null) return undefined;
    const apiKeyEnv = readUsableString(raw.apiKeyEnv);
    const baseURL = readUsableString(raw.baseURL);
    if (apiKeyEnv === undefined && baseURL === undefined) return undefined;
    return { ...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}), ...(baseURL !== undefined ? { baseURL } : {}) };
}

export function piAiProfile(ctx: Context, provider: string): PiAiProfile | undefined {
    return piAiProfileFromSection(readNamespace(ctx, 'llm-pi-ai'), provider);
}

/** DeepSeek 官方适配器的凭据引用名。 */
export function deepseekApiKeyEnv(ctx: Context): string {
    const section = readNamespace(ctx, 'llm-deepseek') as { apiKeyEnv?: unknown } | undefined;
    return readUsableString(section?.apiKeyEnv) ?? 'DEEPSEEK_API_KEY';
}

/** DeepSeek 官方适配器配置的 baseURL。 */
export function deepseekBaseUrl(ctx: Context): string | undefined {
    const section = readNamespace(ctx, 'llm-deepseek') as { baseURL?: unknown } | undefined;
    return readUsableString(section?.baseURL);
}
