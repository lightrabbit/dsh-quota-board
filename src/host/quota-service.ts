/**
 * 宿主额度服务：枚举已配置的 LLM 路由，交给可注册的 `QuotaAdapter`
 * 读取额度，持久化快照并按固定 `pollIntervalSec` 兜底轮询；同时支持按路由
 * 定向刷新单行与模型活动驱动的按组节流/防抖刷新。
 *
 * 设计规则：
 * - 适配器只实现统一的 `read(ctx)`；宿主负责路由匹配、凭据解析、调度、取消、
 *   白名单投影/脱敏、持久化与展示；
 * - 没有适配器的路由只生成 `no-api` 占位行，不伪造数字；
 * - 无凭据的结构性路由清空旧数字（`no-credential`）；普通失败保留旧数字与
 *   原始 `fetchedAtMs`（stale）；
 * - 连接器型内置适配器（QwenWork / Codex）自行持有认证；`CREDENTIALS_MISSING`
 *   映射为 `no-credential`；
 * - 声明公共 `rowGroup` 的多路由适配器由宿主按 `adapter.match.routeIds` 顺序
 *   稳定分组：一次 `read(ctx)`、一行输出；行 id/读取路由取该顺序的第一条，
 *   旧行查找按组内路由 id 与通用合并显示名前缀完成，无任何内置供应商特例。
 *
 * @module dsh-quota-board/host/quota-service
 */

import type { Context } from '@deepseek-ai/cordis';
import type {
    AdapterRead,
    AdapterReadContext,
    QuotaAdapter,
    ResolvedQuotaCredential,
} from '../contract/index.js';
import {
    FORCED_READ,
    isConnectorAdapter,
    isCredentialMissingFailure,
} from '../core/adapter-internals.js';
import { QuotaAdapterTable } from '../core/adapter-registry.js';
import type { QuotaAdapterChange } from '../core/adapter-registry.js';
import {
    ActivityThrottle,
    DEFAULT_ACTIVITY_DEBOUNCE_MS,
    DEFAULT_ACTIVITY_THROTTLE_MS,
} from '../core/activity-refresh.js';
import { foldAliasRoutes } from '../core/fold.js';
import type { AdapterFamilyResolver } from '../core/fold.js';
import { withBuiltinRuntime } from '../core/http.js';
import { projectAdapterRead } from '../core/projection.js';
import { redactError } from '../core/redaction.js';
import { DEFAULT_POLL_INTERVAL_SEC, pollIntervalDelayMs } from '../core/throttle.js';
import { clampText, emptySnapshot, FIELD_LIMITS } from '../core/types.js';
import type { ProviderQuota, QuotaSnapshot } from '../core/types.js';
import { createBuiltInAdapters } from './builtin-adapters.js';
import { resolveProviderCredential } from './credentials.js';
import type { ResolvedCredential } from './credentials.js';
import { dshHome } from './dsh-home.js';
import { deepseekBaseUrl, piAiProfileFromSection, readNamespace } from './namespace.js';
import type { QwenworkSeam } from './qwenwork-seam.js';
import { SnapshotStore } from './snapshot-store.js';

export { DEFAULT_POLL_INTERVAL_SEC };
/** 插件启动后首次探测前的延迟。 */
export const FIRST_POLL_DELAY_MS = 2_000;
/** 一次性开机凭据补偿时间：凭据本地存储晚于首轮 2s 探测加载完时，有 no-credential 行才补一轮，避免被固定轮询间隔拉长。 */
export const BOOT_CREDENTIALS_RETRY_MS = 15_000;
/** 单次 `adapter.read(ctx)` 调用的默认总体看门狗（毫秒）。 */
export const DEFAULT_ADAPTER_TIMEOUT_MS = 45_000;
/** 插件快速连续启停时合并为一次读取的短延迟。 */
export const REGISTRY_REFRESH_DELAY_MS = 25;
/** 路由行组索引内存缓存的最短寿命（用单调时钟衡量，不受注入的假时钟影响）。 */
export const ROUTE_INDEX_TTL_MS = 5_000;

/** Provider id → QwenWork site id（保持旧导出口径）。 */
export { QWENWORK_SITES } from '../core/providers/qwenwork.js';
/** Codex 供应商路由 id。 */
export const CODEX_ROUTE_ID = 'openai-codex';

/** 一条枚举出的供应商路由。 */
export interface ProviderRoute {
    id: string;
    displayName: string;
    live: boolean;
    /** 已配置的 baseURL（若已知）：折叠与匹配需要用到。 */
    baseURL?: string;
}

/**
 * 按适配器声明的 `match.routeIds` 顺序排列一个行合并组的路由；未在
 * `routeIds` 中声明但通过 baseURL 规则匹配到的路由排在其后并按 id 排序。
 */
export function orderedRowGroupRoutes(
    adapter: QuotaAdapter,
    routes: readonly ProviderRoute[],
): ProviderRoute[] {
    const byId = new Map(routes.map(route => [route.id, route]));
    const ordered: ProviderRoute[] = [];
    for (const routeId of adapter.match.routeIds) {
        const route = byId.get(routeId);
        if (route !== undefined) {
            ordered.push(route);
            byId.delete(routeId);
        }
    }
    ordered.push(...[...byId.values()].sort((left, right) => (
        left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    )));
    return ordered;
}

/** 行合并组的稳定 providerId：按适配器顺序的第一条路由 id。 */
export function rowGroupRowId(
    adapter: QuotaAdapter,
    orderedRoutes: readonly ProviderRoute[],
): string {
    return orderedRoutes[0]?.id ?? clampText(adapter.id, FIELD_LIMITS.providerId);
}

