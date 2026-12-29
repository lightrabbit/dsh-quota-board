# dsh-quota-board 外部 Host-only 适配器 bundle 示例

> **默认不安装。** 这是一个模板/示例，用来展示 agent 或第三方如何生成一个
> **Host-only** 的 DSH 插件，并通过 `ctx.quotaAdapters` 注册自己的供应商适配器。
> 本示例使用合成供应商 `Acme LLM`（路由 `acme-llm`），不与内置适配器冲突。

## 文件

| 文件 | 作用 |
|---|---|
| `package.json` | Host-only bundle 清单：`main` 指向 `src/index.js`，`dsh.bundle.patch` 指向 `cordis.patch.yml`，不声明 `dsh.client` |
| `cordis.patch.yml` | Loader patch 模板：插入一条 `id: example-quota-adapter` 的插件行（本仓不自动安装/应用） |
| `src/index.js` | 插件注册代码：声明 `inject = ['quotaAdapters']`，在 `apply(ctx)` 中调用 `ctx.quotaAdapters.register(adapter)`，并实现一个调用 `fetch` 的 `read(ctx)` |
| `test/fixture.test.mjs` | 生产构造 fixture：真实 Cordis `Context` + 真实 `dsh-quota-board` 根插件 + 本示例插件 + 假 `fetch`，断言行展示与卸载注销 |

## 契约使用方法（中文）

1. 先安装并启用提供 `quotaAdapters` 服务的 `dsh-quota-board`。本示例只依赖该服务，
   不读取 `dsh-quota-board` 私有模块；公共类型从 `dsh-quota-board/contract` 导入：

   ```ts
   import type {
     QuotaAdapter,
     AdapterRead,
     AdapterReadContext,
   } from 'dsh-quota-board/contract'
   ```

   注意：`dsh-quota-board` 包根只重导出公开**类型**；`ProviderBadge` 的文本与
   tooltip 是纯文本，不允许 HTML、样式或组件，也没有 UI DSL。

2. 在插件中声明 `inject: ['quotaAdapters']`，并实现 `QuotaAdapter`：

   - `apiVersion: 1`、稳定的 `id`、人类可读的 `displayName`；
   - `match.routeIds` / `familyOnlyRouteIds` / `baseURLRules` 决定路由归属；
     `baseURLRules` 只做可信 HTTPS baseURL 匹配，**不是**网络白名单或沙箱；
   - 可选的 `credential: { envFallback, allowOAuth }`；
   - `read(ctx)` 接收 `ctx.route`、`ctx.credential` 与 `ctx.signal`。适配器是受信任
     代码，可以自由使用 GET/POST/GraphQL/SDK/RPC，但必须遵循 `ctx.signal`、不得
     自起常驻轮询、不得在没有供应商事实时补造 `remaining`/`resetAtMs`/`periodMs`。

3. `read(ctx)` 返回 `AdapterRead`：

   - `quotas`: `PeriodicQuota`（`kind: 'periodic'`，可带 `periodMs`/`resetAtMs`/
     `windowStartMs`）或 `PoolQuota`（`kind: 'pool'`，无重置）；金额/积分只是
     `unit` 不同；
   - 可选 `pricing`（每 1M token 单价）、`rateMultipliers`（无量纲计费倍率，不能
     放入 pricing）、`badges`（`{id,text,tooltip?}` 紧凑行内徽标）、`warnings`
     （非致命诊断，不得含凭据）。

   quota-board 会在进入快照前做白名单重建、长度限制、凭据脱敏；`periodMs`
   投影为 `windowLengthMs`、`unit` 投影为 `currency`，`used/limit` 推导百分比，
   `resetAtMs - periodMs` 推导估算起点（`startIsEstimate: true`）。

4. `apply(ctx)` 中调用 `ctx.quotaAdapters.register(adapter)`。服务返回幂等 disposer，
   并把它绑定到当前插件 fiber：本插件卸载时适配器自动从下一轮探测中移除。重复
   adapter `id`、重复/冲突路由声明、重叠的 `baseURLRules` 或结构非法都会
   fail-closed 抛错，不会覆盖既有注册。

```js
export const name = 'quota-board-example-adapter'
export const inject = ['quotaAdapters']
export function apply(ctx) {
  ctx.quotaAdapters.register({
    apiVersion: 1,
    id: 'acme-llm-example',
    displayName: 'Acme LLM (example)',
    match: { routeIds: ['acme-llm'] },
    async read(ctx) {
      // 受信任适配器：传输自由；响应解析成 quotas / pricing / rateMultipliers / badges / warnings。
      // 省略 ctx.signal 的 fetch 是错误示例；真实实现必须传递 signal。
      return { quotas: [{ id: 'balance', label: 'balance', kind: 'pool', remaining: 80, unit: 'credits' }] }
    },
  })
}
```

## 测试

在仓库根目录可运行：

```bash
node --test examples/host-only-adapter-bundle/test/fixture.test.mjs
```

fixture 会真实构造 Cordis `Context`，加载本仓 `dist/index.js`（`enabled: false`，
仅提供服务与内置注册），再加载本示例插件；用假 `fetch` 返回 Acme fixture，
驱动 `QuotaService.refresh` 断言 `ProviderQuota` 行出现、badge/warning 挂载，
最后卸载示例插件 fiber 断言下一轮该路由回到 `no-api`。

## 部署到真实 Host（模板说明，不自动执行）

1. 将该目录（或按它生成的插件）按 DSH 插件方式打包/安装到目标 profile；
2. 确认 `cordis.patch.yml` 的 Loader 行被应用（本示例默认不应用、未安装）；
3. 在 Host 的 LLM 路由中配置对应供应商路由 `acme-llm`（或自定义路由 baseURL
   命中 `https://api.acme.example`），设置 `ACME_API_KEY` 或对应凭据记录；
4. 重载插件后，下一轮轮询会通过 `ctx.quotaAdapters` 看到该适配器。

本仓只提供模板与 fixture 证明，不修改任何 profile、不安装示例、不联网探测真实
凭据。
