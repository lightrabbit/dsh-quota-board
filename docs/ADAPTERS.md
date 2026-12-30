# 供应商适配器公开契约（`docs/ADAPTERS.md`）

> 本文件描述 `dsh-quota-board` 0.3.x 的可注册适配器架构。公共类型唯一来源是
> `src/contract/{quota,adapter,index}.ts`，包根 `dsh-quota-board` 与子路径
> `dsh-quota-board/contract` 都导出这些**类型**（不导出运行时加载器或注册表
> 实现）。wire 版本仍为 `version: 1`。

## 1. 范围与信任边界

quota-board 把供应商额度取数做成**可运行时注册**的 `QuotaAdapter.read(ctx)`
协议：

- 适配器是**受信任代码**：它负责自己的传输与解析，可以自由使用 GET、POST、
  GraphQL、官方 SDK、RPC 或其他 DSH 服务。契约**不**指定 HTTP 客户端，也**不**
  提供网络白名单/沙箱；`match.baseURLRules` 只用于把自定义路由 id 匹配到适配器，
  不构成网络访问限制。
- quota-board 负责：路由匹配、凭据解析、调度与取消信号、`AdapterRead` 白名单
  重建与脱敏、持久化、面板/tool 展示。
- 适配器必须：遵循 `ctx.signal`、不启动自己的常驻轮询循环、只返回供应商实际
  上报的事实（缺失的 `remaining`/`resetAtMs`/`periodMs` 必须省略，不得补零或
  猜测）。
- 不提供 UI DSL、HTML、样式或组件注入：`badges` 只是纯文本，展示层按固定主题
  渲染。

公共契约只使用两种结构语义（资金与积分仅单位不同）：

- **周期 `periodic`**：具有周期长度/重置边界（可为金额、积分、token 或仅百分比），
  投影到 wire v1 的 `kind: 'rate'` 窗口；
- **不重置 `pool`**：余额/积分池，没有周期与配速线，投影到 wire v1 的
  `kind: 'balance'` 窗口。

## 2. 公开 TypeScript 接口

```ts
// ── src/contract/quota.ts ─────────────────────────────────────────────────
export type QuotaUnit = string

export interface QuotaBase {
  readonly id: string
  readonly label: string
  readonly unit?: QuotaUnit
  readonly used?: number
  readonly remaining?: number
  readonly limit?: number
  readonly usedPercent?: number   // 0..100；绝对数额足够时请省略，交给投影推导
  readonly blocked?: boolean
}

export interface PeriodicQuota extends QuotaBase {
  readonly kind: 'periodic'
  readonly periodMs?: number      // 官方明确周期（如 5h/周/按 30 天月）；未知省略
  readonly resetAtMs?: number
  readonly windowStartMs?: number // 仅供应商实际上报的起点；适配器不得用 reset-period 填充
}

export interface PoolQuota extends QuotaBase {
  readonly kind: 'pool'
}

export type Quota = PeriodicQuota | PoolQuota

export interface PricingRow {
  readonly model: string
  readonly inputPer1M: number
  readonly outputPer1M: number
  readonly cacheReadPer1M?: number
  readonly unit: QuotaUnit          // 必填；金额用 ISO 4217 如 USD/CNY
  readonly source?: string
}

export interface RateMultiplier {
  readonly model: string
  readonly rate: number             // 无量纲；0 表示免费
}

// ── src/contract/adapter.ts ───────────────────────────────────────────────
export interface AdapterBaseURLRule {
  readonly host: string             // 精确 host[:port]，不含 scheme/path
  readonly pathPrefix: string       // '' 或 '/...'；匹配路径本身或下级路径段
}

export interface AdapterMatch {
  readonly routeIds: readonly string[]
  readonly familyOnlyRouteIds?: readonly string[]
  readonly baseURLRules?: readonly AdapterBaseURLRule[]
}

export interface AdapterCredentialPolicy {
  readonly envFallback?: readonly string[] // 变量名，绝不是机密值
  readonly allowOAuth?: boolean
}

export type QuotaCredentialKind = 'api-key' | 'env' | 'oauth'

export interface ResolvedQuotaCredential {
  readonly kind: QuotaCredentialKind
  readonly key: string
  readonly accountId?: string
}

export interface AdapterRoute {
  readonly id: string
  readonly baseURL?: string
}

export interface AdapterReadContext {
  readonly route: AdapterRoute
  readonly credential: ResolvedQuotaCredential
  readonly signal: AbortSignal
}

export interface ProviderBadge {
  readonly id: string               // 供应商内稳定 id
  readonly text: string             // 行内紧凑纯文本（如 峰/谷/峰?/×3）
  readonly tooltip?: string         // hover 多行纯文本，不含 HTML/凭据
  readonly table?: ProviderBadgeTable // 可选的结构化纯文本小表格
}

export interface ProviderBadgeTable {
  readonly caption?: string         // 可选标题（纯文本，如价格单位）
  readonly columns: readonly string[] // 表头（至少 1 列；纯文本）
  readonly rows: readonly (readonly string[])[] // 数据行（每行长度须等于 columns）
}

export interface AdapterRead {
  readonly planName?: string
  readonly quotas: readonly Quota[]
  readonly pricing?: readonly PricingRow[]
  readonly rateMultipliers?: readonly RateMultiplier[]
  readonly badges?: readonly ProviderBadge[]
  readonly warnings?: readonly string[] // 非致命诊断；不得含凭据
}

export interface QuotaAdapter {
  readonly apiVersion: 1
  readonly id: string               // 外部之间唯一（与内置同名时外部覆盖内置）；同时作为计费族/别名归并名称
  readonly displayName: string
  readonly match: AdapterMatch
  readonly rowGroup?: string        // 多路由共享账户：一次 read/一行；未声明则每路由一行
  readonly credential?: AdapterCredentialPolicy
  read(ctx: AdapterReadContext): Promise<AdapterRead>
}

export type QuotaAdapterDisposer = () => void

export interface QuotaAdapterRegistry {
  register(adapter: QuotaAdapter): QuotaAdapterDisposer
}
```

