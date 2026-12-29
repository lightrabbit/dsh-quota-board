/**
 * `query_model_quota` agent 工具（docs/DESIGN.md §4）。
 *
 * 只读：它读取当前快照，并可选地触发一轮刷新。输出有大小上限且
 * 不含凭据（见 `core/format`）。
 *
 * @module dsh-quota-board/host/tool
 */

import { defineTool } from '@deepseek-ai/dsh-tools';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { buildToolValue, MAX_TOOL_PRICING, MAX_TOOL_PROVIDERS, MAX_TOOL_WINDOWS, renderToolText } from '../core/format.js';
import type { ToolValue } from '../core/format.js';
import { projectToolCardMeta } from '../core/tool-card.js';
import type { QuotaService } from './quota-service.js';

const WINDOW_SCHEMA = {
    type: 'object',
    properties: {
        id: { type: 'string', required: true },
        label: { type: 'string', required: true },
        kind: { type: 'string', required: true },
        usedPercent: { type: 'number' },
        remaining: { type: 'number' },
        limit: { type: 'number' },
        currency: { type: 'string' },
        resetAtMs: { type: 'number' },
        windowLengthMs: { type: 'number' },
        windowStartMs: { type: 'number' },
        startIsEstimate: { type: 'boolean' },
        pace: { type: 'number' },
        overPace: { type: 'boolean' },
        paceUsedPercent: { type: 'number' },
        paceRemainingPercent: { type: 'number' },
        resetInMs: { type: 'number' },
    },
    additionalProperties: false,
} as const;

const PROVIDER_SCHEMA = {
    type: 'object',
    properties: {
        providerId: { type: 'string', required: true },
        displayName: { type: 'string', required: true },
        status: { type: 'string', required: true },
        credentialKind: { type: 'string' },
        planName: { type: 'string' },
        error: { type: 'string' },
        warnings: { type: 'array', items: { type: 'string' } },
        badges: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    id: { type: 'string', required: true },
                    text: { type: 'string', required: true },
                    tooltip: { type: 'string' },
                    table: {
                        type: 'object',
                        properties: {
                            caption: { type: 'string' },
                            columns: { type: 'array', required: true, items: { type: 'string' } },
                            rows: { type: 'array', required: true, items: { type: 'array', items: { type: 'string' } } },
                        },
                        additionalProperties: false,
                    },
                },
                additionalProperties: false,
            },
        },
        windows: { type: 'array', required: true, items: WINDOW_SCHEMA },
        windowsTruncated: {
            type: 'object',
            properties: {
                shown: { type: 'number', required: true },
                total: { type: 'number', required: true },
            },
            additionalProperties: false,
        },
        pricing: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    model: { type: 'string', required: true },
                    inputPer1M: { type: 'number', required: true },
                    outputPer1M: { type: 'number', required: true },
                    cacheReadPer1M: { type: 'number' },
                    unit: { type: 'string', required: true },
                    source: { type: 'string' },
                },
                additionalProperties: false,
            },
        },
        pricingTruncated: {
            type: 'object',
            properties: {
                shown: { type: 'number', required: true },
                total: { type: 'number', required: true },
            },
            additionalProperties: false,
        },
        rateMultipliers: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    model: { type: 'string', required: true },
                    rate: { type: 'number', required: true },
                },
                additionalProperties: false,
            },
        },
    },
    additionalProperties: false,
} as const;

/**
 * 构建绑定到一个额度服务实例的工具定义。
 *
 * @param service 运行中的宿主服务。
 */
export function buildQuotaTool(service: QuotaService): ToolDefinition {
    return defineTool({
        name: 'query_model_quota',
        description: '查询已配置模型供应商的当前额度与余额（已用百分比、重置时间、配速线、剩余配速预算、重置倒计时、模型价格）。只读。'
            + '渐进式披露（类似 list_subagent_models）：全部省略参数时返回所有有读数供应商的概览（无凭据或无额度接口的供应商省略并在备注中说明数量）；'
            + '传 provider 只返回该供应商一行（无论是否已配置）；加 include_pricing:true 展开模型价格与倍率；'
            + 'provider 与 include_pricing:true 同传可查看该供应商的完整价格表。include_unconfigured:true 额外列出占位行。'
            + `输出有界：最多 ${String(MAX_TOOL_PROVIDERS)} 个供应商、每个最多 ${String(MAX_TOOL_WINDOWS)} 个窗口和 `
            + `${String(MAX_TOOL_PRICING)} 行价格，截断时会显式注明。`,
        parameters: {
            provider: {
                type: 'string',
                description: '可选的供应商 id 或显示名（如「kimi-coding」「openai-codex」「qwenwork」）。省略时查询全部供应商。',
            },
            refresh: {
                type: 'boolean',
                description: '是否先触发一轮实时探测再回答。默认 false 只读取当前快照。',
            },
            include_unconfigured: {
                type: 'boolean',
                description: '是否列出无凭据或无额度接口的占位行。默认 false 隐藏这些行并在备注中说明隐藏数量。当显式指定 provider 时忽略此项：被点名的供应商始终返回。',
            },
            include_pricing: {
                type: 'boolean',
                description: '是否展开模型价格（每百万 token 单价）与计费倍率。默认 false 省略并在备注中提示有价格数据。与 provider 同传时该供应商价格行数上限提高到 40 行（截断会注明）；未指定 provider 时每个供应商最多 20 行。',
            },
        },
        output: {
            schema: {
                type: 'object',
                properties: {
                    generatedAtMs: { type: 'number', required: true },
                    totalProviders: { type: 'number', required: true },
                    providers: { type: 'array', required: true, items: PROVIDER_SCHEMA },
                    providersTruncated: {
                        type: 'object',
                        properties: {
                            shown: { type: 'number', required: true },
                            total: { type: 'number', required: true },
                        },
                        additionalProperties: false,
                    },
                    notes: { type: 'array', required: true, items: { type: 'string' } },
                    requestedProvider: { type: 'string' },
                    hiddenProviders: { type: 'number' },
                    pricingOmitted: { type: 'boolean' },
                },
                additionalProperties: false,
            },
            // 声明的 JSON schema 把 `status`/`kind` 加宽为 `string`；实际取值由
            // `buildToolValue` 产出，精确契约由它掌握。
            render: (_args, value) => [{ type: 'text', text: renderToolText(value as unknown as ToolValue) }],
            // Web 工具卡的结构化视图；模型文本仍由上面的 render 单独决定。
            // 投影永不返回 undefined：超限/形状异常时返回 `{ v, omitted: true }`
            // 让客户端回退原始文本（宿主管线会拒绝 undefined 的 JSON 快照）。
            presentationMeta: (_args, value) => projectToolCardMeta(value as unknown as ToolValue),
        },
        async execute(args) {
            let snapshot = service.overview();
            if (args.refresh === true || snapshot.providers.length === 0) {
                snapshot = await service.refresh(args.refresh === true);
            }
            return buildToolValue(snapshot, {
                ...(args.provider !== undefined ? { provider: args.provider } : {}),
                ...(args.include_unconfigured === true ? { includeUnconfigured: true } : {}),
                ...(args.include_pricing === true ? { includePricing: true } : {}),
                nowMs: Date.now(),
            });
        },
    });
}
