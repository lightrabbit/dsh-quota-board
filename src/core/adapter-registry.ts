/**
 * 可运行时增删的额度适配器注册表（纯内存，不含 Cordis 生命周期）。
 *
 * `QuotaAdaptersService` 在此表之上接入 Cordis 的调用方 fiber 生命周期。
 * 同层冲突（外部之间、内置之间的重复 `id`、路由或重叠 `baseURLRules`）在写入前
 * `fail-closed`，失败不改变已有注册；外部与内置声明重叠时允许共存，解析按
 * 「外部优先于内置」取值，外部注销后自动回落到内置实现。`rowGroup` 始终全局唯一。
 *
 * @module dsh-quota-board/core/adapter-registry
 */

import type {
    AdapterBaseURLRule,
    QuotaAdapter,
    QuotaAdapterDisposer,
    QuotaAdapterRegistry,
} from '../contract/index.js';

/** 结构非法或冲突的适配器注册错误。 */
export class QuotaAdapterRegistrationError extends TypeError {
    constructor(message: string) {
        super(message);
        this.name = 'QuotaAdapterRegistrationError';
    }
}

interface NormalizedRule {
    readonly host: string;
    readonly pathPrefix: string;
}

interface RegisteredEntry {
    readonly adapter: QuotaAdapter;
    readonly id: string;
    readonly routeIds: readonly string[];
    readonly familyOnlyRouteIds: readonly string[];
    readonly rules: readonly NormalizedRule[];
    readonly builtin: boolean;
    readonly rowGroup?: string;
}

/** 一次已成功提交的适配器表变更；不包含凭据或适配器实现对象。 */
export interface QuotaAdapterChange {
    /** 单调递增的变更序号；不保留历史事件供晚订阅者重放。 */
    readonly version: number;
    readonly type: 'register' | 'unregister';
    readonly adapterId: string;
    /** 精确路由声明，供宿主恢复占位行与兼容尚未归属的水合快照。 */
    readonly routeIds: readonly string[];
    readonly rowGroup?: string;
}

/** 适配器表变更的同步监听器。 */
export type QuotaAdapterChangeListener = (change: QuotaAdapterChange) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(reason: string): never {
    throw new QuotaAdapterRegistrationError(`无效的额度适配器：${reason}`);
}

function assertNonEmptyString(value: unknown, field: string): string {
    if (typeof value !== 'string' || value.trim() === '') fail(`${field} 必须是非空字符串`);
    return value;
}

function normalizeHost(value: unknown, field: string): string {
    const host = assertNonEmptyString(value, field);
    if (host.trim() !== host) fail(`${field} 首尾不能包含空白字符`);
    let url: URL;
    try {
        url = new URL(`https://${host}`);
    }
    catch {
        fail(`${field} 必须是合法的 host[:port] 格式，实际收到 ${JSON.stringify(host)}`);
    }
    if (url.host !== host || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
        fail(`${field} 必须是纯 host[:port]（不含协议、凭据或路径），实际收到 ${JSON.stringify(host)}`);
    }
    return host;
}

function normalizePathPrefix(value: unknown, field: string): string {
    if (typeof value !== 'string') fail(`${field} 必须是字符串`);
    if (value === '') return value;
    if (!value.startsWith('/') || value.endsWith('/') || value.includes('?') || value.includes('#') || /\s/.test(value)) {
        fail(`${field} 必须为空字符串或以 / 开头且不以 / 结尾的非空路径前缀`);
    }
    return value;
}

function normalizeRules(rules: readonly AdapterBaseURLRule[] | undefined, adapterId: string): NormalizedRule[] {
    if (rules === undefined) return [];
    if (!Array.isArray(rules)) fail(`适配器「${adapterId}」的 match.baseURLRules 必须是数组`);
    const normalized: NormalizedRule[] = [];
    const seen = new Set<string>();
    for (const [index, rule] of rules.entries()) {
        if (!isRecord(rule)) fail(`适配器「${adapterId}」的 match.baseURLRules[${String(index)}] 必须是对象`);
        const host = normalizeHost(rule.host, `adapter "${adapterId}" match.baseURLRules[${String(index)}].host`);
        const pathPrefix = normalizePathPrefix(
            rule.pathPrefix,
            `adapter "${adapterId}" match.baseURLRules[${String(index)}].pathPrefix`,
        );
        const key = `${host}\u0000${pathPrefix}`;
        if (seen.has(key)) fail(`适配器「${adapterId}」声明了重复的 baseURL 规则：${host}${pathPrefix}`);
        seen.add(key);
        normalized.push({ host, pathPrefix });
    }
    return normalized;
}