`src/contract/index.ts` 导出以上全部类型；`dsh-quota-board` 包根只重导出**类型**
（另导出 wire 类型 `QuotaWindow` / `ProviderQuota` 等）；`isAllowedProbeUrl`、
`allowedOrigins`、`AdapterReadIo` 等旧原型 API 已全部删除，**不再存在**。

## 3. Cordis 服务 `quotaAdapters`

包根插件 `apply` 会：

1. 创建并注册 Cordis `Service` 子类 `QuotaAdaptersService`，服务名为
   `quotaAdapters`（导入包根类型后可通过 `ctx.quotaAdapters` 访问；其他插件应
   `inject: ['quotaAdapters']`）；
2. 注册全部内置适配器（见 §4）。

`register(adapter)` 语义：

- **校验 + 冲突 fail-closed**：结构非法、`apiVersion !== 1`、空 id/displayName、
  非函数 read、非法 `match`/`credential`、重复 `baseURLRules` 均抛
  `QuotaAdapterRegistrationError`（`invalid quota adapter: ...`）；
- **外部之间 fail-closed**：与其他已注册外部适配器重复 `id`、路由 id 交叉（`routeIds` 与
  `familyOnlyRouteIds` 均计入）、同一主机上重叠的 `baseURLRules`（含空前缀或路径段前缀覆盖）
  抛错且**不改变**已有注册；
- `rowGroup` 若声明必须是非空字符串且不含首尾空白；同一 `rowGroup` 不能被多个
  适配器声明（跨外部与内置全局唯一，冲突即抛错；当前内置适配器均不使用 `rowGroup`）；
- **外部覆盖内置（分层优先级）**：外部适配器与内置适配器重叠的 `id`、`routeIds`、
  `familyOnlyRouteIds` 或 `baseURLRules` 不抛错；内部解析索引按「外部优先于内置、同层先注册优先」
  构建，因此：
  - 外部只接管其**重叠声明**的部分（如只声明某一条 `routeIds` 时，内置其余路由仍由内置服务；
    外部更窄的 `baseURLRules` 命中外部，未命中外部规则的 URL 仍按内置 `baseURLRules` 匹配）；
  - `resolveAdapter` 对重叠路由返回外部适配器，`isFamilyOnlyRoute` 与 `familyForRoute` 同样按
    最终生效归属计算（外部 `familyOnlyRouteIds` 也可暂停内置 exact 路由探测，反之亦然）；
  - 外部 disposer 或外部插件 fiber 卸载后，注册项移除并重建索引，自动回落到内置实现；
  - 覆盖内置时建议保持内置 `id` 与 `match` 不变，只替换 `read`/解析逻辑，使计费族折叠与行 id 一致。
