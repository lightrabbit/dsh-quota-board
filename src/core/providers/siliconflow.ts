/**
 * SiliconFlow 余额适配器：CN（CNY）与国际（USD）由同一工厂生成。
 *
 * @module dsh-quota-board/core/providers/siliconflow
 */

import type { QuotaAdapter } from '../../contract/index.js';
import { requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { toNum } from '../shared.js';

function createSiliconFlowAdapter(host: string, currency: string, routeIds: readonly string[], id: string): QuotaAdapter {
    return {
        apiVersion: 1,
        id,
        displayName: 'SiliconFlow',
        match: {
            routeIds,
            baseURLRules: [{ host, pathPrefix: '' }],
        },
        async read(ctx) {
            const apiKey = ctx.credential.key;
            const response = await requestJson(`https://${host}/v1/user/info`, {
                headers: { authorization: `Bearer ${apiKey}` },
                signal: ctx.signal,
            });
            if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
            const body = response.body;
            if (typeof body !== 'object' || body === null) throw new Error('无法识别的余额响应结构');
            const data = (body as Record<string, unknown>).data;
            if (typeof data !== 'object' || data === null) throw new Error('无法识别的余额响应结构');
            const total = toNum((data as Record<string, unknown>).totalBalance);
            if (total === undefined) throw new Error('无法识别的余额响应结构');
            return {
                quotas: [{
                    id: 'balance',
                    label: 'balance',
                    kind: 'pool',
                    remaining: total,
                    unit: currency,
                }],
            };
        },
    };
}

/** SiliconFlow 中国区路由（`siliconflow`, `siliconflow-cn`；CNY）。 */
export const SILICONFLOW_CN_ADAPTER = createSiliconFlowAdapter('api.siliconflow.cn', 'CNY', ['siliconflow', 'siliconflow-cn'], 'siliconflow-cn');
/** SiliconFlow 国际区路由（`siliconflow-intl`；USD）。 */
export const SILICONFLOW_INTL_ADAPTER = createSiliconFlowAdapter('api.siliconflow.com', 'USD', ['siliconflow-intl'], 'siliconflow-intl');