interface NormalizedShape {
    readonly id: string;
    readonly routeIds: readonly string[];
    readonly familyOnlyRouteIds: readonly string[];
    readonly rules: readonly NormalizedRule[];
    readonly rowGroup?: string;
}

/** 校验公开 `QuotaAdapter` 的结构并把匹配声明规范化。 */
function normalizeAdapter(adapter: unknown): NormalizedShape {
    if (!isRecord(adapter)) fail('适配器必须是对象');
    if (adapter.apiVersion !== 1) fail('apiVersion 必须为 1');
    const id = assertNonEmptyString(adapter.id, 'id');
    assertNonEmptyString(adapter.displayName, 'displayName');
    if (typeof adapter.read !== 'function') fail('read 必须是函数');

    if (!isRecord(adapter.match)) fail('match 必须是对象');
    const routeIdsRaw = adapter.match.routeIds;
    if (!Array.isArray(routeIdsRaw)) fail('match.routeIds 必须是数组');
    const routeIds: string[] = [];
    const routeSeen = new Set<string>();
    for (const [index, value] of routeIdsRaw.entries()) {
        const routeId = assertNonEmptyString(value, `match.routeIds[${String(index)}]`);
        if (routeSeen.has(routeId)) fail(`适配器「${id}」声明了重复的 routeId：${JSON.stringify(routeId)}`);
        routeSeen.add(routeId);
        routeIds.push(routeId);
    }

    const familyOnlyRouteIds: string[] = [];
    if (adapter.match.familyOnlyRouteIds !== undefined) {
        if (!Array.isArray(adapter.match.familyOnlyRouteIds)) fail('match.familyOnlyRouteIds 必须是数组');
        const familySeen = new Set<string>();
        for (const [index, value] of adapter.match.familyOnlyRouteIds.entries()) {
            const routeId = assertNonEmptyString(value, `match.familyOnlyRouteIds[${String(index)}]`);
            if (familySeen.has(routeId)) fail(`适配器「${id}」声明了重复的 familyOnlyRouteId：${JSON.stringify(routeId)}`);
            if (routeSeen.has(routeId)) fail(`适配器「${id}」把路由 ${JSON.stringify(routeId)} 同时声明在 routeIds 与 familyOnlyRouteIds 中`);
            familySeen.add(routeId);
            familyOnlyRouteIds.push(routeId);
        }
    }

    const rules = normalizeRules(adapter.match.baseURLRules as readonly AdapterBaseURLRule[] | undefined, id);

    let rowGroup: string | undefined;
    if (adapter.rowGroup !== undefined) {
        rowGroup = assertNonEmptyString(adapter.rowGroup, 'rowGroup');
        if (rowGroup.trim() !== rowGroup) fail('rowGroup 首尾不能包含空白字符');
    }

    if (adapter.credential !== undefined) {
        if (!isRecord(adapter.credential)) fail('credential 存在时必须是对象');
        if (adapter.credential.envFallback !== undefined) {
            if (!Array.isArray(adapter.credential.envFallback)) fail('credential.envFallback 必须是数组');
            for (const [index, value] of adapter.credential.envFallback.entries()) {
                assertNonEmptyString(value, `credential.envFallback[${String(index)}]`);
            }
        }
        if (adapter.credential.allowOAuth !== undefined && typeof adapter.credential.allowOAuth !== 'boolean') {
            fail('credential.allowOAuth 存在时必须是布尔值');
        }
    }

    return { id, routeIds, familyOnlyRouteIds, rules, ...(rowGroup !== undefined ? { rowGroup } : {}) };
}