- 成功返回**幂等 disposer**；同时把注册绑定到**调用方 fiber**：调用方插件卸载时
  Cordis 自动运行清理；注册表提交后发出无历史重放的变更通知，宿主立即使注销行失效、
  取消在途读取，并以默认 25ms 短窗合并多次注册/注销为一次刷新，因此晚注册近实时生效，
  无需重挂 quota-board；初始内置适配器在服务订阅前注册，不形成刷新风暴；
- 宿主内部另提供 `registerBuiltin(adapter)`（仅 `QuotaAdaptersService` / `QuotaAdapterTable`
  类方法，不属于公开 `QuotaAdapterRegistry` 接口）：供包入口与回退表登记内置适配器；内置与内置之间
  仍严格 fail-closed，若已有外部适配器占用了相同路由/id/规则则让位于外部；
- `QuotaAdapterTable` 是纯内存注册表实现（供 Cordis 服务、宿主回退与测试共用），
  对外暴露 `list()`、`resolveAdapter(routeId, baseURL?)`、`familyForRoute(...)`、
  `isFamilyOnlyRoute(...)` 供宿主使用；这些不属于公开 `QuotaAdapterRegistry` 契约。
  其中 `list()` 返回全部已注册项（含被外部覆盖的内置项）的注册顺序快照，有效解析结果以
  `resolveAdapter`/`familyForRoute` 为准。

## 4. 内置适配器与文件边界

每个供应商族一个实现文件（`src/core/providers/`）：

| 文件 | 适配器 id / 路由 | 传输与说明 |
|---|---|---|
| `deepseek.ts` | `deepseek` (`deepseek`: `deepseek`, `deepseek-official`; family-only `deepseek-account`) | `GET /user/balance`；峰谷 badge + 当前/备选价格 |
| `moonshot.ts` | `moonshot-cn` (`moonshotai-cn`), `moonshot-intl` (`moonshotai`) | `GET /v1/users/me/balance` |
| `kimi.ts` | `kimi-coding` (`kimi-coding`) | `GET /coding/v1/usages`；usages 权威、未知单位不猜长度 |
| `glm.ts` | `glm-cn` (`zai-coding-cn`), `glm-intl` (`zai`, `zai-coding`) | `GET /api/monitor/usage/quota/limit`；raw key 无 Bearer；峰谷 badge |
| `opencode-go.ts` | `opencode-go` (`opencode-go`) | `GET /zen/go/v1/usage`；0% 丢弃占位 resetsAt |
| `minimax.ts` | `minimax-cn` (`minimax-cn`), `minimax-intl` (`minimax`) | `GET /v1/api/openplatform/coding_plan/remains`；剩余%取反 |
| `openrouter.ts` | `openrouter` (`openrouter`) | `GET /api/v1/credits`；remaining=credits-usage |
| `siliconflow.ts` | `siliconflow-cn` (`siliconflow`, `siliconflow-cn`), `siliconflow-intl` (`siliconflow-intl`) | `GET /v1/user/info` |
| `zenmux.ts` | `zenmux` (`zenmux`) | `GET /api/v1/management/payg/balance` |
| `qwenwork.ts` | `qwenwork` (`qwenwork`, `qwenwork-intl`) | 通过注入的 `QwenworkConnector` 复用 `dsh-qwenwork-connect` seam 与 Host 倍率 |
| `codex.ts` | `openai-codex` (`openai-codex`) | 通过注入的 `CodexConnector` 复用 provider 插件 RPC；不自己刷 OAuth |

- `src/core/providers/schedule.ts`：内部 UTC+8 墙钟辅助（不是公共 `UsageRateSchedule`
  或任何 UI 契约）。
