/**
 * ZenMux 按量计费 credits 余额适配器。
 *
 * @module dsh-quota-board/core/providers/zenmux
 */

import type { QuotaAdapter } from '../../contract/index.js';
import { requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { toNum } from '../shared.js';

/** ZenMux 余额适配器：`data.total_credits`（USD）。 */
export const ZENMUX_ADAPTER: QuotaAdapter = {
    apiVersion: 1,
    id: 'zenmux',
    displayName: 'ZenMux',
    match: {
        routeIds: ['zenmux'],
        baseURLRules: [{ host: 'zenmux.ai', pathPrefix: '/api' }],
    },
    async read(ctx) {
        const apiKey = ctx.credential.key;
        const response = await requestJson('https://zenmux.ai/api/v1/management/payg/balance', {
            headers: { authorization: `Bearer ${apiKey}` },
            signal: ctx.signal,
        });
        if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
        const body = response.body;
        if (typeof body !== 'object' || body === null) throw new Error('无法识别的余额响应结构');
        const data = (body as Record<string, unknown>).data;
        if (typeof data !== 'object' || data === null) throw new Error('无法识别的余额响应结构');
        const credits = toNum((data as Record<string, unknown>).total_credits);
        if (credits === undefined) throw new Error('无法识别的余额响应结构');
        return {
            quotas: [{
                id: 'balance',
                label: 'balance',
                kind: 'pool',
                remaining: credits,
                unit: 'USD',
            }],
        };
    },
};
