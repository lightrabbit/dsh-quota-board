/**
 * `ctx.quotaAdapters` Cordis 服务：对外暴露 `QuotaAdapterRegistry.register`，
 * 并把每次注册绑定到**调用方 fiber** 的生命周期。
 *
 * - 外部之间的冲突校验在 `QuotaAdapterTable` 内 fail-closed，失败不修改状态；
 *   外部与内置重叠时外部优先解析，外部卸载后自动回落到内置适配器；
 * - 返回的 disposer 幂等，并同时注销 Cordis effect；
 * - 调用方插件 fiber 卸载时，Cordis 自动运行该 effect 的清理，适配器随之从
 *   后续轮询中消失；
 * - 宿主每轮从本服务读取当前适配器表，因此晚注册在下一轮探测生效。
 *
 * @module dsh-quota-board/host/quota-adapters
 */

import { Service } from '@deepseek-ai/cordis';
import type { Context } from '@deepseek-ai/cordis';
import type {
    QuotaAdapter,
    QuotaAdapterDisposer,
    QuotaAdapterRegistry,
} from '../contract/index.js';
import { QuotaAdapterTable } from '../core/adapter-registry.js';
import type { QuotaAdapterChangeListener } from '../core/adapter-registry.js';

declare module '@deepseek-ai/cordis' {
    interface Context {
    /** 可注册的供应商额度适配器服务。 */
        quotaAdapters: QuotaAdaptersService;
    }
}

/** Cordis 服务实现（公开契约仅 `register`，其余为宿主内部读取/订阅方法）。 */
export class QuotaAdaptersService extends Service implements QuotaAdapterRegistry {
    readonly table: QuotaAdapterTable;

    constructor(ctx: Context) {
        super(ctx, 'quotaAdapters');
        this.table = new QuotaAdapterTable();
    }

    /**
     * 在调用方 fiber 的生命周期内注册一个外部适配器。
     *
     * 与其他外部适配器冲突或结构非法时直接抛出且不留下注册；返回幂等 disposer。
     */
    register(adapter: QuotaAdapter): QuotaAdapterDisposer {
        return this.bindEffect(() => this.table.register(adapter), adapter);
    }

    /**
     * 注册内置适配器（宿主内部使用，不属于外部适配器公共契约）。
     *
     * 与 `register` 一样绑定当前 Cordis effect 生命周期；与外部重叠时让位于外部。
     */
    registerBuiltin(adapter: QuotaAdapter): QuotaAdapterDisposer {
        return this.bindEffect(() => this.table.registerBuiltin(adapter), adapter);
    }

    /** 绑定 disposer 到当前 Cordis 上下文 effect，并把 Cordis effect 注销与表注销合并成幂等函数。 */
    private bindEffect(add: () => QuotaAdapterDisposer, adapter: QuotaAdapter): QuotaAdapterDisposer {
        // 先执行表注册（内含结构校验），失败时直接抛出，不能在校验前读取 adapter.id。
        const dispose = add();
        let effectDispose: (() => unknown) | undefined;
        try {
            // 经由 `ctx.quotaAdapters` 调用时，Cordis 的 traceable 代理会把
            // `this.ctx` 替换成调用方上下文，因此 effect 自动挂在调用方 fiber 上。
            effectDispose = this.ctx.effect(
                () => () => { dispose(); },
                `quotaAdapters.register(${adapter.id})`,
            ) as () => unknown;
        }
        catch (error) {
            dispose();
            throw error;
        }
        let called = false;
        return () => {
            if (called) return;
            called = true;
            try {
                void Promise.resolve(effectDispose?.()).catch(() => undefined);
            }
            catch {
                dispose();
            }
        };
    }

    /** 订阅已提交的注册表变更（宿主内部使用，不属于外部适配器公共契约）。 */
    subscribe(listener: QuotaAdapterChangeListener): () => void {
        return this.table.subscribe(listener);
    }

    /** 当前生效适配器的注册顺序快照（宿主内部使用）。 */
    list(): readonly QuotaAdapter[] {
        return this.table.list();
    }

    /** 按路由/baseURL 解析可探测适配器（family-only 路由返回 undefined）。 */
    resolveAdapter(routeId: string, baseURL?: string): QuotaAdapter | undefined {
        return this.table.resolveAdapter(routeId, baseURL);
    }

    /** 路由所属计费族适配器 id（含 family-only 路由，用于别名折叠）。 */
    familyForRoute(routeId: string, baseURL?: string): string | undefined {
        return this.table.familyForRoute(routeId, baseURL);
    }

    /** 路由是否被声明为 family-only（不得直接探测）。 */
    isFamilyOnlyRoute(routeId: string): boolean {
        return this.table.isFamilyOnlyRoute(routeId);
    }
}