- `src/core/projection.ts`：契约 → wire v1 的唯一单边界投影与白名单重建。
- `src/core/adapter-registry.ts`：纯内存注册表、同层冲突校验与外部优先的分层索引重建。
- `src/core/http.ts`：内置适配器的默认 HTTP 辅助（受界定的超时/body 上限；测试
  可通过 `withBuiltinRuntime({ fetchImpl, now })` 注入，不进入公开契约）。
- `src/core/adapter-internals.ts`：非公开内部符号（连接器认证、显式刷新），第三方
  不应依赖；多路由共享账户使用公共 `QuotaAdapter.rowGroup`，不再走内部符号。
- `src/core/qwenwork.ts`：QwenWork 纯解析兼容门面（实现已在对应 provider 文件）。
- `src/host/builtin-adapters.ts`：组装内置适配器，向 QwenWork/Codex 注入宿主连接器。
- `src/host/codex-rpc.ts`、`src/host/qwenwork-seam.ts`、`src/host/qwenwork-multipliers.ts`：
  复用既有 connector/RPC 的传输辅助；`quota-service.ts` 不再为它们保留特殊状态机。

## 5. 宿主调用与投影规则

宿主在每一轮对已配置路由（先按适配器的公共 `rowGroup` 归并行组）：

1. 通过注册表按 `route.id`（精确 `routeIds`）或可信 HTTPS `baseURLRules` 解析
   适配器；`familyOnlyRouteIds` 属于计费族但不直接探测；无适配器 → `no-api`；
   若解析出的适配器声明了公共 `rowGroup`，宿主会把本轮解析到该适配器的所有已配置
   路由合并为一个行组：组内路由按 `adapter.match.routeIds` 声明顺序排列（未在
   `routeIds` 中声明的匹配路由排在其后并按路由 id 排序）；整组只调用**一次**
   `read(ctx)`、只产生**一行**：读取上下文使用第一条路由，行 id 取第一条路由 id，
   显示名单路由沿用路由名、多路由为 `displayName (id / id)`，凭据按该顺序尝试；
   失败 stale 时的旧行查找按组内路由 id 与通用合并显示名前缀泛化，不含任何内置
   供应商特例。未声明 `rowGroup` 时每条路由各自读取、各自成行；
2. 解析凭据（默认 pi-ai 记录 → profile `apiKeyEnv` → `credential.envFallback`；
   `allowOAuth: true` 才使用 OAuth access token）；无凭据 → `no-credential`；
3. 调用 `adapter.read({ route: { id, baseURL? }, credential, signal })`（内部支持
   显式 `refresh:true` 标记与连接器型适配器；不进入公开 `AdapterReadContext`）；
   - 每次 `adapter.read` 有整体看门狗，默认 `45_000ms`（测试可注入
     `QuotaServiceOptions.adapterTimeoutMs` 短值）。超时只中止该次读取的
     per-read `signal`（与轮询 signal 合并），race 返回脱敏 `error` + stale
     （保留上一轮数字与 `fetchedAtMs`），其他 provider 仍正常完成；轮询结束并
     释放 `inFlight`，下一轮可重试。超时后才 settle 的 promise 不会写快照，也
     不会产生 unhandled rejection。该整体预算足以覆盖串行多步只读请求，不限制
     公共适配器传输方式；
4. **唯一的契约投影边界**把 `AdapterRead` 转换成 wire v1：

| 契约字段 | wire v1 结果 |
|---|---|
| `kind: 'periodic'` | `kind: 'rate'`（wire `RateQuotaWindow`） |
| `kind: 'pool'` | `kind: 'balance'`（wire `BalanceQuotaWindow`） |
| `unit` | `currency`（`unit` 缺失时省略，不默认 `credits`） |
| `periodMs` | `windowLengthMs` |
| `used` / `remaining` / `limit` | 同名原始数值 |
| `usedPercent` 推导 | `limit > 0` 且 `used` 可用 → `used/limit*100`；否则 `remaining` 可用 → `(limit-remaining)/limit*100`；均不可推导才使用上报的 `usedPercent`；钳制 0..100 |
| `windowStartMs` | 供应商上报真起点时保留并设 `startIsEstimate: false`；否则仅当 `resetAtMs` 与 `periodMs` 同时存在时推导 `resetAtMs - periodMs` 并设 `startIsEstimate: true`；否则都省略 |
| `blocked` | 仅 `true` 保留 |
| `pricing` / `rateMultipliers` | 同名 wire 字段（仅非空数组挂载） |
| `badges` | `ProviderQuota.badges`（纯文本，仅非空挂载） |
| `warnings` | `ProviderQuota.warnings`（脱敏，仅非空挂载） |