function pathPrefixesOverlap(left: string, right: string): boolean {
    if (left === '' || right === '' || left === right) return true;
    return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function rulesOverlap(left: NormalizedRule, right: NormalizedRule): boolean {
    return left.host === right.host && pathPrefixesOverlap(left.pathPrefix, right.pathPrefix);
}

function parseHttpsBaseURL(baseURL: string | undefined): URL | undefined {
    if (baseURL === undefined) return undefined;
    let url: URL;
    try {
        url = new URL(baseURL);
    }
    catch {
        return undefined;
    }
    return url.protocol === 'https:' ? url : undefined;
}

function matchesRule(rule: NormalizedRule, url: URL): boolean {
    if (url.host !== rule.host) return false;
    if (rule.pathPrefix === '') return true;
    return url.pathname === rule.pathPrefix || url.pathname.startsWith(`${rule.pathPrefix}/`);
}

/** 纯内存适配器表；Cordis 服务与测试共用。 */
export class QuotaAdapterTable implements QuotaAdapterRegistry {
    private entries: RegisteredEntry[] = [];
    private readonly byId = new Map<string, RegisteredEntry>();
    private readonly exactRoutes = new Map<string, RegisteredEntry>();
    private readonly familyOnlyRoutes = new Map<string, RegisteredEntry>();
    private readonly ruleEntries: Array<{ readonly entry: RegisteredEntry; readonly rule: NormalizedRule }> = [];
    private readonly listeners = new Set<QuotaAdapterChangeListener>();
    private changeVersion = 0;

    /**
   * 订阅后续变更。监听器在对应注册/注销已完整提交后同步执行；不会回放
   * 历史事件，因此晚订阅者不会积累无界 backlog。返回的退订函数幂等。
   */
    subscribe(listener: QuotaAdapterChangeListener): () => void {
        this.listeners.add(listener);
        let subscribed = true;
        return () => {
            if (!subscribed) return;
            subscribed = false;
            this.listeners.delete(listener);
        };
    }

    /** 提交后广播；单个监听器失败不得回滚注册表或阻断其他监听器。 */
    private publish(type: QuotaAdapterChange['type'], entry: RegisteredEntry): void {
        this.changeVersion += 1;
        const change: QuotaAdapterChange = {
            version: this.changeVersion,
            type,
            adapterId: entry.id,
            routeIds: [...entry.routeIds],
            ...(entry.rowGroup !== undefined ? { rowGroup: entry.rowGroup } : {}),
        };
        for (const listener of [...this.listeners]) {
            try {
                listener(change);
            }
            catch {
                // 注册表真相已提交；观察者的异常不能把它变成半注册状态。
            }
        }
    }

    /**
     * 校验并注册一个外部适配器。
     *
     * 与其他外部适配器的 id/路由/baseURL 规则冲突、任何 rowGroup 冲突或结构错误
     * 都会在写入前抛出；失败不会留下部分注册。与内置适配器重叠的声明不报错，
     * 由本外部适配器优先解析。返回的清理函数幂等，可重复调用。
     */
    register(adapter: QuotaAdapter): QuotaAdapterDisposer {
        return this.add(adapter, false);
    }

    /**
     * 注册内置适配器（供宿主入口/回退表使用，不属于公开 `QuotaAdapterRegistry` 契约）。
     *
     * 内置之间仍按冲突 fail-closed；若已有外部适配器声明了相同的路由/id/规则，
     * 内置正常登记但在解析索引中让位于外部，外部注销后自动生效。
     */
    registerBuiltin(adapter: QuotaAdapter): QuotaAdapterDisposer {
        return this.add(adapter, true);
    }

    private add(adapter: QuotaAdapter, builtin: boolean): QuotaAdapterDisposer {
        const shape = normalizeAdapter(adapter);
        if (shape.rowGroup !== undefined) {
            for (const existing of this.entries) {
                if (existing.rowGroup === shape.rowGroup) {
                    throw new QuotaAdapterRegistrationError(
                        `rowGroup 冲突：${JSON.stringify(shape.rowGroup)} 已由适配器 ${JSON.stringify(existing.id)} 声明（新适配器 ${JSON.stringify(shape.id)}）`,
                    );
                }
            }
        }
        // 同层冲突 fail-closed；跨层（外部 vs 内置）允许重叠，由索引优先级裁决。
        for (const existing of this.entries) {
            if (existing.builtin !== builtin) continue;
            if (existing.id === shape.id) {
                throw new QuotaAdapterRegistrationError(`额度适配器 id 重复：${JSON.stringify(shape.id)}`);
            }
            for (const routeId of [...shape.routeIds, ...shape.familyOnlyRouteIds]) {
                if (existing.routeIds.includes(routeId) || existing.familyOnlyRouteIds.includes(routeId)) {
                    throw new QuotaAdapterRegistrationError(
                        `路由冲突：${JSON.stringify(routeId)} 已由适配器 ${JSON.stringify(existing.id)} 声明（新适配器 ${JSON.stringify(shape.id)}）`,
                    );
                }
            }
            for (const rule of shape.rules) {
                for (const existingRule of existing.rules) {
                    if (rulesOverlap(rule, existingRule)) {
                        throw new QuotaAdapterRegistrationError(
                            `baseURL 规则冲突：${rule.host}${rule.pathPrefix}（适配器 ${shape.id}）与 ${existingRule.host}${existingRule.pathPrefix}（适配器 ${existing.id}）重叠`,
                        );
                    }
                }
            }
        }

        const entry: RegisteredEntry = {
            adapter,
            id: shape.id,
            routeIds: shape.routeIds,
            familyOnlyRouteIds: shape.familyOnlyRouteIds,
            rules: shape.rules,
            builtin,
            ...(shape.rowGroup !== undefined ? { rowGroup: shape.rowGroup } : {}),
        };
        this.entries.push(entry);
        this.rebuildIndexes();
        this.publish('register', entry);

        let disposed = false;
        return () => {
            if (disposed) return;
            disposed = true;
            this.entries = this.entries.filter(item => item !== entry);
            this.rebuildIndexes();
            this.publish('unregister', entry);
        };
    }

    /**
     * 按「外部优先于内置、同层先注册优先」重建全部解析索引。
     *
     * 索引只保存解析优先级最高的归属，不物理删除任何注册项：外部注销时从
     * `entries` 移除自身并重建索引，内置未被覆盖的路由/规则始终留在表内。
     */
    private rebuildIndexes(): void {
        this.byId.clear();
        this.exactRoutes.clear();
        this.familyOnlyRoutes.clear();
        this.ruleEntries.length = 0;
        const ordered = [
            ...this.entries.filter(entry => !entry.builtin),
            ...this.entries.filter(entry => entry.builtin),
        ];
        // exact 与 familyOnly 合并到同一占用表，避免外部 exact 命中内置 familyOnly 时
        // isFamilyOnlyRoute 仍残留 true；再按归属拆分回两个互斥 Map。
        const routeClaims = new Map<string, { entry: RegisteredEntry; familyOnly: boolean }>();
        for (const entry of ordered) {
            if (!this.byId.has(entry.id)) this.byId.set(entry.id, entry);
            for (const routeId of entry.routeIds) {
                if (!routeClaims.has(routeId)) routeClaims.set(routeId, { entry, familyOnly: false });
            }
            for (const routeId of entry.familyOnlyRouteIds) {
                if (!routeClaims.has(routeId)) routeClaims.set(routeId, { entry, familyOnly: true });
            }
            for (const rule of entry.rules) this.ruleEntries.push({ entry, rule });
        }
        for (const [routeId, claim] of routeClaims) {
            if (claim.familyOnly) this.familyOnlyRoutes.set(routeId, claim.entry);
            else this.exactRoutes.set(routeId, claim.entry);
        }
    }

    /** 按注册顺序列出全部已注册适配器快照（含被外部覆盖的内置项；路由解析请用 `resolveAdapter`）。 */
    list(): readonly QuotaAdapter[] {
        return this.entries.map(entry => entry.adapter);
    }

    /** 按稳定 id 取回当前优先生效的适配器（同名时外部优先于内置）。 */
    adapterById(id: string): QuotaAdapter | undefined {
        return this.byId.get(id)?.adapter;
    }

    /** exact routeId → adapter（含 family-only 排除，再用可信 https baseURL 规则）。 */
    resolveAdapter(routeId: string, baseURL?: string): QuotaAdapter | undefined {
        const exact = this.exactRoutes.get(routeId);
        if (exact !== undefined) return exact.adapter;
        // family-only 路由属于某计费族但自身永不参与探测；不因 baseURL 落入别家。
        if (this.familyOnlyRoutes.has(routeId)) return undefined;
        const url = parseHttpsBaseURL(baseURL);
        if (url === undefined) return undefined;
        for (const { entry, rule } of this.ruleEntries) {
            if (matchesRule(rule, url)) return entry.adapter;
        }
        return undefined;
    }

    /** 路由所属的计费族（适配器 id），用于别名折叠。 */
    familyForRoute(routeId: string, baseURL?: string): string | undefined {
        const exact = this.exactRoutes.get(routeId) ?? this.familyOnlyRoutes.get(routeId);
        if (exact !== undefined) return exact.id;
        const url = parseHttpsBaseURL(baseURL);
        if (url === undefined) return undefined;
        for (const { entry, rule } of this.ruleEntries) {
            if (matchesRule(rule, url)) return entry.id;
        }
        return undefined;
    }

    /** 该真实路由标识符是否被声明为 family-only（不得直接探测）。 */
    isFamilyOnlyRoute(routeId: string): boolean {
        return this.familyOnlyRoutes.has(routeId);
    }
}
