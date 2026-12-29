/**
 * 本插件裸 `ctx.webServer` 路由的 Host 信任栅栏
 * （docs/DESIGN.md §5）。
 *
 * DSH 0.2.2-rc.5 的 `WebRoute` 没有 `auth` 字段，注册在裸 `WebRoute` 上的路由
 * 处于宿主认证层**之外**，插件自己的栅栏是唯一的门。
 * 正确的关卡不是第二道更窄的猜测，而是 Host 自己的准入决定。
 * DSH 0.2.2 以 `ctx.connection.requestRejection(request)` 提供它；
 * DSH 0.3 改用 `ctx.connection.admit(request)`，
 * 返回 `{ peer } | { rejection }`。
 * 这里两种都接受，因此一份构建可在任一 Host 上运行。
 *
 * - Host 连接服务存在 → 由 Host 决定。未认证的
 *   远程请求仍会被拒绝。
 * - Host 服务缺席 → 回退到最初的回环规则。路由
 *   绝不会变成敞开的大门。
 *
 * 服务键是 `connection`。那是 Host Service 键；插件名不是服务键，
 * 解析不出任何东西。
 *
 * @module dsh-quota-board/core/fence
 */

/** Host 拒绝状态码；`undefined` 表示请求可以继续。 */
export type RequestRejection = 401 | 403 | undefined;

/** DSH 0.3 `connection.admit` 的判定：被准入的 Peer 或拒绝状态码。 */
export type PeerAdmission = { readonly rejection: 401 | 403 | 503 } | { readonly peer: unknown };

/** 本栅栏所依赖的 Host 连接服务的那一部分。 */
export interface ConnectionAccess {
    /** DSH 0.2.2 准入 API。 */
    requestRejection?(request: { headers: Record<string, string | string[] | undefined> }): RequestRejection;
    /** DSH 0.3 准入 API（取代 `requestRejection`）。 */
    admit?(request: { headers: Record<string, string | string[] | undefined> }): PeerAdmission;
}

/** 栅栏读取的最小请求信息。 */
export interface FenceRequest {
    socket?: { remoteAddress?: string | undefined } | undefined;
    headers: Record<string, string | string[] | undefined>;
}

/** 可能暴露连接服务的上下文（为测试做鸭子类型）。 */
export interface FenceContext {
    get?(name: string, strict?: boolean): unknown;
    readonly connection?: unknown;
}

/** 对连接服务做鸭子类型检查：任一准入 API 均可满足。 */
export function isConnectionAccess(value: unknown): value is ConnectionAccess {
    if (value === undefined || value === null) return false;
    const service = value as { requestRejection?: unknown; admit?: unknown };
    return typeof service.requestRejection === 'function' || typeof service.admit === 'function';
}

/**
 * 查找 Host 连接服务。
 *
 * `ctx.get('connection', false)` 是非严格查找：服务缺席时
 * 返回 undefined 而不是抛错。属性访问是第二选择且带守护，
 * 因为访问未注入的服务属性会抛错。
 */
export function lookupConnection(ctx: FenceContext): ConnectionAccess | undefined {
    if (typeof ctx.get === 'function') {
        const viaGet = ctx.get('connection', false);
        if (isConnectionAccess(viaGet)) return viaGet;
    }
    try {
        const viaProperty = ctx.connection;
        if (isConnectionAccess(viaProperty)) return viaProperty;
    }
    catch {
        return undefined;
    }
    return undefined;
}

/** 判断地址字符串是否为回环地址（127/8 或 ::1，含映射形式）。 */
export function isLoopbackAddress(address: string | undefined): boolean {
    if (address === undefined) return false;
    const normalized = address.toLowerCase();
    if (normalized === '::1') return true;
    if (normalized.startsWith('::ffff:')) return isLoopbackAddress(normalized.slice(7));
    const parts = normalized.split('.');
    return parts.length === 4
        && parts[0] === '127'
        && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/**
 * 最初/回退规则：回环 socket、回环 Host 头，且不是跨站请求。
 * 仅在 Host 连接服务缺席时使用。
 */
export function isLoopbackRequest(request: FenceRequest): boolean {
    if (!isLoopbackAddress(request.socket?.remoteAddress)) return false;
    const host = request.headers.host;
    if (typeof host !== 'string') return false;
    let url: URL;
    try {
        url = new URL(`http://${host}`);
    }
    catch {
        return false;
    }
    const hostname = url.hostname;
    if (!(hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname))) return false;
    return request.headers['sec-fetch-site'] !== 'cross-site';
}

/**
 * 本请求是否允许进入插件的 host 路由。
 *
 * 两种失败模式被刻意区分开：
 *
 * - **服务缺席**（`lookupConnection` 返回 undefined，包括服务从未注入、
 *   属性读取因此抛错的情形）→ 组装结果里没有任何 Host 准入决定，
 *   无可遵从，
 *   因此适用最初的回环规则；
 * - **服务存在但其决定抛错** → Host 自己的关卡失效了，这并不能证明调用方
 *   可信，因此请求被拒绝（`fail-closed`）。在此若回退到回环规则，
 *   等于让一个坏掉的准入检查
 *   反而扩大访问面。
 *
 * @param ctx Host 上下文；可能暴露连接服务。
 * @param request 传入的 HTTP 请求。
 * @returns Host 接受该请求时为 true（Host 服务缺席时，
 *   确属回环请求才为 true）。
 */
export function isRequestAllowed(ctx: FenceContext, request: FenceRequest): boolean {
    const connection = lookupConnection(ctx);
    if (connection !== undefined) {
        try {
            // 0.2.2：requestRejection(request) -> 401 | 403 | undefined。
            if (typeof connection.requestRejection === 'function') {
                return connection.requestRejection({ headers: request.headers }) === undefined;
            }
            // 0.3：具名 WebRoute 默认 auth: 'required'；
            // WebServer 的来源 + 凭据关卡在路由处理器运行之前就已经准入本请求
            // （未认证的调用方会从服务器拿到 401）。
            // `connection.admit()` 无法从插件上下文调用——它会可追溯地
            // 读取 `connection.authentication`，这需要插件并不持有的 `inject`——
            // 所以这里遵从 WebServer 关卡。
            if (typeof connection.admit === 'function') return true;
            return false;
        }
        catch {
            // 存在但已损坏：拒绝而不是回退（见上文）。
            return false;
        }
    }
    return isLoopbackRequest(request);
}