缺失事实绝不补造：没有 `resetAtMs` 就没有重置时间/估算起点；没有 `periodMs` 就
没有 `windowLengthMs`；没有 `remaining` 就不产生 `remaining: 0`。

**运行时校验/白名单**：

- `quotas` 缺失或非数组 → 整个读取失败（抛错→error/stale）；空数组合法但表示
  数据缺失，宿主将行记为 error（无可用数字）并保留 stale 语义；
- 单个 quota 条目被拒绝（丢弃）的情况：非对象、空 `id`/`label`、未知 `kind`、
  `used`/`remaining`/`limit` 非有限或为负、`usedPercent` 不在 0..100、
  `periodMs`/`resetAtMs`/`windowStartMs` 非正、`blocked` 非布尔、`unit` 空串；
- **一个可读用量字段都没有的条目必须拒绝**（只有 `limit` 不算用量）；同一读取
  内重复 `id` 只保留第一条；未知额外字段全部丢弃；
- `pricing` 行必须 model/unit 非空、input/output 非负有限；`rateMultipliers`
  必须 model 非空且 rate 为 ≥0 的有限数；否则丢弃该行；
- `badges`：`id` 64 字符、`text` 32 字符（超出截断）、`tooltip` 800 字符、每行
  最多 8 个并按 `id` 去重；`table` 的 `caption` 80 字符、列标题 24 字符（最多 6
  列，超出截断）、单元格 32 字符（最多 8 行，超出截断）；无列/无有效行/列标题
  非纯文本或行长度不匹配的表格整表丢弃（行内非字符串单元格丢弃该行，空字符串
  单元格允许），未知字段丢弃；`warnings`：每条 200 字符、最多 8 条；字符串在**截断
  之前**先做凭据字面量替换 + 凭据形状模式脱敏，绝不保留凭据原文；
- `ProviderQuota` 持久化/HTTP 响应/tool 输出均过 `parseProviderRow` 白名单：同一
  字段上限与 `redactCredentialText` 再次生效，未知字段无法存活。

**失败语义**：普通异常 → `status: 'error'`，保留上一轮 `windows`、`pricing`、
`rateMultipliers`、`badges`、`warnings`、`planName` 与原始 `fetchedAtMs`（stale）；
结构性无凭据（宿主解析不到凭据，或内置连接器映射的 `CREDENTIALS_MISSING`）→
`no-credential` 且清空旧数字；无适配器 → `no-api` 占位。

## 6. 徽标（badges）与峰谷规则

面板只在供应商行渲染紧凑纯文本 badge，**badge 本身是唯一 tooltip 触发器**：
hover 延迟打开（220ms）、键盘 focus 立即打开，Escape / 指针移出 / 焦点离开关闭。
供应商 header 的 `title`/`aria-label` 只恢复 expand/collapse + quota summary，
**不再拼接 badge tooltip**；徽标自身没有 `title` 属性，也不在 header toggle
button 内部（作为兄弟节点，点击徽标不会折叠行）。**不展开时段表、不做时段切换、
不允许适配器自定义样式/组件**。tool 输出同样携带 `badges`（JSON 含 `table` 与
渲染文本）与 `warnings`。tooltip 内容中的判定时刻由该次 `read` 的当前时间决定，
因此跨时段边界后的 badge/tooltip 会随下一次轮询更新（不额外启动 timer）。

### 6.0 Tooltip 组件与可访问/布局约束

