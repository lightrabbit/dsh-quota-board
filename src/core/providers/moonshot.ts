/**
 * Moonshot AI 余额适配器：CN（CNY）与国际（USD）由同一工厂生成。
 *
 * @module dsh-quota-board/core/providers/moonshot
 */

import type { QuotaAdapter } from '../../contract/index.js';
import { requestJson } from '../http.js';
import { providerErrorMessage } from '../redaction.js';
import { toNum } from '../shared.js';

function createMoonshotAdapter(host: string, currency: string, routeId: string, id: string): QuotaAdapter {
    return {
        apiVersion: 1,
        id,
        displayName: 'Moonshot AI',
        match: {
            routeIds: [routeId],
            baseURLRules: [{ host, pathPrefix: '' }],
        },
        async read(ctx) {
            const apiKey = ctx.credential.key;
            const response = await requestJson(`https://${host}/v1/users/me/balance`, {
                headers: { authorization: `Bearer ${apiKey}` },
                signal: ctx.signal,
            });
            if (!response.ok) throw new Error(providerErrorMessage(response.status, response.body, apiKey));
            const body = response.body;
            if (typeof body !== 'object' || body === null) throw new Error('无法识别的余额响应结构');
            const data = (body as Record<string, unknown>).data;
            if (typeof data !== 'object' || data === null) throw new Error('无法识别的余额响应结构');
            const available = toNum((data as Record<string, unknown>).available_balance);
            if (available === undefined) throw new Error('无法识别的余额响应结构');
            return {
                quotas: [{
                    id: 'balance',
                    label: 'balance',
                    kind: 'pool',
                    remaining: available,
                    unit: currency,
                }],
            };
        },
    };
}

/** Moonshot 中国区路由（`api.moonshot.cn`，CNY）。 */
export const MOONSHOT_CN_ADAPTER = createMoonshotAdapter('api.moonshot.cn', 'CNY', 'moonshotai-cn', 'moonshot-cn');
/** Moonshot 国际区路由（`api.moonshot.ai`，USD）。 */
export const MOONSHOT_INTL_ADAPTER = createMoonshotAdapter('api.moonshot.ai', 'USD', 'moonshotai', 'moonshot-intl');
