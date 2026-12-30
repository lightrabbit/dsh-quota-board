# 公共契约与字段（参考）

本文件只描述 `dsh-quota-board` 的公共适配器契约；不包含任何具体供应商接口资料。
公共类型从 `dsh-quota-board/contract` 导入（包根也重导出类型）。

## 1. `QuotaAdapter`

```ts
interface QuotaAdapter {
  readonly apiVersion: 1
  readonly id: string
  readonly displayName: string
  readonly match: {
    readonly routeIds: readonly string[]
    readonly familyOnlyRouteIds?: readonly string[]
    readonly baseURLRules?: readonly { host: string; pathPrefix: string }[]
  }
  readonly rowGroup?: string
  readonly credential?: {
    readonly envFallback?: readonly string[]
    readonly allowOAuth?: boolean
  }
  read(ctx: AdapterReadContext): Promise<AdapterRead>
}
```

- `id` 在外部适配器之间必须唯一；与内置适配器同名时覆盖内置同名项（解析外部优先，卸载外部后恢复内置）。
  `match.routeIds` 是精确路由匹配和顺序的唯一来源。
- `baseURLRules` 只做可信 HTTPS baseURL 匹配，不是网络白名单/沙箱。
- `rowGroup` 见第 4 节；`credential.envFallback` 是同账户环境变量回落的候选名。

## 2. 读取上下文与返回值

`read(ctx)` 接收 `ctx.route`（`id`，可选 `baseURL`）、`ctx.credential`
（`kind`、`key`，可能带 `accountId`）和 `ctx.signal`。

- 必须把 `ctx.signal` 传给网络请求；不得启动常驻轮询或后台循环。
- 传输方式自由（GET/POST/SDK/RPC）；适配器是受信任代码，但必须遵守凭据不回显规则。
- 生成插件的运行时代码只依赖公开契约（类型与 `ctx.quotaAdapters` 等宿主公开服务），不要 import
  宿主插件包的内部文件路径（内部路径可能随版本调整）；开发时参考包内 `dist/` 已有实现学习接口
  处理方式是鼓励的，但参考完要把逻辑写在自己的代码里。

返回 `AdapterRead`：

```ts
interface AdapterRead {
  readonly planName?: string
  readonly quotas: readonly Quota[]          // 必填数组；可为空但不伪造
  readonly pricing?: readonly PricingRow[]
  readonly rateMultipliers?: readonly RateMultiplier[]
  readonly badges?: readonly ProviderBadge[]
  readonly warnings?: readonly string[]
}
```

每个 `Quota` 只有两种：

- **周期窗口 `kind: 'periodic'`**：可带 `used`/`remaining`/`limit`/`usedPercent`、
  `periodMs`（周期长度）、`resetAtMs`（下次重置）、`windowStartMs`（仅文档给出真起点时）；
  `id`/`label` 必填，`periodMs`/`resetAtMs`/`windowStartMs` 缺失时不补造。
- **池 `kind: 'pool'`**：无重置/周期语义，可带 `remaining`（可缺省）与 `unit`
  （`credits`、`USD` 等）。

投影由宿主统一完成：`unit → currency`、`periodMs → windowLengthMs`；`used/limit`
（或 `remaining/limit`）可推导时优先推导 `usedPercent`；`resetAtMs - periodMs` 推导
估算起点并标 `startIsEstimate: true`；缺失的 `remaining`/`resetAtMs`/`periodMs`
**绝不补造**。非法条目会被丢弃，一个可读用量字段都没有的条目也会被丢弃。

`pricing` 是每百万 token 的模型单价（`model`/`inputPer1M`/`outputPer1M`/`unit` 必填，
可选 `cacheReadPer1M`/`source`）；`rateMultipliers` 是无量纲计费倍率
（`model`/`rate`，rate ≥ 0），二者不能混放。

## 3. 徽标与表格（badges / table）

`ProviderBadge` 是可选的紧凑纯文本徽标：

```ts
interface ProviderBadge {
  readonly id: string
  readonly text: string
  readonly tooltip?: string
  readonly table?: {
    readonly caption?: string
    readonly columns: readonly string[]
    readonly rows: readonly (readonly string[])[]
  }
}
```