- 使用可独立打包的 `@floating-ui/react` `0.27.20`（`devDependencies`，client 构建
  时正常打入 `dist/client.js`；React 仍按既有 external 处理，不引入 Mantine 或
  `@deepseek-ai/dsh-client-ui-primitives` 运行时依赖）：`FloatingPortal` 挂到
  `body`，`autoUpdate` 跟随滚动/尺寸变化，`offset(8)`、`flip`、`shift`、`size`
  防视口溢出；`useHover`（延迟/安全多边形移入浮层）、`useFocus`（`visibleOnly:
  false`，键盘可达）、`useDismiss({ escapeKey: true })`、`useRole({ role:
  'tooltip' })`（打开时给徽标加 `aria-describedby`，浮层 `id` 与 `role="tooltip"`
  对应）。
- 浮层最大宽度 360px、最大高度随视口可用空间，宽屏由 flip/shift/size 限制在
  视口内；窄栏内表格放在 `overflow-x: auto` 的滚动容器中，不横向撑破页面。
- 表格固定用语义 `<table>/<caption>/<thead>/<tbody>/<th scope="col">/<td>` 与
  DSH 主题 token 渲染；`tooltip` 纯文本用 `white-space: pre-line`，所有内容由
  React 文本节点转义，禁止 HTML、样式、链接或组件注入。
- 徽标视觉：`font: var(--dsw-font-xxs-12)`（12px）、高 16px、水平 padding 3px、
  垂直居中；名称保持 ellipsis，徽标 `flex: none`。浏览器 computed style 实测：
  名称与徽标间距 8px = monogram 与名称间距 8px（`column-gap` 均 8px），徽标与
  名称中心偏差 0px；280px 窄栏内名称省略、徽标不压缩、无横向溢出。

### 6.1 GLM（CN 与国际，固定 UTC+8）

- 官方规则：周一至周五 14:00–18:00 为峰（`[14:00,18:00)`），其余时段含周末为谷；
  badge 文本只显示套餐中性的 `峰` / `谷`；
- tooltip 只保留短文案：当前 `峰`/`谷` + 工作日 14:00–18:00（UTC+8）窗口 + 一句
  「积分倍率因套餐版本/模型而异」；不显示判定时刻、API 解释、MCP 共享说明、
  来源或核查日期（完整来源/未知项见下）；
- **不填数值 `rateMultipliers`**：截图里的 3/1 是历史 V2 GLM-5.3，现行积分制官方
  为峰 1x/非峰 0.5x，其他历史模型也不同；适配器不猜。
- 官方来源：<https://docs.bigmodel.cn/cn/coding-plan/overview#用量说明>、
  <https://docs.bigmodel.cn/cn/coding-plan/notice/usage-revision> 及官方 FAQ；
  本轮核查日期 `2026-12-24`。

### 6.2 DeepSeek（北京时间工作日峰谷）

- 规则：北京时间工作日 09:00–12:00、14:00–18:00 为高峰窗口，法定节假日除外；
  其余含周末/节假日为谷；谷价 = 峰价一半（现金 token 单价，不是积分倍率）；
- 官方没有法定节假日日期表：窗口外/周末确定显示 `谷` 并返回确定谷价；工作日
  高峰窗口显示 `峰?`，**不输出确定 `pricing`**（不伪造确定价格）；
- `pricing` 按 `balance_infos.currency` 选 CNY 或 USD，每行显式 `unit`/`source`
  （核查日期 2026-12-24），只返回 2 行 `deepseek-flash` / `deepseek-v4-pro`；
  **不使用 `rateMultipliers`，不同时返回峰谷 4 行**；
- 价格（每 1M token：输入缓存未命中 / 缓存命中 / 输出）：
  - CNY 峰：Flash `2 / 0.04 / 8`，Pro `9 / 0.30 / 27`；CNY 谷：Flash `1 / 0.02 / 4`，
    Pro `4.5 / 0.15 / 13.5`
  - USD 峰：Flash `0.3 / 0.006 / 1.2`，Pro `1.32 / 0.044 / 3.96`；USD 谷：
    Flash `0.15 / 0.003 / 0.6`，Pro `0.66 / 0.022 / 1.98`
