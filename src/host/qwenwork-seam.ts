/**
 * 经由 `dsh-qwenwork-connect` 凭据衔接点获取 QwenWork 额度
 * （DESIGN D3）。
 *
 * 衔接点负责 OAuth 生命周期（其 `getAccountContext` 会刷新并重新
 * 持久化轮换中的刷新令牌），也负责为 VPC 租户推导网关端点。在这
 * 里重新实现任何一方都会破坏下一次刷新，所以本模块只从活跃
 * profile 的 `node_modules` 解析出衔接点模块，并消费其归一化
 * 结果。
 *
 * 解析方式刻意保持显式：本插件以 `link:` 方式安装进 profile，
 * 裸说明符会解析到本 bundle 自己的 `node_modules` 而非 profile 目录。
 * 活跃 profile 通过匹配指向本包的 `dsh-quota-board` 链接
 * 来找到。
 *
 * @module dsh-quota-board/host/qwenwork-seam
 */

import { readdir, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseQwenworkOverview } from '../core/providers/qwenwork.js';
import type { QwenworkParse } from '../core/providers/qwenwork.js';
import { redactError } from '../core/redaction.js';
import { dshHome } from './dsh-home.js';

/** 被复用衔接点所在的包。 */
export const QWENWORK_PACKAGE = 'dsh-qwenwork-connect';
/** 该包内的衔接点模块。 */
export const QWENWORK_SEAM_SUBPATH = 'lib/credentials-seam.js';
/** 本插件自身的包名（用于识别活跃 profile）。 */
const OWN_PACKAGE = 'dsh-quota-board';

/** 本插件消费的衔接点接口。 */
export interface QwenworkSeam {
    getAccountContext(opts?: { siteId?: string }): Promise<unknown>;
    /** 该衔接点当前是否接入了真实实现。 */
    isWired?(opts?: { siteId?: string }): Promise<boolean>;
}

/** profile 匹配与 dsh-home 相关输入，测试时可注入。 */
export interface SeamDiscoveryOptions {
    /** 直接覆盖 profile 目录。 */
    profileDir?: string;
    /** 覆盖 `$DSH_HOME`。 */
    dshHomeDir?: string;
    /** 本包根目录（默认为构建产物的上上级目录）。 */
    packageRoot?: string;
}

function defaultPackageRoot(): string {
    // dist/host/qwenwork-seam.js → dist/host → dist → 包根目录
    return dirname(dirname(dirname(fileURLToPath(import.meta.url))));
}

function seamPathInProfile(profileDir: string): string {
    return join(profileDir, 'node_modules', QWENWORK_PACKAGE, QWENWORK_SEAM_SUBPATH);
}

async function sameDirectory(left: string, right: string): Promise<boolean> {
    try {
        const [a, b] = await Promise.all([realpath(left), realpath(right)]);
        return a === b;
    }
    catch {
        return false;
    }
}

/**
 * 在拥有本插件的 profile 中查找衔接点模块。
 *
 * 只有 `node_modules/dsh-quota-board` 解析到本包的 profile 才算数。
 * 一个 DSH home 目录可能存放多个独立 profile（web、headless），凭据
 * 彼此分开，所以若放宽成「任何有衔接点的 profile 都行」，可能把
 * 另一个 profile 的账号当成当前账号展示。当没有任何 profile 拥有
 * 本包（开发检出、测试）时，答案就是「未找到」，由调用方报告
 * 连接器不可用。
 *
 * @returns 衔接点的绝对路径；没有所属 profile 提供它时为 undefined。
 */