- 全部为纯文本；禁止 HTML、样式、链接组件或 UI DSL。展示层只渲染语义表格。
- 白名单/上限：id 64、text 32、tooltip 800、caption 80、列标题 24（最多 6 列）、
  单元格 32（最多 8 行）；表格至少 1 列且每行长度必须等于列数。
- 字符串会先按凭据字面量与形状脱敏再截断；表结构非法则整表丢弃，`warnings` 最多 8 条、
  每条 200 字符。

## 4. 共享账户多路由（rowGroup）

接口字段：`rowGroup?: string`（非空、无首尾空白；同一注册表内不能被两个适配器声明）。

```ts
const adapter: QuotaAdapter = {
  // ...
  rowGroup: 'shared-account-group',
  match: { routeIds: ['route-b', 'route-a'] },
  async read(ctx) { /* 只读一次，返回该账户的额度事实 */ },
}
```

宿主语义：

- 把解析到该适配器的所有已配置路由合并为一个行组；组内路由按
  `match.routeIds` 声明顺序排列，未声明的匹配路由排在其后并按 id 排序；
- 整组只调用**一次** `read(ctx)`、只产生**一行** `ProviderQuota`；读取上下文使用第一条
  路由，行 id 取第一条路由 id，凭据按该顺序尝试；
- 单路由显示名沿用路由名；多路由显示名为 `displayName (id / id)`；
- 一次失败保留该账户上一轮数字（stale），旧行查找按组内路由 id 与通用合并显示名
  前缀进行；不需要任何供应商特例或额外缓存；
- 没有 `rowGroup` 时每条路由各自读取、各自成行。

共享账户适配器应只实现一次读取；不要把多条路由在适配器里自己拆成多行。

## 5. 凭据与注册边界

- 适配器只拿到 `ctx.credential`；宿主持久化/输出只保存 `credentialKind`，绝不保存 key。
- 错误、警告、tooltip、表格、日志都不应包含凭据；抛出错误只用状态码/安全摘要，
  不要把请求头或原始响应中的凭据回显。宿主会再做一次脱敏，但适配器也不能主动泄漏。
- 在插件入口用 `inject = ['quotaAdapters']`，`apply(ctx)` 内调用
  `ctx.quotaAdapters.register(createAdapter())`；注册绑定当前 fiber，卸载自动注销。
- 冲突与覆盖分两层：
  - **外部之间 fail-closed**：与其他外部适配器重复 `id`、路由交叉（`routeIds`/`familyOnlyRouteIds`）、
    重叠 `baseURLRules` 或结构非法都会抛错，且不改动已有注册。
  - **外部覆盖内置**：与内置适配器重叠的 `id`/`routeIds`/`familyOnlyRouteIds`/`baseURLRules`
    **不会抛错**；解析时外部优先于内置，且只接管重叠部分（内置未重叠的路由与 baseURL 规则继续生效）。
    外部 disposer 执行或外部插件 fiber 卸载后自动回落到内置实现。
- `rowGroup` 始终全局唯一（与内置或其他外部重名都会抛错；内置适配器不使用 `rowGroup`）。
- 覆盖内置适配器时建议保持内置的 `id`、`match`（含 `baseURLRules`、`familyOnlyRouteIds`）与
  `credential` 策略不变，只替换 `read`/解析逻辑，这样计费族折叠、行 id 与凭据解析行为与原内置一致。

## 6. 最小投影检查

在生成项目的测试里，用真实 Cordis 根插件提供 `quotaAdapters`、调用
`QuotaService.refresh` 后断言：

- 目标路由生效时解析到外部适配器；成功时 `status: 'ok'`；卸载插件后每条路由的解析结果回到
  加载前状态（覆盖内置时回到内置适配器，原本无适配器的普通路由回到 `no-api`）；
- `rowGroup` 场景只发生一次 fetch/read；
- 快照 JSON 与持久化文件中不含合成凭据值；
- `periodic`/`pool` 字段与 `usedPercent` 推导符合第 2 节。