- tooltip 只保留精简内容：当前状态（`谷` / `峰?` 及一句原因）+ 工作日高峰窗口
  （09:00–12:00、14:00–18:00，北京时间）；仅在 `峰?` 时追加一句「官方无节假日
  日期表，峰?时不输出确定价格」；价格用 `table` 紧凑展示 Flash/Pro × 峰/谷 ×
  缓存未命中/缓存命中/输出，表头 caption 标明本币种（CNY/USD）与「每百万 token」。
  未知币种不伪造价格表；tooltip 不再显示来源、核查日期、现金 token 单价解释、
  判定时刻长文案（这些完整信息保留下方来源与核查日期）；
- 来源：<https://api-docs.deepseek.com/zh-cn/quick_start/pricing/>；核查日期
  `2026-12-24`（`pricing` 行的 `source` 仍为 `deepseek-2026-12-24`）。
- 未知项：法定节假日日期表官方未提供，本插件不内置猜测表；因此工作日高峰窗口
  永久保留 `峰?` 不确定态，直到未来能核对节假日事实。

## 7. 外部 Host-only adapter bundle 示例（默认不安装）

模板位于 [`examples/host-only-adapter-bundle/`](../examples/host-only-adapter-bundle/README.md)，
使用合成供应商 `acme-llm`（不与内置适配器冲突）：

- `package.json`（Host-only，无 `dsh.client`）、`cordis.patch.yml`（Loader 行模板；
  **本仓不应用/不安装**）、`src/index.js`（`inject: ['quotaAdapters']` + `apply` 中
  `ctx.quotaAdapters.register(adapter)` + 假想的 `fetch` 传输）、`test/fixture.test.mjs`；
- 生产构造 fixture 用真实 Cordis `Context`：先加载本仓根插件（`enabled: false`，
  只提供服务与内置注册）→ 加载示例插件注册适配器 → 用 `QuotaService.refresh` 与
  假 `fetch` 断言 `ProviderQuota` 行、badge/warning 挂载 → 卸载示例 fiber 后下一轮
  回到 `no-api`；
- 运行：`node --test examples/host-only-adapter-bundle/test/fixture.test.mjs`
  （本仓 `npm test` 也通过 `test/external-bundle.test.js` 运行它）；
- 多路由共享账户示例不在模板中固化；公共 `rowGroup` 的合成外部生产测试在
  `test/row-group.test.js`：两个合成路由只 read 一次、只产一行、卸载注销，并覆盖
  路由集合变化时的通用旧行查找。

示例说明「agent 生成一个 Host-only 插件即可注册并展示」的最小结构；它**没有**
被安装进任何 profile，也不是“现已可从 npm 安装”的声明。

### 7.1 内置创作 skill（`quota-adapter-authoring`）

- 包内资源位于 `skills/quota-adapter-authoring/`：`SKILL.md`（中文适配器编写流程，
  <200 行）、`references/`（公共契约/周期池/badges/table/rowGroup/凭据/测试，以及
  `upstream-change.md` 的公共供应商 API 变更上游协同流程）、
  `assets/templates/`（Host-only bundle 模板）、`scripts/init-adapter.mjs` 与
  `scripts/verify-adapter.mjs`；`package.json` 的 `files` 包含 `skills/`，并通过
  `./skills/*` 导出。
- 根插件 `apply` 在 `enabled` 分支之前通过 `ctx.inject(['skills'], ...)` 调用
  `ctx.skills.register(...)` 注册该 skill（`source: 'bundled'`、`modelInvocable:
  true`、`userInvocable: true`，`resourceBase` 指向打包的
  `skills/quota-adapter-authoring/` 目录）；`enabled: false` 时仍可发现，没有
  skills 服务的组合不影响插件其他功能，卸载插件时自动注销。
- 生成器只注入 `package/adapter/display/route/env/rowGroup/target` 等元数据，并在生成清单写入与宿主一致的
  `engines.dsh`（DSH 兼容门禁只认 `engines.dsh`/`@deepseek-ai/dsh*` peer，不读 `engines.node`）；模板中的
  `https://api.example.test/v1/quota` 与响应形状是合成占位，不包含任何供应商 API
  语义。默认拒绝覆盖非空目录、拒绝在宿主插件包目录内部生成、拒绝多路由缺少 `rowGroup`。