export async function findQwenworkSeamPath(options: SeamDiscoveryOptions = {}): Promise<string | undefined> {
    if (options.profileDir !== undefined) {
        const candidate = seamPathInProfile(options.profileDir);
        return existsSync(candidate) ? candidate : undefined;
    }
    const home = options.dshHomeDir ?? dshHome();
    const profilesDir = join(home, 'profiles');
    let profiles: string[];
    try {
        profiles = (await readdir(profilesDir, { withFileTypes: true }))
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name);
    }
    catch {
        return undefined;
    }
    // 只有链接了本包的 profile 才能提供衔接点：别的 profile 的凭据
    // 是另一个账号，不是回退选项。
    const packageRoot = options.packageRoot ?? defaultPackageRoot();
    for (const name of [...profiles].sort()) {
        const profileDir = join(profilesDir, name);
        if (!(await sameDirectory(join(profileDir, 'node_modules', OWN_PACKAGE), packageRoot))) continue;
        const candidate = seamPathInProfile(profileDir);
        if (existsSync(candidate)) return candidate;
    }
    return undefined;
}

const seamCache = new Map<string, Promise<QwenworkSeam | undefined>>();

/** 按路径加载（并记忆化）一个衔接点模块。 */
export async function loadQwenworkSeam(path: string): Promise<QwenworkSeam | undefined> {
    const cached = seamCache.get(path);
    if (cached !== undefined) return cached;
    const loading = (async (): Promise<QwenworkSeam | undefined> => {
        try {
            const module = await import(pathToFileURL(path).href);
            const candidate = module as { getAccountContext?: unknown };
            if (typeof candidate.getAccountContext !== 'function') return undefined;
            return candidate as unknown as QwenworkSeam;
        }
        catch {
            return undefined;
        }
    })();
    seamCache.set(path, loading);
    return loading;
}

/** 丢弃已记忆的衔接点模块（测试在 fixture 之间调用）。 */
export function resetQwenworkSeamCache(): void {
    seamCache.clear();
}

/**
 * 连接器的「无凭据」结构化错误码。
 *
 * 账号只是未登录时，衔接点会抛出带该码的自有 `QwenAuthError`——
 * 这与「刷新调用失败」是两回事。
 */
export const CREDENTIALS_MISSING_CODE = 'CREDENTIALS_MISSING';

/** 一次 QwenWork 探测的结果。 */
export interface QwenworkProbeResult {
    data?: QwenworkParse;
    errors: string[];
    /** 连接器暴露的错误码（若有）。 */
    code?: string;
    /**
   * 仅当失败属于结构性的「无凭据」而非瞬时网络/刷新失败时才为
   * true。Host 行状态由它驱动。
   */
    credentialMissing?: boolean;
}

/** 判断某个错误（或其消息）是否为衔接点的「无凭据」形态。 */
export function isCredentialMissingError(error: unknown): boolean {
    if (error === null || error === undefined) return false;
    const code = typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    if (typeof code === 'string' && code.toUpperCase().includes(CREDENTIALS_MISSING_CODE)) return true;
    const message = error instanceof Error ? error.message : String(error);
    return /CREDENTIALS_MISSING|尚未接入|未登录|not signed in|no credential/i.test(message);
}

/**
 * 经由衔接点探测一个 QwenWork 站点。
 *
 * @param seam 已加载的衔接点模块。
 * @param siteId 供应商 `qwenwork` 对应 `cn`，`qwenwork-intl` 对应 `intl`。
 */
export async function probeQwenwork(
    seam: QwenworkSeam,
    siteId: 'cn' | 'intl',
    options: { signal?: AbortSignal } = {},
): Promise<QwenworkProbeResult> {
    const result: QwenworkProbeResult = { errors: [] };
    try {
        options.signal?.throwIfAborted();
        const overview = await seam.getAccountContext({ siteId });
        // 衔接点等待期间发生的断连/中止，不得被上报成一次成功
        // 但内容为空白的读取。
        options.signal?.throwIfAborted();
        const parsed = parseQwenworkOverview(overview);
        if (parsed === undefined) {
            result.errors.push('无法识别的 QwenWork 账户上下文');
            return result;
        }
        result.data = parsed;
        return result;
    }
    catch (error) {
        const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
        if (typeof code === 'string') result.code = code;
        result.credentialMissing = isCredentialMissingError(error);
        result.errors.push(redactError(error));
        return result;
    }
}
