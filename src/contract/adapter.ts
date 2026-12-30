/**
 * quota-board 与供应商适配器之间的公开契约。
 *
 * 该契约刻意不指定 HTTP 客户端，也不限制传输方法。受信任的适配器代码可以使用
 * GET、POST、GraphQL、官方 SDK、RPC 或其他 DSH 服务。quota-board 负责供应商
 * 路由匹配、凭据解析、调度、取消、结果校验、脱敏、持久化与展示。
 *
 * @module dsh-quota-board/contract/adapter
 */

import type {
    PricingRow,
    Quota,
    RateMultiplier,
} from './quota.js';

/**
 * 用于把自定义路由 ID 关联到适配器的可信 baseURL 匹配规则。
 *
 * 这些规则只负责选择适配器，不构成网络白名单，也不限制适配器的传输方式。
 */
export interface AdapterBaseURLRule {
    /**
   * 精确匹配的 URL 主机；使用非默认端口时，还需包含端口。
   *
   * 协议方案（scheme）和路径段（path）由各自规则单独匹配。
   */
    readonly host: string;

    /**
   * 在 `host` 下匹配的路径前缀。
   *
   * 空字符串匹配所有路径；非空前缀匹配路径本身或其下级路径段，而不是只做
   * 字符串前缀比较。
   */
    readonly pathPrefix: string;
}

/** 确定适配器负责哪些已配置 LLM 路由。 */
export interface AdapterMatch {
    /**
   * 此适配器负责的供应商路由 ID，按精确值匹配。
   *
   * 精确路由匹配优先于 `baseURLRules`。
   */
    readonly routeIds: readonly string[];

    /**
   * 属于同一计费族、但自身不得被探测的路由标识符。
   *
   * 可用于表示休眠的目录别名，或与实际探测路由共享账号、因而无需重复探测的
   * 已登录路由。
   */
    readonly familyOnlyRouteIds?: readonly string[];

    /**
   * 通过可信 HTTPS baseURL 规则识别自定义路由 ID。
   *
   * 适配器只接受显式 `routeIds` 时，省略此项。这些规则用于防止凭据被错误地
   * 交给其他供应商的适配器，并不提供沙箱隔离。
   */
    readonly baseURLRules?: readonly AdapterBaseURLRule[];
}

/** 适配器声明的凭据解析策略。 */
export interface AdapterCredentialPolicy {
    /**
   * 常规 DSH 凭据记录及其环境变量引用均未提供凭据时，按顺序尝试的环境变量名。
   *
   * 各条目都是变量名，绝不是机密值。
   */
    readonly envFallback?: readonly string[];

    /**
   * 是否允许使用 OAuth 授权解析凭据。
   *
   * 为 `false` 或省略时，只使用 API 密钥与环境凭据。除非适配器明确负责该集成，
   * 否则令牌刷新仍是所属连接器的职责。
   */
    readonly allowOAuth?: boolean;
}

/**
 * 提供给适配器的凭据种类。
 *
 * `api-key` 来自供应商凭据记录，`env` 来自环境引用，`oauth` 来自已完成授权的
 * OAuth 记录。种类可以作为元数据公开；凭据内容不能公开。
 */
export type QuotaCredentialKind = 'api-key' | 'env' | 'oauth';

/**
 * 仅在内存中传递给适配器的已解析凭据。
 *
 * 此对象绝不出现在 `AdapterRead`、快照、日志、HTTP 响应或 agent 工具结果中。
 */
export interface ResolvedQuotaCredential {
    /** 已解析机密的来源种类。 */
    readonly kind: QuotaCredentialKind;

    /**
   * 已解析的 API 密钥、Bearer 令牌或 OAuth 访问凭据。
   *
   * 该字段不预设传输方式，适配器可按供应商要求选择认证方案。
   */
    readonly key: string;

    /**
   * 与凭据关联的可选供应商账号标识符。
   *
   * 某些供应商的用量接口同时要求凭据和账号标识，此时使用此字段；普通单账号
   * key 应省略。
   */
    readonly accountId?: string;
}

/** 本次适配器调用对应的已配置 LLM 路由。 */
export interface AdapterRoute {
    /** 精确的已配置供应商路由标识符。 */
    readonly id: string;

    /**
   * 已配置路由的 baseURL（如果存在）。
   *
   * 适配器可以用它选择区域部署或自托管部署。它只是路由配置，不代表供应商的
   * 所有接口都使用同一源（origin）。
   */
    readonly baseURL?: string;
}

