---
name: quota-adapter-authoring
description: 为 dsh-quota-board 编写、生成、覆盖或验证外部 Host-only 供应商额度适配器插件；当公共供应商额度 API 变更时检索上游 issue/PR 复用方案做本地覆盖补丁，并在用户授权下协同上游反馈与修复。
---

# 额度适配器生成与覆盖（quota-adapter-authoring）

用通用 `init` 脚本在**独立新目录**生成 Host-only 骨架，按真实接口规格实现与测试，最后用 `verify` 机械校验；
全程**不要修改已安装的宿主插件目录**，也不把宿主内部 `dist/` 文件路径写进生成插件的运行时 import。

> 本 skill 随 `dsh-quota-board` 插件包分发（源码安装或 npm/市场安装后均可用），内置公开契约说明、
> 骨架模板与校验脚本，也可参考包内 `dist/core/providers/` 与 `dist/contract/` 编译产物学习接口处理写法。
> 生成目录的运行时代码只依赖公开契约 `dsh-quota-board/contract`（仅类型）与 `ctx.quotaAdapters` 服务。

## 先分流：你处在哪种场景

1. **接入新供应商 / 自定义私有网关路由**：走下方「标准生成流程」，新增一个外部适配器。
2. **覆盖内置适配器（本地热修补丁）**：内置供应商接口变了，先用外部适配器接管其同名 `id`/路由。
3. **面向公众的 AI 供应商额度 API 变更（读数报错、字段结构突变）**：**不要一上来就闷头各写一套私有适配器**。
   先读并执行 [上游协同与本地热修流程](references/upstream-change.md)：
   - 先判断是否真是供应商**官方公开接口**变更（若是用户自建网关/内网中转的私有改动，直接走本地覆盖，不提上游）；
   - 是公共供应商 → 先查上游仓库 `lightrabbit/dsh-quota-board` 的 issue 和 PR（只读查询，无需授权）；
   - **已有未合并的相关 PR** → 把 PR 方案提炼成**本地外部覆盖插件**立即恢复使用；**经用户明确允许后**再给 PR
     点 👍 或在评论区反馈本地实测结果（未经用户允许绝不点赞或评论）；
   - **没有现成方案**（或只有 issue 没有 PR）→ 先问用户是否授权向该仓库提 **issue 或 PR**；用户授权提 PR 时，
     Agent 在隔离源码目录改上游适配器、跑门禁、推到用户 fork 提 PR，同时把同一修复做成**本地外部覆盖插件**
     让用户不等合并就能先用。所有细节命令与脱敏红线见 `references/upstream-change.md`。

## 覆盖内置适配器的规则（写代码前必知）

- 外部通过 `ctx.quotaAdapters.register(adapter)` 注册时：**外部之间**重复 `id`、路由交叉（`routeIds`/
  `familyOnlyRouteIds`）、重叠 `baseURLRules` 或结构非法都会 fail-closed 抛错，不改动已有注册；
  **外部与内置重叠则允许覆盖**：解析时**外部优先于内置**，且只接管重叠的声明（内置未被重叠的路由与
  baseURL 规则继续由内置处理）。
- 外部注销或外部插件 fiber 卸载后，索引自动回落到**原内置适配器**，无需重启宿主。
- `rowGroup` 始终**全局唯一**（与内置或其他外部重名都会抛错；内置适配器本身不使用 `rowGroup`）。
- **覆盖内置的最佳实践**：保持内置的 `id`、`match`（含 `baseURLRules`、`familyOnlyRouteIds`）与
  `credential`（`envFallback`、`allowOAuth`）不变，只替换 `read` 与响应解析逻辑。这样行 id、计费族折叠
  和凭据解析与原内置一致；上游合并发版后用户卸载本地补丁插件即无缝回到新版内置实现。
- 多路由但无 `rowGroup` 的内置适配器：`init` 对多个 `--route` 强制要求 `--rowGroup`，**不要**为绕过它而
  编造 `rowGroup`；可先用一条主 `--route` 生成骨架，再直接把 `src/adapter.js` 的 `ROUTE_IDS` 与 `match`
  改为内置完整声明（生成测试模板会自动按 `ROW_GROUP` 是否为空适配断言）。

## 标准生成流程（新适配器与覆盖补丁通用）

1. **弄清接口事实并收集参考资料**：梳理目标额度接口的 base URL、认证方式与请求头、请求方法/body、
   额度字段、周期与重置时间字段、典型错误响应。资料来源可以是官方 API 文档、官方 SDK、脱敏响应样例、
   可信上游 PR diff，**也可以参考本插件包内 `dist/core/providers/` 中已有的内置适配器实现和
   `dist/contract/` 中的公开类型声明**（安装后的包里只有编译后的 `dist/`，没有源码目录）。
   覆盖内置时先读对应 `dist/core/providers/*.js`（工厂函数组装参数见 `dist/host/builtin-adapters.js`）
   记下原 `id`/`match`/`credential`；业务字段仍以目标接口真实响应为准，**不凭空编造**地址、字段或数值，
   关键信息确实无法确认时再向用户提问。

2. **选输出目录**：`--target` 放在当前工作区的新子目录（如 `./quota-adapters/<package-name>`）或用户指定目录，
   要求不存在或是空目录；不要放在 `node_modules` 或宿主插件安装目录内部。工具在非空目录直接拒绝。

