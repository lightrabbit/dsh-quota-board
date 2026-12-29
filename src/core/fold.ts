/**
 * 别名折叠：丢弃被同计费族活跃路由遮蔽的休眠目录别名。
 *
 * 折叠只依赖注册表提供的 `familyForRoute`（适配器 `id` 即计费族名称）；
 * 纯函数，不访问 Host。宿主负责在折行前填入路由的 `baseURL`。
 *
 * @module dsh-quota-board/core/fold
 */

/** 折叠需要的适配器族查询面（`QuotaAdapterTable` / `QuotaAdaptersService` 满足）。 */
export interface AdapterFamilyResolver {
    familyForRoute(routeId: string, baseURL?: string): string | undefined;
}

/** 从 LLM 运行时发现的供应商路由。 */
export interface FoldableRoute {
    id: string;
    live: boolean;
    /**
   * 路由配置的 baseURL（宿主填入）。自定义路由 id 依靠它匹配适配器的可信
   * https `baseURLRules`，折叠必须与探测看到同一个计费族。
   */
    baseURL?: string;
}

/**
 * 丢弃遮蔽了同计费族活跃路由的休眠目录别名，避免同一账户
 * 呈现为两行。
 */
export function foldAliasRoutes<T extends FoldableRoute>(
    routes: readonly T[],
    resolver: AdapterFamilyResolver,
): T[] {
    return routes.filter((route) => {
        if (route.live) return true;
        const family = resolver.familyForRoute(route.id, route.baseURL);
        if (family === undefined) return true;
        return !routes.some(other => other.live && resolver.familyForRoute(other.id, other.baseURL) === family);
    });
}