- 创作者主要在生成目录的 `src/adapter.js` 与 `test/fixture.test.mjs` 编写逻辑与测试，
  特殊签名/传输也可调整 `src/http.js` 或新增辅助模块；生成项目的
  `test/fixture.test.mjs` 用真实 Cordis 根插件 + 假 fetch 验证注册、行展示、一次
  read/一行（`rowGroup`）或每路由一次 read（无 `rowGroup`）、生效期外部解析优先、
  卸载后回落到加载前解析（覆盖内置时恢复内置，原本无适配器的回 `no-api`）与凭据零回显。
  同一模板因此同时支持「新增外部适配器」和「覆盖内置适配器的本地补丁插件」。`verify-adapter.mjs` 机械检查
  必需文件/syntax/生成项目测试（直接用 Node `--test` 运行）/凭据形态（不打印命中值）/
  宿主包 `dist/` 与 `skills/` 指纹未变，不依赖 `npm` 或 git 仓库。
- **公共供应商额度 API 变更协同（`references/upstream-change.md`）**：当目标接口变更属于面向公众的
  AI 供应商官方接口（非用户私有网关改动）时，skill 指导 agent 先只读检索上游仓库
  `lightrabbit/dsh-quota-board` 的 issue 与 PR：有未合并相关 PR 时把其方案移植为本地外部覆盖插件
  立即恢复使用，并在**用户明确授权后**给 PR 点 👍（`issues/<n>/reactions` 的 `+1`）或评论本地实测反馈；
  无现成方案时先请用户授权提 issue 或在隔离源码工作区改上游适配器、跑 `verify`、推送用户 fork 提 PR，
  并同步把同一修复落地为本地覆盖插件。任何 GitHub 写操作都必须先经用户授权且文案脱敏确认；skill
  资源仍不含具体供应商 URL/字段，仅允许上游仓库自身链接。
- 技能资源自身不包含具体供应商的 URL、响应、价格或历史实现；使用时允许参考供应商官方
  文档、SDK 与宿主包内 `dist/` 的成熟适配器实现，以目标接口真实事实为准、不编造字段。
  命令与参数以 skill 内 `SKILL.md`/`references/testing.md` 为准。

## 8. 已知边界与未做项

- 公共契约不包含运行时注册表实现/加载器；外部插件必须依赖 Host 提供的
  `quotaAdapters` 服务，而不是 import 内部模块；
- 主插件不内置任何多路由共享账户特例；多路由合并完全由外部适配器声明公共
  `rowGroup` 驱动（`test/row-group.test.js` 为合成外部生产测试）；
- 适配器是受信任代码，没有进程级沙箱；脱敏/白名单只保护结果进入快照/响应/tool
  的边界；
- 不做任意 UI DSL、徽标样式/组件注入、时段表展开或切换；徽标结构化 UI 仅限
  纯文本 `table`（语义表格），不提供任意内容组件/HTML；
- 不新增公共 `UsageRateSchedule` 类型，也不做峰谷的通用 UI 契约；两家规则是内置
  适配器内部静态事实；
- DeepSeek 法定节假日无法确定；GLM 套餐版本/倍率无法从 API 获得（两者均已在
  badge/tooltip 中如实说明，不伪造数值）；
- tooltip 的 hover/focus/Escape/aria-describedby 与视口防溢出由 `@floating-ui/react`
  提供；合成 DSH token + 会话面板行 CSS 夹具上的浏览器视觉 QA 通过，真实侧边栏
  最终像素仍由独立视觉 QA 复核。
- 不改变既有 wire v1 `rate`/`balance` 结构语义与百分比/估算起点规则。

## 9. 验证

```bash
npm run check            # 类型检查（含 test/types 公开契约编译检查）
npm test                 # 构建 host + client 测试产物并运行全套测试（含外部 bundle fixture）
npm run verify:pack      # 打包入口/依赖/文件清单检查（含 ./contract 导出）
npm run verify:mutants   # 变异守护；要求 skipped=0 / unguarded=0
```