3. **运行 init 生成骨架**：把 `<Base directory>` 替换为加载本 skill 时给出的资源目录（Base directory），
   尖括号参数替换为实际值（路径加双引号；无需 cd 进 skill 目录）：

   ```bash
   node "<Base directory>/scripts/init-adapter.mjs" \
     --target "<target>" \
     --package <package-name> \
     --adapter <adapter-id> \
     --display "<display-name>" \
     --route <route-id> \
     --env <ENV_NAME>
   ```

   共享账户多路由（确实希望一次 read 合并成一行时）追加多个 `--route` 和 `--rowGroup <组名>`；
   `--route` 支持英文逗号分隔。init 只接受 `--package/--adapter/--display/--route/--env/--rowGroup/--target`。

4. **实现适配逻辑与测试**：
   - 主要在 `src/adapter.js` 实现 `ENDPOINT`（或请求函数）、`read()` 与 `parseQuota()`，把真实数据映射为
     `AdapterRead.quotas`（及按需 `badges`、`pricing`、`rateMultipliers`、`warnings`）；接口未给的
     `remaining`、`resetAtMs`、`periodMs` **留空不补造**，交给宿主投影；
   - 覆盖内置时把 `match`、`credential`、`ROW_GROUP` 等元数据对齐到被覆盖内置（见上节最佳实践）；
   - 在 `test/fixture.test.mjs` 中按真实响应结构替换合成 fixture 与数值断言。模板测试保留并通过这些核心检查：
     真实 Cordis 注册、外部生效期间目标路由解析到本外部适配器、一次读取/一行（`rowGroup`）或每路由一次读取
     （无 `rowGroup`）、卸载后每条路由回落到加载前解析（覆盖内置回落内置、原本无适配器的回 `no-api`）、
     凭据零回显；
   - 需要特殊签名、OAuth 换 token、自定义传输或 SDK 时，允许新增辅助模块或调整 `src/http.js`，保持入口
     `inject = ['quotaAdapters']` 与 `ctx.quotaAdapters.register` 不变；
   - 真实 key/token 绝不写进任何文件、日志或测试；测试统一用合成假值与假 fetch（离线不访问真实接口）。
     注意 verify 会扫描硬编码凭据形态（含注释与 README），从 PR 或真实响应复制内容时先脱敏。

5. **运行机械验证**：

   ```bash
   node "<Base directory>/scripts/verify-adapter.mjs" --target "<target>"
   ```

   verify 自动定位宿主插件包，依次检查：目标不在宿主包目录内、必需文件齐全、`dsh.bundle.patch` 清单合法、
   JS 语法、凭据形态扫描（只报文件行号不回显值）、直接用当前 Node 运行生成项目测试（`node --test`，
   不依赖 `npm install`）、测试前后宿主包 `dist/` 与 `skills/` 哈希未变。失败时修改生成目录里的文件后重跑；
   不要修改 verify 脚本本身绕过检查。

6. **汇报**：verify 通过后向用户报告生成目录、验证结果、是「新增」还是「覆盖哪个内置适配器」，以及卸载后
   行为（覆盖补丁卸载即恢复原内置）。**不要**自动用 `plugin_manager` 安装/启用，不重启宿主，不提交 git；
   把安装方式告知用户由其决定（插件管理页添加本地目录，或 `dsh plugin --profile <profile> add <target>`）。

## 生成目录

```text
<target>/
  package.json          # Host-only manifest（无 dsh.client；dsh.bundle.patch 指向下项；peer 依赖范围随宿主版本生成）
  cordis.patch.yml      # Loader 插件行模板
  src/index.js          # Cordis 入口：inject quotaAdapters + register
  src/http.js           # 通用 JSON HTTP helper（超时/响应上限/零凭据日志，特殊传输可调整）
  src/adapter.js        # 主要适配逻辑：ENDPOINT + read/parse + match/credential 元数据
  test/fixture.test.mjs # 生产注册测试（真实 Cordis + 宿主插件 + 假 fetch，兼容覆盖内置回落断言）
  README.md             # 生成说明与命令
```

## 参数速查

| 参数 | 说明 |
|---|---|
| `--target <dir>` | 必填；新的输出目录（不存在或空目录，不能位于宿主插件包目录内部） |
| `--package <name>` | 必填；生成的 npm 包名（如 `quota-adapter-<name>`） |
| `--adapter <id>` | 必填；`QuotaAdapter.id`（外部之间唯一；覆盖内置时与内置 `id` 保持一致） |
| `--display "<name>"` | 必填；供应商显示名 |
| `--route <id>` | 必填；一个路由 id，可重复或逗号分隔（无 `rowGroup` 的内置多路由按上节先单路由再改 `match`） |
| `--env <NAME>` | 可选；环境变量回落名，默认 `QUOTA_API_KEY` |
| `--rowGroup <group>` | 可选；共享账户行分组名；仅共享账户合并场景使用，init 下多个路由时必填 |

## 参考与帮助

- [上游 API 变更协同与本地热修流程](references/upstream-change.md)（公共供应商判断、issue/PR 查重、复用未合并 PR、授权点赞/评论/提 issue 或 PR）
- [公共契约与字段](references/contract.md)（覆盖优先级、周期/池、badges/table、rowGroup、凭据、投影）
- [验证与凭据零回显规则](references/testing.md)
- 需要参数帮助时运行 `node "<Base directory>/scripts/init-adapter.mjs" --help` 或
  `node "<Base directory>/scripts/verify-adapter.mjs" --help`。