/** 行合并组的显示名：单路由沿用路由名；多路由为 `displayName (id / id)`。 */
export function rowGroupDisplayName(
    adapter: QuotaAdapter,
    orderedRoutes: readonly ProviderRoute[],
): string {
    if (orderedRoutes.length === 1) {
        const only = orderedRoutes[0];
        if (only !== undefined && typeof only.displayName === 'string' && only.displayName !== '') {
            return clampText(only.displayName, FIELD_LIMITS.displayName);
        }
        return clampText(adapter.displayName, FIELD_LIMITS.displayName);
    }
    const ids = orderedRoutes.map(route => route.id).join(' / ');
    return clampText(`${adapter.displayName} (${ids})`, FIELD_LIMITS.displayName);
}

/** 可注入的衔接点，让测试永不触碰活跃 Host。 */
export interface QuotaServiceOptions {
    pollIntervalSec?: number | (() => number);
    snapshotDir?: string;
    /** 内置适配器 HTTP 测试替身（仅当前轮询内生效，不进入公开契约）。 */
    fetchImpl?: typeof fetch;
    now?: () => number;
    probeTimeoutMs?: number;
    /** 单次 `adapter.read` 的总体看门狗（测试可注入较短值）。 */
    adapterTimeoutMs?: number;
    /** 注册表变化后的合并刷新延迟（测试可缩短）。 */
    registryRefreshDelayMs?: number;
    /** 模型活动驱动的单组刷新开关（默认 true，且受 `pause()`/`dispose()` 约束）。 */
    activityEnabled?: () => boolean;
    /** 模型活动节流间隔（ms），默认 60_000。 */
    activityThrottleMs?: () => number;
    /** 模型活动防抖静默时长（ms），默认 60_000。 */
    activityDebounceMs?: () => number;
    qwenworkSeamPath?: string;
    qwenworkSeam?: QwenworkSeam;
    manual?: boolean;
}

interface LlmRuntimeLike {
    listProviders(): Array<{ id: string; name: string }>;
    listConfigurableProviders(): Array<{ provider: string; displayName: string }>;
}

interface AdapterRegistryView extends AdapterFamilyResolver {
    resolveAdapter(routeId: string, baseURL?: string): QuotaAdapter | undefined;
    isFamilyOnlyRoute(routeId: string): boolean;
    subscribe?(listener: (change: QuotaAdapterChange) => void): () => void;
}

function isRegistryView(value: unknown): value is AdapterRegistryView {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Partial<AdapterRegistryView>;
    return typeof candidate.resolveAdapter === 'function'
        && typeof candidate.familyForRoute === 'function'
        && typeof candidate.isFamilyOnlyRoute === 'function';
}

function llmRuntime(ctx: Context): LlmRuntimeLike | undefined {
    try {
        const get = (ctx as unknown as { get?: (key: string, strict?: boolean) => unknown }).get;
        if (typeof get !== 'function') return undefined;
        const value = get.call(ctx, 'llm', false) as Partial<LlmRuntimeLike> | undefined;
        if (value === undefined || value === null) return undefined;
        if (typeof value.listProviders !== 'function') return undefined;
        return value as LlmRuntimeLike;
    }
    catch {
        return undefined;
    }
}

function registryFromContext(ctx: Context): AdapterRegistryView | undefined {
    try {
        const get = (ctx as unknown as { get?: (key: string, strict?: boolean) => unknown }).get;
        if (typeof get === 'function') {
            const candidate = get.call(ctx, 'quotaAdapters', false);
            if (isRegistryView(candidate)) return candidate;
        }
    }
    catch {
    // 缺少注入时回退到内置表。
    }
    try {
        const candidate = (ctx as unknown as { quotaAdapters?: unknown }).quotaAdapters;
        if (isRegistryView(candidate)) return candidate;
    }
    catch {
    // Cordis 未注入的直接属性访问可能抛错；忽略。
    }
    return undefined;
}

/**
 * 保留失败探测的旧数字与原始抓取时间。
 *
 * 旧 `windows`、`pricing`、`rateMultipliers`、`badges`、`warnings` 与
 * `fetchedAtMs` 一起保留；否则时间戳会假装刚刷新过。
 */
export function withStaleNumbers(row: ProviderQuota, previous: ProviderQuota | undefined): ProviderQuota {
    if (previous === undefined || previous.windows.length === 0) return row;
    return {
        ...row,
        windows: previous.windows,
        ...(previous.pricing !== undefined ? { pricing: previous.pricing } : {}),
        ...(previous.rateMultipliers !== undefined ? { rateMultipliers: previous.rateMultipliers } : {}),
        ...(previous.badges !== undefined ? { badges: previous.badges } : {}),
        ...(previous.warnings !== undefined ? { warnings: previous.warnings } : {}),
        ...(previous.planName !== undefined && row.planName === undefined ? { planName: previous.planName } : {}),
        fetchedAtMs: previous.fetchedAtMs,
    };
}

interface RouteGroup {
    readonly adapter: QuotaAdapter | undefined;
    readonly routes: readonly ProviderRoute[];
    readonly rowGroup?: string;
}

/** 预计算的路由 id → 行组 key、行组 key → 行组的索引，避免钩子热路径每次全量扫描路由。 */
interface RouteIndex {
    readonly builtAt: number;
    readonly epoch: number;
    readonly byRowKey: Map<string, RouteGroup>;
    readonly rowKeyByRouteId: Map<string, string>;
}

/** 快照行的内部归属，不进入公共 wire，也不按显示名猜供应商。 */
interface ProviderRowOwner {
    readonly adapterId?: string;
    readonly routeIds: readonly string[];
    readonly rowGroup?: string;
}

interface BuiltProviders {
    readonly providers: ProviderQuota[];
    readonly owners: Map<string, ProviderRowOwner>;
}

export class QuotaService {
    private readonly ctx: Context;
    private readonly options: QuotaServiceOptions;
    private readonly store: SnapshotStore;
    private readonly now: () => number;

