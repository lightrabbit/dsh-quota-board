/**
 * 编译期契约检查（`npm run check`）：包根重导出 `src/contract` 的公开类型，
 * 并验证使用新 `QuotaAdapter.read(ctx)` 协议的最小适配器可类型检查。
 */
import type {
    AdapterRead,
    AdapterReadContext,
    PeriodicQuota,
    PoolQuota,
    ProviderBadge,
    ProviderBadgeTable,
    ProviderQuota,
    Quota,
    QuotaAdapter,
    QuotaAdapterRegistry,
    QuotaWindow,
    RateQuotaWindow,
    BalanceQuotaWindow,
} from '../../src/index.js';
import type {
    ProviderBadge as SubpathProviderBadge,
    ProviderBadgeTable as SubpathProviderBadgeTable,
    QuotaAdapter as SubpathQuotaAdapter,
    QuotaAdapterRegistry as SubpathRegistry,
} from 'dsh-quota-board/contract';

const periodic: PeriodicQuota = {
    id: '5h',
    label: '5h',
    kind: 'periodic',
    used: 5,
    limit: 50,
    periodMs: 5 * 3_600_000,
    resetAtMs: 1_900_000_000_000,
};
const pool: PoolQuota = { id: 'balance', label: 'balance', kind: 'pool', remaining: 3, unit: 'USD' };
const badgeTable: ProviderBadgeTable = {
    caption: '官方价格（CNY / 每百万 token）',
    columns: ['模型', '峰'],
    rows: [['Flash', '2']],
};
const badge: ProviderBadge = { id: 'peak-valley', text: '峰', tooltip: '官方窗口 14:00–18:00', table: badgeTable };
const quotas: Quota[] = [periodic, pool];

const adapter: QuotaAdapter = {
    apiVersion: 1,
    id: 'example',
    displayName: 'Example',
    match: {
        routeIds: ['example'],
        baseURLRules: [{ host: 'api.example.test', pathPrefix: '' }],
    },
    rowGroup: 'example-shared-account',
    credential: { envFallback: ['EXAMPLE_API_KEY'], allowOAuth: false },
    async read(ctx: AdapterReadContext): Promise<AdapterRead> {
        ctx.signal.throwIfAborted();
        void ctx.route.id;
        void ctx.credential.key;
        return { quotas, badges: [badge] };
    },
};

const registry: QuotaAdapterRegistry = {
    register(_adapter: QuotaAdapter) {
        return () => undefined;
    },
};
// 覆盖内置适配器不新增字段：复用同一 `register` 签名，保持内置 `id` 与 `match` 只换 `read` 即可。
const overrideBuiltinAdapter: QuotaAdapter = {
    ...adapter,
    id: 'example-builtin',
    match: { routeIds: ['example-builtin'] },
    async read(ctx: AdapterReadContext): Promise<AdapterRead> {
        ctx.signal.throwIfAborted();
        return { quotas: [pool] };
    },
};
registry.register(overrideBuiltinAdapter);

const subpathAdapter: SubpathQuotaAdapter = adapter;
const subpathRegistry: SubpathRegistry = registry;
const subpathBadge: SubpathProviderBadge = badge;
const subpathBadgeTable: SubpathProviderBadgeTable = badgeTable;

const rate: RateQuotaWindow = { id: '5h', label: '5h', kind: 'rate', usedPercent: 10, used: 5, limit: 50 };
const balance: BalanceQuotaWindow = { id: 'balance', label: 'balance', kind: 'balance', remaining: 3, currency: 'USD' };
const windows: QuotaWindow[] = [rate, balance];
const row: ProviderQuota = { providerId: 'example', displayName: 'Example', status: 'ok', windows, badges: [badge], fetchedAtMs: 0 };

void adapter;
void registry;
void row;
void subpathAdapter;
void subpathRegistry;
void subpathBadge;
void subpathBadgeTable;
