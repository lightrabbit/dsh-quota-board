/**
 * 实现 quota-board 供应商适配器所需的公共类型，与运行时无关。
 *
 * 本模块不包含运行时加载器或注册表实现，也不强制外部适配器使用特定 HTTP
 * 客户端或传输策略。
 *
 * @module dsh-quota-board/contract
 */

export type {
    PeriodicQuota,
    PoolQuota,
    PricingRow,
    Quota,
    QuotaBase,
    QuotaUnit,
    RateMultiplier,
} from './quota.js';

export type {
    AdapterBaseURLRule,
    AdapterCredentialPolicy,
    AdapterMatch,
    AdapterRead,
    AdapterReadContext,
    AdapterRoute,
    ProviderBadge,
    ProviderBadgeTable,
    QuotaAdapter,
    QuotaAdapterDisposer,
    QuotaAdapterRegistry,
    QuotaCredentialKind,
    ResolvedQuotaCredential,
} from './adapter.js';