    private snapshot: QuotaSnapshot;
    private revisionValue = 0;
    private readonly revisionListeners = new Set<() => void>();
    private hydration: Promise<void> | undefined;
    private hydrationRemovals: QuotaAdapterChange[] | undefined;
    private timer: NodeJS.Timeout | undefined;
    private bootRetryTimer: NodeJS.Timeout | undefined;
    private inFlight: Promise<QuotaSnapshot> | undefined;
    private nextAllowedAtMs = 0;
    private disposed = false;
    private paused = false;
    private readonly activityThrottle: ActivityThrottle;
    private readonly targetedInFlight = new Map<string, {
        read: Promise<ProviderQuota | undefined>;
        persisted: Promise<void>;
    }>();

    private readonly targetedAborts = new Set<AbortController>();
    private fallbackRegistry: QuotaAdapterTable | undefined;
    private fallbackDispose: (() => Promise<void>) | undefined;
    private cycleAbort: AbortController | undefined;
    private registryUnsubscribe: (() => void) | undefined;
    private registryRefreshTimer: NodeJS.Timeout | undefined;
    private registryRefreshRequested = false;
    private registryRefreshRunning = false;
    private registryEpoch = 0;
    private routeIndexCache: RouteIndex | undefined;
    private readonly routeIndexUnsubscribers: Array<() => void> = [];
    private rowOwners = new Map<string, ProviderRowOwner>();
    private persistQueue: Promise<void> = Promise.resolve();

    constructor(ctx: Context, options: QuotaServiceOptions = {}) {
        this.ctx = ctx;
        this.options = options;
        this.now = options.now ?? Date.now;
        this.store = new SnapshotStore(options.snapshotDir ?? `${dshHome()}/dsh-quota-board`);
        this.snapshot = emptySnapshot(this.now());
        // 根入口先注册内置适配器，再创建 QuotaService；从这里开始订阅可避免
        // 初始十几个内置适配器各触发一次刷新。晚注册/注销仍立即进入本回调。
        const registry = registryFromContext(ctx);
        if (registry?.subscribe !== undefined) {
            this.registryUnsubscribe = registry.subscribe(change => this.onRegistryChange(change));
        }
        this.activityThrottle = new ActivityThrottle({
            now: this.now,
            throttleMs: () => options.activityThrottleMs?.() ?? DEFAULT_ACTIVITY_THROTTLE_MS,
            debounceMs: () => options.activityDebounceMs?.() ?? DEFAULT_ACTIVITY_DEBOUNCE_MS,
            enabled: () => !this.disposed && !this.paused && (options.activityEnabled?.() ?? true),
            resolveKey: routeId => this.resolveActivityKey(routeId),
            // 活动节流只等「网络探测 + 内存提交」（run.read），不等本地磁盘 fsync；
            // 落盘仍由 persistQueue 串行完成，不会丢顺序。
            run: (rowKey, signal) => this.startGroupRefresh(rowKey, signal)?.read,
        });
        // LLM 拓扑或 volatile 配置变化时立即失效路由索引（此外仍有 5s TTL 与 registryEpoch 双兜底）。
        const subscribeInvalidation = (event: string): void => {
            try {
                const on = this.ctx.on.bind(this.ctx) as unknown as (name: string, fn: () => void) => (() => void) | undefined;
                const disposeListener = on(event, () => { this.routeIndexCache = undefined; });
                if (typeof disposeListener === 'function') this.routeIndexUnsubscribers.push(disposeListener);
            }
            catch {
                // 宿主不支持该事件时退化为 TTL 自然过期。
            }
        };
        subscribeInvalidation('llm/adapters-updated');
    }

    private pollIntervalSec(): number {
        const configured = this.options.pollIntervalSec;
        if (typeof configured === 'function') {
            const value = configured();
            return Number.isFinite(value) ? value : DEFAULT_POLL_INTERVAL_SEC;
        }
        return configured ?? DEFAULT_POLL_INTERVAL_SEC;
    }

    overview(): QuotaSnapshot {
        return this.snapshot;
    }

    /** 当前快照的进程内单调版本；仅进入 ETag，不改变 wire v1 的 body。 */
    get revision(): number {
        return this.revisionValue;
    }

    /** 提交内存快照并唤醒条件长轮询。 */
    private commitSnapshot(snapshot: QuotaSnapshot): void {
        this.snapshot = snapshot;
        this.revisionValue += 1;
        for (const listener of [...this.revisionListeners]) listener();
    }

