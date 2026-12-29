/**
 * 供应商适配器产生的规范化额度事实。
 *
 * 这些类型描述供应商上报的事实，而不是展示层状态。进度条、时间进度标记、
 * 配速判定和推导出的窗口起点都由 quota-board 计算。供应商没有上报的事实，
 * 适配器必须省略，不能用看似合理的零或时间戳代替。
 *
 * @module dsh-quota-board/contract/quota
 */

/**
 * 一条额度条目上 `used`、`remaining` 与 `limit` 共用的单位。
 *
 * 金额使用 ISO 4217 代码（例如 `CNY` 或 `USD`）；其他额度使用供应商或
 * 平台约定的单位名称，例如 `credits`、`tokens` 或 `requests`。金额和积分
 * 刻意共用同一套额度结构，仅通过单位区分。
 */
export type QuotaUnit = string;

/**
 * 两类额度的公共字段。
 *
 * 通常至少应提供一个可读取的用量字段（`used`、`remaining` 或
 * `usedPercent`）；`limit` 可以随这些字段一起提供，用于推导其他数值。
 * 条目不含任何可读取的用量时，运行时校验应拒绝该条目，而不是补造数值。
 */
export interface QuotaBase {
    /**
   * 在所属供应商的 `quotas` 数组内唯一的稳定标识符。
   *
   * `5h`、`week`、`month`、`balance` 等常见取值可让客户端把标签本地化。当
   * 没有常见标识符能描述该额度时，可以使用供应商自定义的标识符。
   */
    readonly id: string;

    /**
   * 供人阅读的额度标签。
   *
   * 客户端可以把已识别的 `id` 替换为本地化文案，否则使用此标签。该字段是
   * 纯文本，不包含标记或凭据。
   */
    readonly label: string;

    /**
   * `used`、`remaining` 和 `limit` 共用的单位。
   *
   * 对于没有量纲、仅以百分比呈现的额度，请省略单位。不要在此字段放入价格
   * 倍率或每百万 token 单价。
   */
    readonly unit?: QuotaUnit;

    /**
   * 当前额度或池中已消耗的数额。
   *
   * 这是一个以 `unit` 表示的非负有限数值。供应商没有上报已用量的绝对数值时，
   * 省略此字段。
   */
    readonly used?: number;

    /**
   * 当前额度或池中尚可使用的数额。
   *
   * 这是一个以 `unit` 表示的非负有限数值。零表示余额确实已经耗尽；余额未知时
   * 必须省略，不能置为零。
   */
    readonly remaining?: number;

    /**
   * 当前额度或池在消耗前可用的总量。
   *
   * 这是一个以 `unit` 表示的非负有限数值。只有 `limit` 为正数时才能推导
   * 百分比；`limit` 为零或未知时，quota-board 不应据此推导百分比。
   */
    readonly limit?: number;

    /**
   * 供应商上报的已消耗百分比，取值范围 0–100。
   *
   * 当供应商上报了比例或百分比、但绝对数额不足以推导出百分比时使用它。
   * 适配器必须先把 0–1 的比例换算为 0–100。当 `used` 与 `limit` 可用时，
   * 优先省略此字段，让 quota-board 依据这些事实推导百分比。
   */
    readonly usedPercent?: number;

    /**
   * 供应商明确上报的封锁或耗尽状态。
   *
   * 此字段只应反映供应商事实，不应仅凭百分比推断。展示层仍可独立将 100%
   * 的额度渲染为已耗尽样式。
   */
    readonly blocked?: boolean;
}

/**
 * 具有周期重置边界的额度。
 *
 * 周期额度可以按金额、积分、token 或请求数计量，也可以只提供百分比；
 * 单位不影响其周期结构。
 */
export interface PeriodicQuota extends QuotaBase {
    /** 用于把周期性额度与不重置池区分开来的判别字段。 */
    readonly kind: 'periodic';

    /**
   * 供应商上报或官方文档明确说明的周期长度，以毫秒计。
   *
   * 时长未知时省略此字段。可以使用文档明确说明的名义值，例如将一个月按
   * 30 天计；不得为了绘制配速线而猜测未确认的长度。
   */
    readonly periodMs?: number;

    /**
   * 下一次额度重置时刻，以 Unix 纪元以来的毫秒数表示。
   *
   * 这里只表示额度重置边界，不表示订阅续费日、计费日或占位时间戳。供应商
   * 没有上报真实重置时刻时，省略此字段。
   */
    readonly resetAtMs?: number;

    /**
   * 供应商上报的当前周期实际起点，以 Unix 纪元以来的毫秒数表示。
   *
   * 适配器不得用 `resetAtMs - periodMs` 填充此字段。quota-board 可以在内部
   * 推导估算起点，但必须将其与供应商实际上报的起点区分开。
   */
    readonly windowStartMs?: number;
}

/**
 * 不重置的余额或积分池。
 *
 * 订阅存在续费日或到期日，并不意味着池具有重置时间或配速线。
 */
export interface PoolQuota extends QuotaBase {
    /** 用于把不重置池与周期性额度区分开来的判别字段。 */
    readonly kind: 'pool';
}

/** 供应商适配器返回的一条规范化额度。 */
export type Quota = PeriodicQuota | PoolQuota;

/**
 * 单个模型每百万 token 的价格。
 *
 * 价格与额度数量、套餐计费倍率分别建模，不能混用。
 */
export interface PricingRow {
    /** 供应商稳定的模型标识符。 */
    readonly model: string;

    /** 每百万输入 token 的价格，以 `unit` 表示。 */
    readonly inputPer1M: number;

    /** 每百万输出 token 的价格，以 `unit` 表示。 */
    readonly outputPer1M: number;

    /**
   * 每百万缓存输入 token 的读取价格，以 `unit` 表示。
   *
   * 当供应商没有独立的缓存读取价格，或没有上报该价格时，省略此字段。
   */
    readonly cacheReadPer1M?: number;

    /** 本行各价格共用的货币或计价单位。 */
    readonly unit: QuotaUnit;

    /**
   * 可选的价格来源说明，例如端点或计价层级名称。这是描述性文本，不能包含
   * 凭据。
   */
    readonly source?: string;
}

/**
 * 单个模型在特定套餐下的无量纲计费倍率。
 *
 * 倍率用于调整套餐积分池的消耗速度。它不是 token 单价，不能放入
 * `PricingRow`。
 */
export interface RateMultiplier {
    /** 该倍率适用的供应商模型标识符。 */
    readonly model: string;

    /**
   * 无量纲的消耗倍率。0 表示在此套餐下免费，1 表示该套餐标准的积分消耗速率。
   */
    readonly rate: number;
}