/** quota-board 为单次读取提供的输入。 */
export interface AdapterReadContext {
    /** 本次读取针对的路由。 */
    readonly route: AdapterRoute;

    /**
   * 为此路由解析出的凭据。
   *
   * 当不存在可用凭据时，quota-board 不会调用需要凭据的适配器，而是报告
   * `no-credential`。
   */
    readonly credential: ResolvedQuotaCredential;

    /**
   * 当前探测生命周期的取消信号。
   *
   * 适配器必须在传输层转发或以其他方式遵循此信号，并在 quota-board 销毁或
   * 取消本次读取时及时停止。
   */
    readonly signal: AbortSignal;
}

/** 一次供应商读取的结构化结果。 */
export interface AdapterRead {
    /**
   * 供应商上报的可读订阅或套餐名称。
   *
   * 这不是模型名、计费倍率或凭据标签。
   */
    readonly planName?: string;

    /**
   * 本次读取中获得的规范化额度。
   *
   * 只应包含供应商实际上报的额度事实。空数组表示未获得可读取的额度；
   * quota-board 应将其视为数据缺失，而不是补造零额度。
   */
    readonly quotas: readonly Quota[];

    /**
   * 可选的、在同一次读取中获取的每百万 token 价格。
   *
   * 价格、额度数量和计费倍率分别建模，不得混用。
   */
    readonly pricing?: readonly PricingRow[];

    /**
   * 可选的、在同一次读取中获取的套餐特定模型倍率。
   *
   * 这些是无量纲的倍率，不能转换为 token 价格。
   */
    readonly rateMultipliers?: readonly RateMultiplier[];

    /**
   * 由适配器决定的紧凑行内徽标列表（例如 `峰`、`谷`、`峰?`、`×3`）。
   *
   * 徽标是纯文本，不允许 HTML、样式或组件；展示层只负责按既有主题渲染并做
   * 长度与凭据清洗。配置了多个徽标的适配器应保持数组顺序。
   */
    readonly badges?: readonly ProviderBadge[];

    /**
   * 非致命诊断信息，例如额度接口成功但辅助定价接口失败。
   *
   * 消息不得包含凭据，quota-board 在展示前仍会统一脱敏。
   */
    readonly warnings?: readonly string[];
}

/**
 * 供应商行内的紧凑纯文本徽标。
 *
 * 适配器决定徽标的文本与 hover 提示；quota-board 只做白名单、长度限制与
 * 脱敏，不解释徽标语义，也不允许适配器注入样式、组件或任意 UI DSL。
 */
export interface ProviderBadge {
    /** 供应商内稳定的徽标标识符，用于区分同一供应商的多个徽标。 */
    readonly id: string;
    /** 行内紧凑纯文本，例如 `峰`、`谷`、`峰?`、`×3`。 */
    readonly text: string;
    /** 可选的 hover 多行纯文本说明；不得包含 HTML 或凭据。 */
    readonly tooltip?: string;
    /**
   * 可选的结构化纯文本小表格（例如峰谷价格表）。
   *
   * 表格只由纯文本单元格组成，由展示层用语义 HTML `<table>` 与既有主题渲染；
   * 适配器不能注入 HTML、样式、链接或组件。quota-board 会限制标题/列/单元格
   * 长度、列数与行数，并在快照与工具输出中做白名单重建和凭据脱敏。
   */
    readonly table?: ProviderBadgeTable;
}

/**
 * 徽标附带的结构化纯文本小表格。
 *
 * 严格受约束：列标题必须是非空纯文本、每行单元格数量与 `columns` 一致、所有
 * 单元格都是纯文本。展示层固定使用语义 `<table>`、`<caption>`、`<thead>`、
 * `<tbody>`、`<th>`、`<td>` 与 DSH 主题 token 渲染，不接受任何样式或组件注入。
 */
export interface ProviderBadgeTable {
    /**
   * 可选的表格标题（纯文本，例如价格单位）；省略时不渲染 `<caption>`。
   * 最大长度由 quota-board 白名单截断。
   */
    readonly caption?: string;
    /**
   * 列标题（纯文本，按显示顺序）；至少一列，超过上限的列由白名单截断。
   * 每个标题必须是非空字符串。
   */
    readonly columns: readonly string[];
    /**
   * 数据行；每行是与 `columns` 同序的纯文本单元格数组（行长度须等于原始列数），
   * 超过行数上限的行由白名单截断。空字符串允许作为空白单元格。
   */
    readonly rows: readonly (readonly string[])[];
}