    /**
   * 等待 revision 变化；超时、请求 abort 或服务 dispose 都返回 false。
   * 不在等待期间排队历史快照，调用方醒来后总是读取当前版本。
   */
    waitForChange(revision: number, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
        if (revision !== this.revisionValue) return Promise.resolve(true);
        if (this.disposed || signal?.aborted === true) return Promise.resolve(false);
        return new Promise((resolve) => {
            let settled = false;
            const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
            timer.unref?.();
            const finish = (changed: boolean): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                this.revisionListeners.delete(listener);
                signal?.removeEventListener('abort', onAbort);
                resolve(changed);
            };
            const listener = (): void => finish(!this.disposed && revision !== this.revisionValue);
            const onAbort = (): void => finish(false);
            this.revisionListeners.add(listener);
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }

    get snapshotPath(): string {
        return this.store.path;
    }

    async start(): Promise<void> {
        if (this.disposed) return;
        await this.hydrate();
        if (this.disposed || this.options.manual === true) return;
        this.schedule(FIRST_POLL_DELAY_MS);
        // 首轮 2s 可能早于 credentials 本地凭据存储加载完；若因此留下 no-credential 行，15s 后只补查一次，
        // 避免在固定 300s 轮询下把启动瞬态挂到最长 5 分钟。pause/dispose 会清理此定时器。
        this.bootRetryTimer = setTimeout(() => {
            this.bootRetryTimer = undefined;
            void (async () => {
                if (this.disposed || this.paused) return;
                if (!this.snapshot.providers.some(row => row.status === 'no-credential')) return;
                // 若首轮仍在落盘收尾则先等它退出 inFlight，再重新判断并发起全新一轮读取，
                // 避免 refresh 拼进用旧凭据探测的在途轮次。
                if (this.inFlight !== undefined) await this.inFlight.catch(() => undefined);
                if (this.disposed || this.paused) return;
                if (!this.snapshot.providers.some(row => row.status === 'no-credential')) return;
                await this.refresh(true).catch(() => undefined);
            })();
        }, BOOT_CREDENTIALS_RETRY_MS);
        this.bootRetryTimer.unref?.();
    }

    private hydrate(): Promise<void> {
        if (this.hydration === undefined) {
            const removals: QuotaAdapterChange[] = [];
            this.hydrationRemovals = removals;
            this.hydration = (async () => {
                const loaded = await this.store.load();
                if (loaded !== undefined && !this.disposed) {
                    this.commitSnapshot(loaded);
                    // 注册只是新增数据源，不应丢弃持久化的其他供应商；水合期间的
                    // 注销则按同一行归属规则逐项重放，避免旧行复活。
                    for (const change of removals) this.removeAdapterRows(change);
                }
            })().finally(() => {
                if (this.hydrationRemovals === removals) this.hydrationRemovals = undefined;
            });
        }
        return this.hydration;
    }

    dispose(): void {
        this.disposed = true;
        this.registryEpoch += 1;
        this.routeIndexCache = undefined;
        for (const unsubscribe of this.routeIndexUnsubscribers.splice(0)) {
            try { unsubscribe(); }
            catch { /* 忽略注销异常 */ }
        }
        this.activityThrottle.dispose();
        this.abortTargeted();
        for (const listener of [...this.revisionListeners]) listener();
        this.registryUnsubscribe?.();
        this.registryUnsubscribe = undefined;
        const cycle = this.cycleAbort;
        this.cycleAbort = undefined;
        cycle?.abort();
        const dispose = this.fallbackDispose;
        this.fallbackDispose = undefined;
        if (dispose !== undefined) void Promise.resolve(dispose()).catch(() => undefined);
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        if (this.bootRetryTimer !== undefined) {
            clearTimeout(this.bootRetryTimer);
            this.bootRetryTimer = undefined;
        }
        if (this.registryRefreshTimer !== undefined) {
            clearTimeout(this.registryRefreshTimer);
            this.registryRefreshTimer = undefined;
        }
    }

    pause(): void {
        const cycle = this.cycleAbort;
        this.cycleAbort = undefined;
        cycle?.abort();
        this.activityThrottle.cancel();
        this.abortTargeted();
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        if (this.bootRetryTimer !== undefined) {
            clearTimeout(this.bootRetryTimer);
            this.bootRetryTimer = undefined;
        }
        if (this.registryRefreshTimer !== undefined) {
            clearTimeout(this.registryRefreshTimer);
            this.registryRefreshTimer = undefined;
        }
        this.paused = true;
    }

    /** 只关闭模型活动驱动的刷新（不影响后台 300s 兜底轮询与手动刷新）。 */
    pauseActivity(): void {
        this.activityThrottle.cancel();
    }

    /** 配置热更新 / LLM 拓扑变化时使路由行组索引缓存失效（由入口已有的 volatile-update 订阅调用）。 */
    invalidateRouteIndex(): void {
        this.routeIndexCache = undefined;
    }

    private abortTargeted(): void {
        for (const controller of [...this.targetedAborts]) {
            controller.abort(new Error('定向额度刷新已取消'));
        }
        this.targetedAborts.clear();
    }

    /** 钩子入口：模型活动发生时按路由 id 投递一次节流/防抖信号（非阻塞）。 */
    pokeActivity(routeId: string): void {
        this.activityThrottle.poke(routeId);
    }

    resume(): void {
        if (this.disposed || !this.paused) return;
        this.paused = false;
        this.registryRefreshRequested = false;
        void this.refresh(true).catch(() => undefined);
    }

    get isPaused(): boolean {
        return this.paused;
    }

    async refresh(force = false): Promise<QuotaSnapshot> {
        await this.hydrate();
        if (this.inFlight !== undefined) return this.inFlight;
        if (!force && this.now() < this.nextAllowedAtMs) return this.snapshot;
        const cycle = this.poll(force);
        this.inFlight = cycle;
        try {
            return await cycle;
        }
        finally {
            this.inFlight = undefined;
        }
    }

    private schedule(delayMs: number): void {
        if (this.disposed || this.paused || this.options.manual === true) return;
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.refresh(true).catch(() => undefined);
        }, Math.max(1_000, delayMs));
        this.timer.unref?.();
    }

    private registryRefreshDelayMs(): number {
        const configured = this.options.registryRefreshDelayMs;
        return typeof configured === 'number' && Number.isFinite(configured) && configured >= 0
            ? configured
            : REGISTRY_REFRESH_DELAY_MS;
    }

    /** 注册表变更后取消旧周期，并把短窗口内的多次变化合并为一个新周期。 */
    private onRegistryChange(change: QuotaAdapterChange): void {
        if (this.disposed) return;
        this.registryEpoch += 1;
        const cycle = this.cycleAbort;
        this.cycleAbort = undefined;
        cycle?.abort();
        if (change.type === 'unregister') {
            this.hydrationRemovals?.push(change);
            this.removeAdapterRows(change);
        }
        this.activityThrottle.cancel();
        this.abortTargeted();
        this.registryRefreshRequested = true;
        this.scheduleRegistryRefresh();
    }

    /** 注销只删除有明确归属的行；显示名永远不是归属判据。 */
    private removeAdapterRows(change: QuotaAdapterChange): void {
        const routeIds = new Set(change.routeIds);
        const removed = new Set<string>();
        const providers = this.snapshot.providers.filter((row) => {
            const owner = this.rowOwners.get(row.providerId);
            const owned = owner?.adapterId !== undefined
                ? owner.adapterId === change.adapterId
                : owner !== undefined
                    ? owner.routeIds.some(routeId => routeIds.has(routeId))
                    : routeIds.has(row.providerId);
            if (owned) removed.add(row.providerId);
            return !owned;
        });
        if (removed.size === 0) return;
        for (const providerId of removed) this.rowOwners.delete(providerId);
        this.commitSnapshot({
            version: 1,
            generatedAtMs: this.now(),
            providers,
        });
        void this.persist(this.snapshot).catch(() => undefined);
    }

    private scheduleRegistryRefresh(): void {
        if (this.disposed || this.paused || this.options.manual === true
            || this.registryRefreshRunning || this.registryRefreshTimer !== undefined) return;
        this.registryRefreshTimer = setTimeout(() => {
            this.registryRefreshTimer = undefined;
            void this.drainRegistryRefresh();
        }, this.registryRefreshDelayMs());
        this.registryRefreshTimer.unref?.();
    }

    /** 等待被取消的旧周期退出；变化若发生在读取中途，只再补一个周期。 */
    private async drainRegistryRefresh(): Promise<void> {
        if (this.registryRefreshRunning) return;
        this.registryRefreshRunning = true;
        try {
            while (!this.disposed && !this.paused) {
                const active = this.inFlight;
                if (active !== undefined) {
                    await active.catch(() => undefined);
                    continue;
                }
                if (!this.registryRefreshRequested) break;
                this.registryRefreshRequested = false;
                await this.refresh(true).catch(() => undefined);
            }
        }
        finally {
            this.registryRefreshRunning = false;
            if (this.registryRefreshRequested) this.scheduleRegistryRefresh();
        }
    }

    /** 所有写入按调用顺序落盘，旧写入不能晚于注销结果完成。 */
    private persist(snapshot: QuotaSnapshot): Promise<void> {
        const write = this.persistQueue.then(() => this.store.save(snapshot));
        this.persistQueue = write.catch(() => undefined);
        return write;
    }

    private async poll(force: boolean): Promise<QuotaSnapshot> {
        if (this.disposed) return this.snapshot;
        const epoch = this.registryEpoch;
        const controller = new AbortController();
        this.cycleAbort = controller;
        let built: BuiltProviders;
        try {
            built = await this.buildProviderRows({ force, signal: controller.signal });
        }
        finally {
            if (this.cycleAbort === controller) this.cycleAbort = undefined;
        }
        if (this.disposed || controller.signal.aborted || epoch !== this.registryEpoch) return this.snapshot;
        const { providers } = built;
        this.rowOwners = built.owners;
        const delayMs = pollIntervalDelayMs(this.pollIntervalSec());
        const snapshot: QuotaSnapshot = {
            version: 1,
            generatedAtMs: this.now(),
            providers,
        };
        this.commitSnapshot(snapshot);
        this.nextAllowedAtMs = this.now() + delayMs;
        try {
            await this.persist(snapshot);
        }
        catch {
            // 持久化失败保留内存真相，下一轮重试。
        }
        if (this.disposed || controller.signal.aborted || epoch !== this.registryEpoch) return this.snapshot;
        this.schedule(delayMs);
        return this.snapshot;
    }

    /** 获取当前 Cordis `quotaAdapters` 服务；缺席时回退到内置表（兼容独立使用/测试）。 */
    private adapterRegistry(): AdapterRegistryView {
        const service = registryFromContext(this.ctx);
        if (service !== undefined) return service;
        if (this.fallbackRegistry === undefined) {
            const builtins = createBuiltInAdapters(this.ctx, {
                ...(this.options.qwenworkSeam !== undefined ? { qwenworkSeam: this.options.qwenworkSeam } : {}),
                ...(this.options.qwenworkSeamPath !== undefined ? { qwenworkSeamPath: this.options.qwenworkSeamPath } : {}),
            });
            const table = new QuotaAdapterTable();
            for (const adapter of builtins.adapters) table.registerBuiltin(adapter);
            this.fallbackRegistry = table;
            this.fallbackDispose = builtins.dispose;
        }
        return this.fallbackRegistry;
    }

    /**
   * 枚举并探测所有已配置的路由。
   */
    async buildProviders(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<ProviderQuota[]> {
        return (await this.buildProviderRows(options)).providers;
    }

    /** 按注册表与当前 LLM 路由枚举出所有行组（rowGroup 合并逻辑唯一入口）。 */
    private collectRouteGroups(registry: AdapterRegistryView = this.adapterRegistry()): RouteGroup[] {
        const routes = this.listProviderRoutes(registry);
        const groups: RouteGroup[] = [];
        const grouped = new Map<string, { adapter: QuotaAdapter; routes: ProviderRoute[] }>();
        for (const route of routes) {
            if (registry.isFamilyOnlyRoute(route.id)) continue;
            const adapter = registry.resolveAdapter(route.id, route.baseURL);
            const rowGroup = adapter?.rowGroup;
            if (adapter !== undefined && rowGroup !== undefined) {
                const existing = grouped.get(rowGroup);
                if (existing !== undefined) {
                    existing.routes.push(route);
                }
                else {
                    const entry = { adapter, routes: [route] };
                    grouped.set(rowGroup, entry);
                    groups.push({ adapter, routes: entry.routes, rowGroup });
                }
            }
            else {
                groups.push({ adapter, routes: [route] });
            }
        }
        return groups;
    }

    /** 行组在快照中的稳定行 id（也是节流调度的 key）。 */
    private canonicalRowKey(group: RouteGroup): string {
        const orderedRoutes = this.orderedGroupRoutes(group);
        return group.adapter !== undefined
            ? rowGroupRowId(group.adapter, orderedRoutes)
            : (orderedRoutes[0]?.id ?? group.routes[0]?.id ?? '');
    }

    private canonicalRowOwner(group: RouteGroup): ProviderRowOwner {
        const orderedRoutes = this.orderedGroupRoutes(group);
        return {
            ...(group.adapter !== undefined ? { adapterId: group.adapter.id } : {}),
            routeIds: orderedRoutes.map(route => route.id),
            ...(group.rowGroup !== undefined ? { rowGroup: group.rowGroup } : {}),
        };
    }

    /** 把路由 id（`llm/stream` 的 `options.provider`）映射到对应行组的稳定行 id；无适配器路由忽略。 */
    private resolveActivityKey(routeId: string): string | undefined {
        const registry = this.adapterRegistry();
        if (registry.isFamilyOnlyRoute(routeId)) return undefined;
        return this.routeIndex().rowKeyByRouteId.get(routeId);
    }

    /**
   * 路由行组索引缓存（按单调时钟 5s TTL 或 `registryEpoch` 变化失效）。
   * `llm/stream` 钩子每次流开始/结束都会同步调 `resolveActivityKey`，必须只做 O(1) Map 查找；
   * 过期重建也只走一次内存路由枚举，绝不触发 `settings.describe()` 之类的重活。
   */
    private routeIndex(): RouteIndex {
        const cached = this.routeIndexCache;
        const now = performance.now();
        if (cached !== undefined && cached.epoch === this.registryEpoch
            && now >= cached.builtAt && now - cached.builtAt < ROUTE_INDEX_TTL_MS) {
            return cached;
        }
        const groups = this.collectRouteGroups(this.adapterRegistry());
        const byRowKey = new Map<string, RouteGroup>();
        const rowKeyByRouteId = new Map<string, string>();
        // 与原先 `.find(...)` 的顺序语义保持一致：同一 rowKey / routeId 保留首个匹配组。
        for (const group of groups) {
            if (group.adapter === undefined) continue;
            const rowKey = this.canonicalRowKey(group);
            if (!byRowKey.has(rowKey)) byRowKey.set(rowKey, group);
            for (const route of group.routes) {
                if (!rowKeyByRouteId.has(route.id)) rowKeyByRouteId.set(route.id, rowKey);
            }
        }
        const next: RouteIndex = { builtAt: now, epoch: this.registryEpoch, byRowKey, rowKeyByRouteId };
        this.routeIndexCache = next;
        return next;
    }

    /**
   * 定向刷新单个供应商路由对应的行/合并组（不跑其它供应商、不打乱后台轮询定时器）。
   * 并发调用同组行会合并到同一次读取；完成后走 `commitSnapshot`（唤醒长轮询）与串行 `persist`。
   */
    async refreshRoute(routeId: string, signal?: AbortSignal): Promise<ProviderQuota | undefined> {
        const rowKey = this.resolveActivityKey(routeId);
        if (rowKey === undefined) return undefined;
        const run = this.startGroupRefresh(rowKey, signal);
        if (run === undefined) return undefined;
        await run.persisted;
        return run.read;
    }

    private startGroupRefresh(
        rowKey: string,
        signal?: AbortSignal,
    ): { read: Promise<ProviderQuota | undefined>; persisted: Promise<void> } | undefined {
        const existing = this.targetedInFlight.get(rowKey);
        if (existing !== undefined) return existing;

        const probeAndCommit = async (): Promise<{ row: ProviderQuota; snapshot: QuotaSnapshot } | undefined> => {
            await this.hydrate();
            if (this.disposed || this.paused || signal?.aborted === true) return undefined;
            const group = this.routeIndex().byRowKey.get(rowKey);
            if (group === undefined || group.adapter === undefined) return undefined;

            const epoch = this.registryEpoch;
            const controller = new AbortController();
            this.targetedAborts.add(controller);
            const onExternalAbort = (): void => controller.abort(signal?.reason);
            if (signal?.aborted) controller.abort(signal.reason);
            else signal?.addEventListener('abort', onExternalAbort, { once: true });
            try {
                const previousById = new Map(this.snapshot.providers.map(provider => [provider.providerId, provider]));
                const row = await this.probeGroup(group, previousById, { force: true, signal: controller.signal });
                if (this.disposed || this.paused || controller.signal.aborted || epoch !== this.registryEpoch) {
                    return undefined;
                }
                const providers = sortProviders([
                    ...this.snapshot.providers.filter(provider => provider.providerId !== row.providerId),
                    row,
                ]);
                this.rowOwners.set(row.providerId, this.canonicalRowOwner(group));
                const snapshot: QuotaSnapshot = {
                    version: 1,
                    generatedAtMs: this.now(),
                    providers,
                };
                this.commitSnapshot(snapshot);
                return { row, snapshot };
            }
            finally {
                this.targetedAborts.delete(controller);
                signal?.removeEventListener('abort', onExternalAbort);
            }
        };

        // 在飞去重名额只覆盖「探测 + 内存提交」阶段：一旦内存已提交就释放名额，
        // 落盘由下方串行 persist 队列完成，避免后续刷新拼到已提交的旧探测上。
        const probePromise = probeAndCommit();
        const tracked = probePromise.then(committed => committed?.row);
        const persisted = probePromise.then(async (committed) => {
            if (committed === undefined) return;
            try {
                await this.persist(committed.snapshot);
            }
            catch {
                // 持久化失败保留内存真相，与 poll 语义一致。
            }
        });
        this.targetedInFlight.set(rowKey, { read: tracked, persisted });
        void tracked.finally(() => {
            const current = this.targetedInFlight.get(rowKey);
            if (current?.read === tracked) this.targetedInFlight.delete(rowKey);
        }).catch(() => undefined);

        return { read: tracked, persisted };
    }

    /** 构建行及其精确适配器/路由归属，供提交快照与即时注销共用。 */
    private async buildProviderRows(options: { force?: boolean; signal?: AbortSignal } = {}): Promise<BuiltProviders> {
        const signal = options.signal ?? new AbortController().signal;
        const force = options.force === true;
        const previousById = new Map(this.snapshot.providers.map(provider => [provider.providerId, provider]));
        const groups = this.collectRouteGroups(this.adapterRegistry());
        const rows: ProviderQuota[] = [];
        const owners = new Map<string, ProviderRowOwner>();
        const tasks: Array<Promise<void>> = [];

        for (const group of groups) {
            tasks.push((async () => {
                const row = await this.probeGroup(group, previousById, { force, signal });
                rows.push(row);
                owners.set(row.providerId, this.canonicalRowOwner(group));
            })());
        }
        await Promise.all(tasks);
        return { providers: sortProviders(rows), owners };
    }

    /** 所有已配置路由（补齐 baseURL 后按计费族折叠休眠别名）。 */
    listProviderRoutes(registry: AdapterRegistryView = this.adapterRegistry()): ProviderRoute[] {
        const runtime = llmRuntime(this.ctx);
        const collected = new Map<string, ProviderRoute>();
        if (runtime !== undefined) {
            try {
                for (const provider of runtime.listProviders()) {
                    if (provider.id === '') continue;
                    collected.set(provider.id, { id: provider.id, displayName: provider.name, live: true });
                }
                for (const provider of runtime.listConfigurableProviders()) {
                    if (collected.has(provider.provider)) continue;
                    collected.set(provider.provider, { id: provider.provider, displayName: provider.displayName, live: false });
                }
            }
            catch {
                // LLM 注册表抖动退化为已收集路由。
            }
        }
        // 整轮只读一次 llm-pi-ai section（内存配置），避免为每条路由各做一次命名空间解析。
        const piSection = readNamespace(this.ctx, 'llm-pi-ai');
        let deepseekBaseUrlValue: string | undefined;
        let deepseekBaseUrlLoaded = false;
        const routes = [...collected.values()].map((route) => {
            const baseURL = route.baseURL ?? this.routeBaseUrl(route.id, registry, piSection, () => {
                if (!deepseekBaseUrlLoaded) {
                    deepseekBaseUrlValue = deepseekBaseUrl(this.ctx);
                    deepseekBaseUrlLoaded = true;
                }
                return deepseekBaseUrlValue;
            });
            return baseURL === undefined ? route : { ...route, baseURL };
        });
        return foldAliasRoutes(routes, registry);
    }

    private routeBaseUrl(
        provider: string,
        registry: AdapterRegistryView,
        piSection: unknown,
        deepseekFallback: () => string | undefined,
    ): string | undefined {
        const profileBaseUrl = piAiProfileFromSection(piSection, provider)?.baseURL;
        if (profileBaseUrl !== undefined) return profileBaseUrl;
        // DeepSeek 的 llm-deepseek 命名空间地址仅作该家族缺省；其他路由不得借用。
        return registry.familyForRoute(provider) === 'deepseek' ? deepseekFallback() : undefined;
    }

    private async resolveCredentialForRoute(
        provider: string,
        adapter: QuotaAdapter,
        piAiSection?: () => unknown,
    ): Promise<ResolvedCredential> {
        const policy = adapter.credential;
        return resolveProviderCredential(this.ctx, provider, {
            ...(policy?.envFallback !== undefined ? { envFallback: policy.envFallback } : {}),
            ...(policy?.allowOAuth !== undefined ? { allowOauth: policy.allowOAuth } : {}),
            ...(piAiSection !== undefined ? { piAiSection } : {}),
        });
    }

    private orderedGroupRoutes(group: RouteGroup): ProviderRoute[] {
        if (group.rowGroup === undefined || group.adapter === undefined) return [...group.routes];
        return orderedRowGroupRoutes(group.adapter, group.routes);
    }

    private previousForGroup(
        group: RouteGroup,
        orderedRoutes: readonly ProviderRoute[],
        rowId: string,
        previousById: Map<string, ProviderQuota>,
    ): ProviderQuota | undefined {
        const direct = previousById.get(rowId);
        if (direct !== undefined) return direct;
        const adapter = group.adapter;
        if (group.rowGroup === undefined || adapter === undefined) return undefined;
        const routeIds = new Set<string>();
        for (const route of orderedRoutes) routeIds.add(route.id);
        for (const routeId of adapter.match.routeIds) routeIds.add(routeId);
        for (const routeId of routeIds) {
            const candidate = previousById.get(routeId);
            if (candidate !== undefined) return candidate;
        }
        const prefix = `${adapter.displayName} (`;
        for (const row of previousById.values()) {
            if (row.displayName.startsWith(prefix)) return row;
        }
        return undefined;
    }

    private builtinRuntimeOptions(): { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number } {
        return {
            ...(this.options.fetchImpl !== undefined ? { fetchImpl: this.options.fetchImpl } : {}),
            ...(this.options.now !== undefined ? { now: this.options.now } : {}),
            ...(this.options.probeTimeoutMs !== undefined ? { timeoutMs: this.options.probeTimeoutMs } : {}),
        };
    }

    private async probeGroup(
        group: RouteGroup,
        previousById: Map<string, ProviderQuota>,
        options: { force: boolean; signal: AbortSignal },
    ): Promise<ProviderQuota> {
        const now = this.now();
        const orderedRoutes = this.orderedGroupRoutes(group);
        const primary = orderedRoutes[0] ?? group.routes[0];
        if (primary === undefined) throw new Error('路由组为空');
        const adapter = group.adapter;
        if (adapter === undefined) {
            return {
                providerId: primary.id,
                displayName: primary.displayName,
                status: 'no-api',
                credentialKind: 'none',
                windows: [],
                fetchedAtMs: now,
            };
        }
        const groupedRow = group.rowGroup !== undefined;
        const rowId = groupedRow ? rowGroupRowId(adapter, orderedRoutes) : primary.id;
        const primaryName = typeof primary.displayName === 'string' && primary.displayName !== ''
            ? primary.displayName
            : clampText(adapter.displayName, FIELD_LIMITS.displayName);
        const displayName = groupedRow
            ? rowGroupDisplayName(adapter, orderedRoutes)
            : primaryName;
        const previous = this.previousForGroup(group, orderedRoutes, rowId, previousById);

        let readCredential: ResolvedQuotaCredential;
        let credentialKind: ProviderQuota['credentialKind'];
        if (isConnectorAdapter(adapter)) {
            // 连接器型适配器自行持有认证（QwenWork seam / Codex OAuth）；宿主不把
            // 普通凭据记录传给它。空 key 明确表示无宿主机密。
            readCredential = { kind: 'oauth', key: '' };
            credentialKind = 'oauth';
        }
        else {
            let resolved: ResolvedCredential = { kind: 'none' };
            let piSection: unknown;
            let piSectionLoaded = false;
            const getPiAiSection = (): unknown => {
                if (!piSectionLoaded) {
                    piSection = readNamespace(this.ctx, 'llm-pi-ai');
                    piSectionLoaded = true;
                }
                return piSection;
            };
            for (const route of orderedRoutes) {
                resolved = await this.resolveCredentialForRoute(route.id, adapter, getPiAiSection);
                if (resolved.kind !== 'none' && resolved.key !== undefined) break;
            }
            if (resolved.kind === 'none' || resolved.key === undefined) {
                return {
                    providerId: rowId,
                    displayName,
                    status: 'no-credential',
                    credentialKind: resolved.kind,
                    windows: [],
                    fetchedAtMs: now,
                };
            }
            credentialKind = resolved.kind;
            readCredential = {
                kind: resolved.kind,
                key: resolved.key,
                ...(resolved.accountId !== undefined ? { accountId: resolved.accountId } : {}),
            };
        }

        const canonical = orderedRoutes.find(route => route.id === rowId) ?? primary;
        const adapterAbort = new AbortController();
        const readContext: AdapterReadContext = {
            route: {
                id: canonical.id,
                ...(canonical.baseURL !== undefined ? { baseURL: canonical.baseURL } : {}),
            },
            credential: readCredential,
            signal: AbortSignal.any([options.signal, adapterAbort.signal]),
        };
        if (options.force) {
            Object.defineProperty(readContext, FORCED_READ, { value: true, enumerable: false });
        }

        try {
            const read = await this.runAdapterRead(adapter, readContext, adapterAbort);
            const projected = projectAdapterRead(read, readCredential.key);
            const base: ProviderQuota = {
                providerId: rowId,
                displayName,
                status: 'ok',
                credentialKind,
                windows: projected.windows,
                fetchedAtMs: now,
                ...(projected.planName !== undefined ? { planName: projected.planName } : {}),
                ...(projected.pricing !== undefined ? { pricing: projected.pricing } : {}),
                ...(projected.rateMultipliers !== undefined ? { rateMultipliers: projected.rateMultipliers } : {}),
                ...(projected.badges !== undefined ? { badges: projected.badges } : {}),
                ...(projected.warnings !== undefined ? { warnings: projected.warnings } : {}),
            };
            if (projected.windows.length === 0) {
                base.status = 'error';
                base.error = projected.warnings?.[0] ?? '未返回额度数据';
                return withStaleNumbers(base, previous);
            }
            return base;
        }
        catch (error) {
            if (isCredentialMissingFailure(error)) {
                return {
                    providerId: rowId,
                    displayName,
                    status: 'no-credential',
                    credentialKind: 'none',
                    windows: [],
                    fetchedAtMs: now,
                };
            }
            const base: ProviderQuota = {
                providerId: rowId,
                displayName,
                status: 'error',
                credentialKind,
                windows: [],
                error: redactError(error, readCredential.key),
                fetchedAtMs: now,
            };
            return withStaleNumbers(base, previous);
        }
    }

    private adapterTimeoutMs(): number {
        const configured = this.options.adapterTimeoutMs;
        return typeof configured === 'number' && Number.isFinite(configured) && configured >= 0
            ? configured
            : DEFAULT_ADAPTER_TIMEOUT_MS;
    }

    /**
   * 让一次 `adapter.read` 与总体看门狗竞速。
   *
   * 超时时中止本次读取的信号，竞速以脱敏后的超时错误拒绝；
   * 未决 promise 保留拒绝处理器，使迟到的了结既不能写入快照，
   * 也不会成为未处理的拒绝（unhandled rejection）。
   */
    private async runAdapterRead(
        adapter: QuotaAdapter,
        ctx: AdapterReadContext,
        abort: AbortController,
    ): Promise<AdapterRead> {
        const timeoutMs = this.adapterTimeoutMs();
        const timeoutError = new Error(`适配器读取超时：超过 ${String(timeoutMs)}ms 未返回`);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
                reject(timeoutError);
                abort.abort(timeoutError);
            }, timeoutMs);
            timer.unref?.();
        });
        const readPromise = Promise.resolve().then(() =>
            withBuiltinRuntime(this.builtinRuntimeOptions(), () => adapter.read(ctx) as Promise<AdapterRead>));
        // 看门狗获胜后迟到的拒绝在此被消费（绝不会成为未处理拒绝）。
        readPromise.catch(() => undefined);
        const abortPromise = new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(ctx.signal.reason ?? new Error('适配器读取已中止'));
            if (ctx.signal.aborted) onAbort();
            else ctx.signal.addEventListener('abort', onAbort, { once: true });
        });
        try {
            return await Promise.race([readPromise, timeoutPromise, abortPromise]);
        }
        finally {
            if (timer !== undefined) clearTimeout(timer);
            if (onAbort !== undefined) ctx.signal.removeEventListener('abort', onAbort);
        }
    }
}

const STATUS_ORDER: Record<ProviderQuota['status'], number> = {
    'ok': 0,
    'error': 1,
    'no-credential': 2,
    'no-api': 3,
};

/** 先按状态优先级、再按显示名排序，使条数上限先丢弃占位行。 */
export function sortProviders(providers: readonly ProviderQuota[]): ProviderQuota[] {
    return [...providers].sort((left, right) => {
        const status = STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
        if (status !== 0) return status;
        return left.displayName.localeCompare(right.displayName);
    });
}
