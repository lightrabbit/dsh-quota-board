---
name: quota-adapter-authoring
description: 为 dsh-quota-board 编写、生成或验证外部 Host-only 供应商额度/余额适配器插件：结合接口真实规格与参考实现，使用 init-adapter 生成独立 bundle 并用 verify-adapter 机械验证。
---

# 额度适配器生成（quota-adapter-authoring）

用通用 `init` 脚本在**独立新目录**生成骨架，再按供应商真实接口规格实现与测试，最后用 `verify` 做机械校验；全程不要修改已安装的宿主插件目录。

> 本 skill 随 `dsh-quota-board` 插件包一起分发（无论源码安装还是 npm/市场安装后都可直接使用），
> 只包含公共契约、生成骨架和校验脚本，不包含各供应商的现成接口配置。
> 生成目录里运行期代码只依赖公开契约 `dsh-quota-board/contract` 的类型与 `ctx.quotaAdapters` 服务。

## 固定流程（按顺序执行）

1. **弄清接口事实并收集参考资料**：梳理目标供应商额度/余额接口的 base URL、认证方式与请求头、
   额度/余额字段、周期与重置时间字段、典型错误响应。资料来源可以是供应商官方 API 文档、官方 SDK、
   接口响应样例，**也可以参考本插件包内 `dist/core/providers/` 中已有的内置适配器实现和
   `dist/contract/` 中的公开类型声明**（安装后的包里只有编译后的 `dist/`，没有源码目录）。
   参考已有代码时只借鉴请求/解析/错误处理写法，业务字段仍以目标供应商真实接口为准；**不凭空编造**
   接口地址、字段或数值，关键信息确实无法确认时再向用户提问。

2. **选输出目录**：`--target` 建议放在当前工作区下的新子目录（如 `./quota-adapters/<package-name>`）
   或用户指定的目录。要求目标不存在或是空目录；**不要放在 `node_modules` 或宿主插件安装目录内部**。
   本工具在非空目录会直接拒绝，不会覆盖你已有的代码。

3. **运行 init 生成骨架**：把下面 `<Base directory>` 替换为加载本 skill 时给出的资源目录（Base directory），
   尖括号参数替换为实际值（路径加双引号以兼容含空格的目录；无需 cd 进 skill 目录）：

   ```bash
   node "<Base directory>/scripts/init-adapter.mjs" \
     --target "<target>" \
     --package <package-name> \
     --adapter <adapter-id> \
     --display "<display-name>" \
     --route <route-id> \
     --env <ENV_NAME>
   ```

   如需共享账户多路由，追加一个或多个 `--route <另一条路由 id>` 和 `--rowGroup <组名>`
   （多个 `--route` 必须配 `--rowGroup`；单路由可省略）。`--route` 也支持英文逗号分隔。
   init 只接受 `--package/--adapter/--display/--route/--env/--rowGroup/--target`。

4. **实现适配逻辑与测试**：
   - 主要在生成目录的 `src/adapter.js` 中实现请求与解析（`ENDPOINT`、必要的请求头/方法/请求体、
     `read()` 与 `parseQuota()`），把接口真实数据映射为 `AdapterRead` 的 `quotas`
     （以及按需的 `badges`、`pricing`、`rateMultipliers`、`warnings` 等）；
     接口未提供的剩余量、重置时间或周期**留空不补造**，交给宿主投影处理；
   - 在 `test/fixture.test.mjs` 中按真实响应结构替换合成 fixture 与断言（保留真实 Cordis 注册、
     一次读取/一行输出、卸载注销、凭据零回显等核心检查，可按需增加解析分支用例）；
   - 如果接口需要特殊签名、OAuth 换 token、自定义传输或 SDK，**允许新增辅助模块或调整 `src/http.js`
     等骨架文件**，只要保持插件入口 `inject = ['quotaAdapters']` 与通过 `ctx.quotaAdapters.register`
     注册的契约不变；
   - 真实 key/token 绝不写进任何文件、日志或测试；测试统一使用合成假值并走假 fetch（离线测试不访问真实接口）。

5. **运行机械验证**：把 `<Base directory>` 与 `<target>` 换成实际路径后运行：

   ```bash
   node "<Base directory>/scripts/verify-adapter.mjs" --target "<target>"
   ```

   verify 会自动定位宿主插件包，依次检查：目标不在宿主插件目录内、必需文件齐全、`dsh.bundle.patch`
   清单合法、JS 语法、`--rowGroup` 等生成结构、凭据形态扫描（只报文件与行号、绝不打印命中的值）、
   直接用当前 Node 运行生成项目的测试（`node --test`，不依赖 `npm`、无需 `npm install`），以及
   测试前后宿主包的 `dist/` 与 `skills/` 未被修改。失败时按报错修改生成目录里的文件后重跑；不要修改 verify 脚本本身。

6. **汇报**：verify 通过后向用户报告生成目录、验证结果与主要文件。**不要**自动用 `plugin_manager`
   安装/启用，不重启宿主，不提交 git；把如何安装（如用户在插件管理页添加本地目录，或执行
   `dsh plugin --profile <profile> add <target>`）告知用户由其决定。

## 生成目录

```text
<target>/
  package.json          # Host-only manifest（无 dsh.client；dsh.bundle.patch 指向下项；peer 依赖范围随宿主版本生成）
  cordis.patch.yml      # Loader 插件行模板
  src/index.js          # Cordis 入口：inject quotaAdapters + register
  src/http.js           # 通用 JSON HTTP helper（超时/响应上限/零凭据日志，特殊传输可调整）
  src/adapter.js        # 主要适配逻辑：ENDPOINT + read/parse
  test/fixture.test.mjs # 生产注册测试（真实 Cordis + 宿主插件 + 假 fetch）
  README.md             # 生成说明与命令
```

## 共享账户多路由（rowGroup）

同一账户有多条路由时，用 `--route` 列全并设置 `--rowGroup`。宿主会按适配器
`match.routeIds` 的声明顺序把路由合并为**一次** `read(ctx)`、输出**一行**；读取路由和
行 id 取声明顺序第一条，显示名为 `displayName (id / id)`。适配器只需读一次，不要自己
按路由缓存或合并行；生成模板的测试会自动验证「只 read 一次、只产一行、卸载注销」。
没有 `--rowGroup` 时不要声明多路由。

## 参数速查

| 参数 | 说明 |
|---|---|
| `--target <dir>` | 必填；新的输出目录（不存在或空目录，不能位于宿主插件包目录内部） |
| `--package <name>` | 必填；生成的 npm 包名（如 `quota-adapter-<name>`） |
| `--adapter <id>` | 必填；`QuotaAdapter.id`，注册表内唯一 |
| `--display "<name>"` | 必填；供应商显示名 |
| `--route <id>` | 必填；一个路由 id，可重复或逗号分隔 |
| `--env <NAME>` | 可选；环境变量回落名，默认 `QUOTA_API_KEY` |
| `--rowGroup <group>` | 可选；共享账户行分组名；多个路由时必填 |

## 参考与帮助

- [公共契约与字段](references/contract.md)（周期/池、badges/table、rowGroup、凭据、投影）
- [验证与凭据零回显规则](references/testing.md)
- 需要参数帮助时运行 `node "<Base directory>/scripts/init-adapter.mjs" --help` 或
  `node "<Base directory>/scripts/verify-adapter.mjs" --help`。
