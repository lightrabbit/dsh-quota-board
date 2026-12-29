/**
 * 内置额度适配器组装。
 *
 * 通用 HTTP 适配器是静态单例；QwenWork 通过连接器注入（复用
 * `dsh-qwenwork-connect` 衔接点与 Host LLM 倍率读取），Codex 通过 RPC 注入
 * （复用供应商插件 RPC，不自己刷新 OAuth）；三者都只实现同一
 * `QuotaAdapter.read(ctx)` 协议，不再在 `quota-service` 中保留特殊状态机。
 * 多路由共享账户的适配器可通过公共 `rowGroup` 合并为一次读取、一行输出。
 *
 * @module dsh-quota-board/host/builtin-adapters
 */

import type { Context } from '@deepseek-ai/cordis';
import type { QuotaAdapter } from '../contract/index.js';
import { credentialMissingError } from '../core/adapter-internals.js';
import { createCodexAdapter } from '../core/providers/codex.js';
import type { CodexConnector } from '../core/providers/codex.js';
import { createDeepSeekAdapter } from '../core/providers/deepseek.js';
import { GLM_CN_ADAPTER, GLM_INTL_ADAPTER } from '../core/providers/glm.js';
import { KIMI_CODING_ADAPTER } from '../core/providers/kimi.js';
import { MINIMAX_CN_ADAPTER, MINIMAX_INTL_ADAPTER } from '../core/providers/minimax.js';
import { MOONSHOT_CN_ADAPTER, MOONSHOT_INTL_ADAPTER } from '../core/providers/moonshot.js';
import { OPENCODE_GO_ADAPTER } from '../core/providers/opencode-go.js';
import { OPENROUTER_ADAPTER } from '../core/providers/openrouter.js';
import { createQwenworkAdapter } from '../core/providers/qwenwork.js';
import type { QwenworkConnector } from '../core/providers/qwenwork.js';
import { SILICONFLOW_CN_ADAPTER, SILICONFLOW_INTL_ADAPTER } from '../core/providers/siliconflow.js';
import { ZENMUX_ADAPTER } from '../core/providers/zenmux.js';
import { redactError } from '../core/redaction.js';
import { createCodexRpcClient } from './codex-rpc.js';
import type { CodexRpcClient } from './codex-rpc.js';
import { readCodexCredential } from './credentials.js';
import { deepseekApiKeyEnv } from './namespace.js';
import { readQwenworkRateMultipliers } from './qwenwork-multipliers.js';
import {
    findQwenworkSeamPath,
    isCredentialMissingError,
    loadQwenworkSeam,
} from './qwenwork-seam.js';
import type { QwenworkSeam } from './qwenwork-seam.js';

export interface BuiltInAdapterOptions {
    qwenworkSeam?: QwenworkSeam;
    qwenworkSeamPath?: string;
}

export interface BuiltInAdapterSet {
    adapters: QuotaAdapter[];
    dispose(): Promise<void>;
}

function createQwenworkConnector(ctx: Context, options: BuiltInAdapterOptions): QwenworkConnector {
    const resolveSeam = async (): Promise<QwenworkSeam | undefined> => {
        if (options.qwenworkSeam !== undefined) return options.qwenworkSeam;
        const path = options.qwenworkSeamPath ?? await findQwenworkSeamPath();
        if (path === undefined) return undefined;
        return loadQwenworkSeam(path);
    };
    return {
        async readAccountContext(siteId, signal) {
            const seam = await resolveSeam();
            if (seam === undefined) throw new Error('当前 profile 中未安装或不可用 QwenWork 连接器');
            try {
                signal.throwIfAborted();
                const overview = await seam.getAccountContext({ siteId });
                signal.throwIfAborted();
                return overview;
            }
            catch (error) {
                if (isCredentialMissingError(error)) {
                    throw credentialMissingError(
                        error instanceof Error ? redactError(error) : '缺少 QwenWork 凭据',
                    );
                }
                throw new Error(redactError(error));
            }
        },
        async readRateMultipliers(providerId) {
            return readQwenworkRateMultipliers(ctx, providerId);
        },
    };
}

function createCodexConnector(ctx: Context): CodexConnector {
    let client: CodexRpcClient | undefined;
    const getClient = (): CodexRpcClient => {
        client ??= createCodexRpcClient(ctx);
        return client;
    };
    return {
        async hasSignIn() {
            return (await readCodexCredential(ctx)).present;
        },
        async read(options) {
            return getClient().read({
                ...(options.force ? { force: true } : {}),
                signal: options.signal,
            });
        },
        async dispose() {
            const active = client;
            client = undefined;
            await active?.dispose();
        },
    };
}

/**
 * 构造并返回全部内置适配器；`dispose` 释放 Codex 常驻 RPC 对端连接。
 *
 * @param ctx 宿主上下文（用于 QwenWork 连接器/倍率读取与 Codex RPC）。
 * @param options 测试可注入的 QwenWork 衔接点/路径。
 */
export function createBuiltInAdapters(
    ctx: Context,
    options: BuiltInAdapterOptions = {},
): BuiltInAdapterSet {
    const qwenworkAdapter = createQwenworkAdapter(createQwenworkConnector(ctx, options));
    const codexHandle = createCodexAdapter(createCodexConnector(ctx));
    const adapters: QuotaAdapter[] = [
        createDeepSeekAdapter([deepseekApiKeyEnv(ctx)]),
        MOONSHOT_CN_ADAPTER,
        MOONSHOT_INTL_ADAPTER,
        KIMI_CODING_ADAPTER,
        GLM_CN_ADAPTER,
        GLM_INTL_ADAPTER,
        OPENCODE_GO_ADAPTER,
        MINIMAX_CN_ADAPTER,
        MINIMAX_INTL_ADAPTER,
        OPENROUTER_ADAPTER,
        SILICONFLOW_CN_ADAPTER,
        SILICONFLOW_INTL_ADAPTER,
        ZENMUX_ADAPTER,
        qwenworkAdapter,
        codexHandle.adapter,
    ];
    return {
        adapters,
        dispose: () => codexHandle.dispose(),
    };
}
