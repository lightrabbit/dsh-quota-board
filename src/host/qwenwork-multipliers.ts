/**
 * QwenWork 模型计费倍率。
 *
 * QwenWork 对模型的计费是在套餐积分池上打一个**倍率**，而不是按
 * 每 token 单价（`billingRate`、`×0.10` / `×1.00` / 免费）。这与
 * `pricing` 行（每 1M token 单价）是两种不同事实，所以它落在
 * `ProviderQuota.rateMultipliers`，绝不进 `pricing`。
 *
 * ## 数字从哪来（以及为什么这条路径正当）
 *
 * 连接器自己的目录存储是闭包局部的，其 HTTP 状态路由又在回环
 * 信任栅栏后面，别家插件都读不到。不过连接器确实把同一份目录
 * 发布进了 **Host 的 LLM 注册表**：它注册的每个模型描述符都
 * 带着如下格式的 `name` / `description`：
 *
 *     name        = `${shortName} · x${rate.toFixed(2)} · 默认/推荐/新`
 *     description = `视觉 · 1M · x1.00`
 *
 * 由连接器的 `displayName()` 从*实时*目录存储构建
 * （`dsh-qwenwork-connect/lib/models.js:170-183`，注册于
 * `lib/index.js:608`）。`ctx.llm.listModels(provider)` 正是暴露这些
 * 描述符的 Host 服务——与模型选择器渲染的是同一份数据。
 *
 * 所以本模块读取的是**已注入的 Host 状态**：不需要 COSY 签名、
 * 不需要自己的凭据对象、不发 HTTP 调用、也不绕过信任栅栏。
 * 代价是倍率以格式化文本形式到达，需要再把它
 * 解析回数字；解析不出来的直接丢弃——宁缺毋造，
 * 倍率缺失总好过编造一个。
 *
 * @module dsh-quota-board/host/qwenwork-multipliers
 */

import type { Context } from '@deepseek-ai/cordis';
import type { RateMultiplier } from '../core/types.js';

/** LLM 注册表 发布出来的单个模型描述符。 */
export interface LlmModelDescriptorLike {
    id?: unknown;
    name?: unknown;
    description?: unknown;
}

/** 本模块读取的 Host LLM 运行时的那一部分。 */
interface LlmModelCatalogLike {
    listModels?(provider: string): Promise<readonly LlmModelDescriptorLike[]>;
}

/** 倍率展示为两位小数（`x0.10`），按这个形状解析。 */
const RATE_SEGMENT = /^x(\d+(?:\.\d+)?)$/u;
/** 连接器对零倍率的说法（`formatRate(0)`）。 */
const FREE_SEGMENT = '免费';
/** 连接器 `displayName()` 使用的分段分隔符（` · `）。 */
const SEGMENT_SEPARATOR = ' · ';

/**
 * 从描述符标签中解析出一个倍率。
 *
 * 接受连接器自有的两种形式：独立的 `x1.00` 段，或表示零倍率模型的
 * 字面量 `免费`。
 *
 * @param label 单个 `·` 分隔的段，或完整标签。
 * @returns 解析出的倍率；文本不含倍率时为 undefined。
 */
export function parseRateLabel(label: string): number | undefined {
    for (const segment of label.split(SEGMENT_SEPARATOR)) {
        const trimmed = segment.trim();
        if (trimmed === FREE_SEGMENT) return 0;
        const match = RATE_SEGMENT.exec(trimmed);
        if (match !== null) {
            const parsed = Number(match[1]);
            if (Number.isFinite(parsed) && parsed >= 0) return parsed;
        }
    }
    return undefined;
}

/** 模型的展示标签：倍率之前的那一段（`高级`、`qwen-flash`）。 */
export function parseModelLabel(name: string, fallback: string): string {
    const first = name.split(SEGMENT_SEPARATOR)[0]?.trim() ?? '';
    return first === '' ? fallback : first;
}

/**
 * 把 registry 的模型描述符转成倍率行。
 *
 * @param models 来自 `ctx.llm.listModels(provider)` 的描述符。
 * @returns 至多每模型一行、按 registry 顺序排列，每行带解析出的倍率；
 *   倍率解析不出（或缺 id）的描述符会被跳过。
 */
export function parseRateMultipliers(models: readonly LlmModelDescriptorLike[]): RateMultiplier[] {
    const seen = new Set<string>();
    const rows: RateMultiplier[] = [];
    for (const model of models) {
        if (typeof model.name !== 'string') continue;
        const fallback = typeof model.id === 'string' && model.id !== '' ? model.id : undefined;
        if (fallback === undefined) continue;
        const modelLabel = parseModelLabel(model.name, fallback);
        if (seen.has(modelLabel)) continue;
        // 名称才是权威来源；描述是第二次机会，兜住那些显示名里
        // 省略了倍率的形态。
        const rate = parseRateLabel(model.name)
            ?? (typeof model.description === 'string' ? parseRateLabel(model.description) : undefined);
        if (rate === undefined) continue;
        seen.add(modelLabel);
        rows.push({ model: modelLabel, rate });
    }
    return rows;
}

/** Host LLM 服务（若本次组合暴露了它）。 */
function llmCatalog(ctx: Context): LlmModelCatalogLike | undefined {
    try {
        const get = (ctx as unknown as { get?: (key: string, strict?: boolean) => unknown }).get;
        if (typeof get !== 'function') return undefined;
        const value = get.call(ctx, 'llm', false) as LlmModelCatalogLike | undefined;
        if (value === undefined || value === null) return undefined;
        return typeof value.listModels === 'function' ? value : undefined;
    }
    catch {
        return undefined;
    }
}

/**
 * 从 Host LLM 注册表 读取单个 QwenWork 供应商的模型倍率。
 *
 * 任何失败都降级为「没有倍率」：LLM 服务缺席、适配器无法应答
 * （例如连接器的 `shim` 未就绪、其 `resolveApiKey` 抛出错误），
 * 或注册表没有返回任何数据。额度行绝不能因为缺一个装饰性的
 * 倍率列表而失败。
 *
 * @param ctx Host 上下文。
 * @param providerId 要读取描述符的路由（`qwenwork` / `qwenwork-intl`）。
 * @returns 解析出的倍率；没有时为空数组。
 */
export async function readQwenworkRateMultipliers(
    ctx: Context,
    providerId: string,
): Promise<RateMultiplier[]> {
    const catalog = llmCatalog(ctx);
    if (catalog?.listModels === undefined) return [];
    try {
        const models = await catalog.listModels(providerId);
        if (!Array.isArray(models)) return [];
        return parseRateMultipliers(models as LlmModelDescriptorLike[]);
    }
    catch {
    // 刻意静默：行的额度才是正主，倍率只是装饰，
    // 调用方不会为缺失的列表记录错误。
        return [];
    }
}