/**
 * 注册到 quota-board 的供应商额度源。
 *
 * 具体实现自行负责传输与解析。实现宜尽量将响应解析写成纯函数；是否注入
 * fetch 或 SDK 客户端属于实现选择，不属于本接口。
 */
export interface QuotaAdapter {
    /**
   * 此对象所实现的适配器契约版本。
   *
   * 版本 1 是最初的 `periodic`/`pool` 与 `read(ctx)` 契约。
   */
    readonly apiVersion: 1;

    /**
     * 稳定的适配器标识符；在外部适配器之间必须唯一（与内置同名时外部覆盖内置）。
     *
     * 该标识符也作为别名归并使用的计费族名称。覆盖内置适配器时建议保持内置
     * `id` 不变，使计费族折叠与行归属行为与原内置一致。
     */
    readonly id: string;

    /** 供人阅读的供应商名称，在路由未指定显示名称时使用。 */
    readonly displayName: string;

    /** 此适配器的路由与计费族匹配规则。 */
    readonly match: AdapterMatch;

    /**
   * 可选的行合并组（非空字符串，不得含首尾空白）。
   *
   * 声明后，宿主会把解析到本适配器的所有已配置路由合并为**一次** `read(ctx)`
   * 与**一行** `ProviderQuota`：组内路由按 `match.routeIds` 的声明顺序排列
   * （未在 `routeIds` 中声明的匹配路由排在其后并按路由 id 排序）；读取上下文
   * 使用该顺序的第一条路由，行 id 也取第一条路由 id，多路由时的显示名为
   * `displayName` 加括号中的路由 id 列表，凭据按该顺序依次尝试。未声明时每条
   * 路由各自读取、各自成行。相同 `rowGroup` 不能被多个适配器同时声明（注册时
   * 冲突即拒绝，`fail-closed`）。
   */
    readonly rowGroup?: string;

    /**
   * 可选的凭据解析策略。
   *
   * 省略时使用 quota-board 的默认供应商凭据链。
   */
    readonly credential?: AdapterCredentialPolicy;

    /**
   * 读取供应商当前的额度事实。
   *
   * 实现可以使用任何合适的传输方式，包括 POST、GraphQL、SDK、RPC 或连接器
   * 服务。它必须遵循 `ctx.signal`，不得启动自己的常驻轮询循环，返回数据必须
   * 符合 `AdapterRead` 契约。
   *
   * @param ctx 本次读取的路由、已解析凭据与取消信号。
   * @returns 本次读取获得的额度及相关数据。
   * @throws 当传输失败或无法解析响应时抛出错误。quota-board 会对错误脱敏，并
   *   失败时保留上一轮旧数据的策略。
   */
    read(ctx: AdapterReadContext): Promise<AdapterRead>;
}

/**
 * 用于撤销一次适配器注册的幂等清理函数。
 *
 * 调用它会把该适配器从后续探测中移除。多次调用不会产生额外效果。
 */
export type QuotaAdapterDisposer = () => void;

/**
 * quota-board 向内置适配器与外部适配器暴露的注册服务。
 *
 * 这里只定义接口；Cordis 服务及 fiber 生命周期接线属于后续运行时实现。
 */
export interface QuotaAdapterRegistry {
    /**
     * 在调用方插件的生命周期内注册一个外部适配器。
     *
     * 冲突规则分两层：
     * - **外部之间 fail-closed**：与其他外部适配器出现重复 `id`、路由声明冲突
     *   （`routeIds`/`familyOnlyRouteIds` 交叉）、重叠 `baseURLRules` 时抛错，不修改
     *   已有注册；任何 `rowGroup` 重名也抛错（`rowGroup` 全局唯一）。
     * - **外部覆盖内置**：与内置适配器重叠的 `id`、`routeIds`、`familyOnlyRouteIds`
     *   或 `baseURLRules` 不抛错；解析时**外部优先于内置**（只接管重叠的路由/规则，
     *   内置未重叠的路由与规则继续生效），外部注销或插件卸载后自动回落到内置实现。
     *
     * 后续轮询即可使用新注册的适配器，无需重建 quota-board。覆盖内置适配器时建议
     * 保持其 `id` 与 `match` 不变，只替换 `read`/解析逻辑，上游发版后卸载本插件即还原。
     *
     * @param adapter 要对外提供的完整适配器定义。
     * @returns 一个用于撤销本次注册的幂等清理函数。
     * @throws 当适配器结构无效，或其声明与其他外部适配器/全局 `rowGroup` 冲突时抛出。
     */
    register(adapter: QuotaAdapter): QuotaAdapterDisposer;
}
