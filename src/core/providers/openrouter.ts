/**
 * OpenRouter credits 余额适配器。
 *
 * @module dsh-quota-board/core/providers/openrouter
 */

import type { QuotaAdapter } from '../../contract/index.js';
import { requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { toNum } from '../shared.js';

/** 剩余额度 = `total_credits - total_usage`（两者均由供应商上报）。 */
export const OPENROUTER_ADAPTER: QuotaAdapter = {
    apiVersion: 1,
    id: 'openrouter',
    displayName: 'OpenRouter',
    match: {
        routeIds: ['openrouter'],
        baseURLRules: [{ host: 'openrouter.ai', pathPrefix: '/api' }],
    },
    async read(ctx) {
        const apiKey = ctx.credential.key;
        const response = await requestJson('https://openrouter.ai/api/v1/credits', {
            headers: { authorization: `Bearer ${apiKey}` },
            signal: ctx.signal,
        });
        if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
        const body = response.body;
        if (typeof body !== 'object' || body === null) throw new Error('无法识别的余额响应结构');
        const data = (body as Record<string, unknown>).data;
        if (typeof data !== 'object' || data === null) throw new Error('无法识别的余额响应结构');
        const credits = toNum((data as Record<string, unknown>).total_credits);
        const used = toNum((data as Record<string, unknown>).total_usage) ?? 0;
        if (credits === undefined) throw new Error('无法识别的余额响应结构');
        return {
            quotas: [{
                id: 'balance',
                label: 'balance',
                kind: 'pool',
                remaining: Math.max(0, credits - used),
                unit: 'USD',
            }],
        };
    },
};
