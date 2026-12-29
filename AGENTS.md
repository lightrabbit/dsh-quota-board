# dsh-quota-board 开发约定

本仓是 DeepSeek Harness（DSH）的额度面板插件：Host 半提供探测服务、JSON 路由、`query_model_quota` 只读工具与适配器公开契约（`./contract`），Client 半在会话面板展示额度。以 npm 包（`dsh-quota-board`，公开 registry）与 GitHub 源码两种方式分发，npm 包内置预构建 `dist/`。

**脱敏红线（同对外发布插件标准）**：任何入库文件（含本文件、注释、测试 fixture、文档、提交信息）不得出现特定机器的环境信息——家目录绝对路径、内网 IP、内网域名、机器名、真实 profile 名、用户名等。示例一律用占位符：`$DSH_HOME`、`127.0.0.1:3080`、`example.com`、`provider-x`。本机专属信息写在不入库的 `AGENTS.local.md`（已加入 `.gitignore`，DSH 会自动一并加载）。

细节按渐进式披露查阅，不在本文件重复搬运：功能与命名备注见 `README.md`，当前实现细节见 `docs/DETAIL.md`，早期设计基线（历史演进记录）见 `docs/DESIGN.md`（冲突以 `DETAIL`/`ADAPTERS`/`README` 为准），适配器公开契约见 `docs/ADAPTERS.md`，npm 发布链与一次性配置见 `docs/RELEASING.md`，生成外部适配器的固定流程见 `skills/quota-adapter-authoring/SKILL.md`。模块级专属约定可放对应目录的 `AGENTS.md`。

## 提交信息

- 允许在任务需要时直接本地 `commit`（前提：`npm run verify` 通过）；**未经用户单独明确要求，禁止 `git push`**，也禁止修改已推送历史或 `git commit --amend`。
- **所有提交必须 SSH 签名**：保持 `commit.gpgsign=true`、`gpg.format=ssh`；交付前用 `git log --show-signature` 检查。签名不可用（如 SSH agent 转发断开）时停下报告，禁止关闭签名或合入未签名提交。
- **必须用简体中文**：格式 `type(scope): 中文描述`，`type` 与 `scope` 保留英文，例如 `fix(tool): 修正无凭据时的错误提示`、`docs(agents): 补充开发约定`。
- 正文也用中文，可夹代码标识符、路径、协议字段原文；多行正文用 `-` 列表，写清「改了什么 / 为什么 / 怎么验证」，不只留一行标题。
- 只 `git add` 本次修改的**显式文件列表**（禁止 `git add -A` / `git add .`），提交前核对 `git status --short`，不裹挟他人或无关改动。
- 包已公开发布到 npm（`publishConfig.access: public`），正式发版走 `.github/workflows/release.yml`（签名 tag → `npm-publish` 环境人工审批 → `npm stage publish` 送入暂存区 → 维护者本人在 npm Staged Packages 手动选择并 2FA 批准上架），流程见 `docs/RELEASING.md`。日常正式发版用 `pnpm run release:prepare -- <版本>` 本地生成签名 release 提交与 tag，**禁止在开发机手工 `npm publish` 正式版**（初始建包手动首发除外）。
- **任何后续版本号变更（含运行 `release:prepare`）、`git push`、git tag 创建/推送，都必须先取得用户单独明确要求**；`release:prepare` 只在本地产出，严禁 agent 擅自推送 tag 触发发布流水线或跳过审批。

## 语言与文案

- **注释全中文**：`src/`、`test/`、`scripts/` 及配置/模板中的解释性注释、JSDoc、`TODO`/`FIXME` 一律用简体中文，重点写「为什么、边界、约束」，不写逐行复述代码的废话。JSDoc 示例：
  ```ts
  /**
   * 按供应商路由读取一次额度并归一化为窗口列表。
   * @param routeId 供应商路由 id；找不到适配器时返回空列表。
   */
  ```
  `@param name 说明`（`name` 前不加 `-`），`@param` / `@returns` 等标签本身保留英文；不堆无信息量的 `@module` 标签（文件头中文块注释说明模块职责）。
- **保留英文白名单**：代码标识符（变量/函数用 camelCase，类型/类用 PascalCase）、协议与 JSON/wire 字段、HTTP header、环境变量名、稳定错误码 `code`、枚举值（如 `status`、`kind`）、locale key、CSS 变量/类名、工具名与参数名（`query_model_quota`、`include_pricing` 等）、专有名词（DSH、Cordis、HTTP、JSON、ETag、OAuth、`agent` 等——注意 **`agent` 保留英文不译「代理」**，避免与网络代理混淆）。
- **错误提示用简体中文**：插件自身抛出的 `Error.message`、HTTP 路由错误 `message`、工具错误文本、构建脚本输出与报错说明用中文。**稳定错误码保持英文**（短横线命名、只新增不改名，工具错误可沿用 `[<code>] <中文说明>` 前缀约定）；**上游供应商 API 返回的原始报错保留英文原文不翻译**，可用中文前缀包装，且必须经过现有脱敏函数（`src/core/redaction.ts` 的 `redactError` / `sanitizeError`）处理，不得带出凭据。
- **工具对模型文案用简体中文**：`query_model_quota` 的工具 `description`、各参数 `description`、`notes` 和 `renderToolText` 输出文本用中文；参数名、JSON 字段名、枚举值保持英文。改这些文本属于对外行为变更，必须同步更新 `test/` 中的相关断言。
- **文档与 UI 文案**：`README.md` 与 `docs/` 主语言为简体中文，README 顶部保留一段简短英文摘要引用块。UI 可见文案随 locale 走、双语同步改，勿只改一侧：面板与设置词条改 `src/client/messages.ts` 的 `zh` 与 `en`（英文 UI 标签用 sentence case，只大写首词与专有名词），插件管理页标题/描述改 `locale/zh.json` 与 `locale/en.json` 的 `meta.*`。

### 固定术语表（正文注释/文案统一译法，不夹英文普通词）

| 英文概念 | 中文译法 | 备注 |
|---|---|---|
| `provider` / `quota` / `balance` | 供应商 / 额度 / 余额 | 余额型无重置窗口；**`quota` 只译「额度」不译「配额」**（存储容量 `quota` 可译存储配额） |
| `credential` / `adapter` / `probe` | 凭据 / 适配器 / 探测 | 「探测」作动词或名词按语境 |
| `snapshot` / `projection` / `redaction` | 快照 / 投影 / 脱敏 | 与 `docs/ADAPTERS.md` 一致 |
| `window`（额度窗口）/ `reset` / `stale` | 窗口 / 重置 / 过期 | `stale data` 译「过期数据」，与 UI 对齐 |
| `pace` / `pace marker` / `pace budget` / `over pace` | 配速 / 配速线（或配速标记）/ 配速预算 / 超配速 | 与 README 和 UI 一致 |
| `used` / `remaining` / `full`（读数口径） | 用量（已用）/ 剩余 / 完整（口径） | `window exhausted` 译「窗口已用尽」 |
| `credits` / `pool` / `multiplier` / `pricing` | 积分 / 池（额度池、积分池）/ 倍率 / 价格 | `pricing` 指模型价格表时译「价格」 |
| `badge` / `throttle` / `debounce` / `fallback` | 徽标 / 节流 / 防抖 / 回退（兜底） | 不译「徽章」「退避」（`retry backoff` 才译退避） |
| `route`（供应商路由）/ `route group` / `rowGroup` | 路由 / 路由组 / `rowGroup`（字段名保留） | `routeIds` 译「路由 id 列表」 |
| `Host` / `Client`（DSH 两侧架构层） | `Host` 半 / `Client` 半（或宿主侧 / 客户端侧） | 同一段落内统一，不写成「主机端」 |
| `rate window` / `hot`（标红规则） | 限额窗口（或周期窗口）/ 标红 | 避免把限额窗口译成「费率窗口」与价格混淆；标红规则不译「热色」 |

拿不准的新术语先记录并询问维护者定夺，不自行发明译法。

## 排版与代码风格

- **排版基线（ESLint 强制）**：4 空格缩进、语句末尾分号、单引号，多行字面量带尾逗号。全仓代码已由 ESLint 统一格式化；所有提交前 `npm run lint` 必须零错误零警告（`--max-warnings=0`）。
- **翻译专项纪律（防无关大 diff）**：**注释/文案翻译专项只改注释文本与指定文案字面量**，不得改动缩进、分号、换行位置、import 顺序或任何代码 token。格式化修正一律由 `eslint --fix` 在**独立的格式化提交**中完成，不与注释或文案翻译混在同一提交。
- 规则集中在根目录 `eslint.config.mjs`（主流栈：ESLint 10 flat config + `@eslint/js` + `typescript-eslint` + `@stylistic/eslint-plugin` + `eslint-plugin-react-hooks`，全部规则为 `error` 且 `--max-warnings=0`）。新增豁免规则必须在配置旁写中文注释说明原因；关键红线：`no-explicit-any: error`、`ban-ts-comment: error`、`consistent-type-imports`（分离 `import type`）、禁空 `catch`、`curly: multi-line`、`eqeqeq`（`null` 除外），`src/client/` 开启 `react-hooks/rules-of-hooks` 与 `exhaustive-deps`。
- ESM 相对导入写 `.js` 后缀（`moduleResolution: NodeNext`）；纯类型导入用 `import type`（`verbatimModuleSyntax: true`）。
- 禁止新增 `any`、`as any`、`@ts-ignore`、`@ts-expect-error`；外部输入（HTTP body、上游 JSON、适配器返回）用 `unknown` 并在边界用类型守卫/解析器收窄。`as unknown as` 仅限框架 schema 类型加宽等确无更好办法的边界，且必须附中文注释说明理由。
- 禁止空 `catch {}`（确需忽略异常时写明中文原因并显式处理）。简洁至上，只动本次范围，不顺手重构、不删看不懂的注释。
- 运行时依赖保持最少；lint 工具链只放 `devDependencies`，不引入大型第三方规则预设包，不装会改写 `core.hooksPath` 的 husky 自动 hook（避免干扰并行会话提交）。

## 工程门禁与构建产物

- 包管理统一 **pnpm**（以 `packageManager` 与 `pnpm-lock.yaml` 为准）：安装依赖用 `pnpm install --frozen-lockfile`，**禁止 `npm install`**（会生成 `package-lock.json` 并改变 `node_modules` 布局）。运行脚本用 `pnpm run <script>` 或 `npm run <script>`（现有 scripts 内嵌的 `npm run` 可正常运行，统一到 pnpm 另行专项处理）。
- 只手改源码；`dist/`、`dist-test/` 是构建产物、不入库，**勿手改**（`verify:mutants` 脚本内部临时改写产物除外）。`package.json` 的 `files` / `exports` 与实际产物必须一致，由 `verify:pack` 把关。
- **Host 半**：`tsc` 直出 ESM 到 `dist/`（不打包，保留 `.js` import 说明符便于审计）。入口导出遵循 `apply(ctx, config)` + 可选 `inject` / `Config`，不与默认导出服务类混用。
- **Client 半**：`scripts/build-client.mjs` 用 esbuild 把 `src/client/main.tsx` 打成 `dist/client.js`：外层 `window.__ModuleLoader__.load` 壳由构建生成（写进源码会让 `require('react')` 落到 factory 外导致白屏），壳 `id` 必须等于包名；`react`、`react-dom`、`react/jsx-runtime`、`react-dom/client` 必须 external（不打包第二份 React）；产物必须 tmp + rename 原子写（Client HMR 每 500ms stat 产物，半截文件会被抓到）。
- 门禁命令（**串行执行**，禁止并发 build/test/mutants 互相清改 `dist/`）：
  - `npm run check`：仅 `tsc --noEmit` 类型检查。
  - `npm run lint` / `npm run lint:fix`：严格 ESLint 只读检查 / 自动修复（翻译专项子代理禁止运行 `lint:fix`）。
  - `npm test`：先 `build` + `build:test`（编译到 `dist-test/`）再 `node --test` 跑 `test/**/*.test.js`（示例集成测试已由 `test/external-bundle.test.js` 引入覆盖，勿在 script 里重复追加）。**测试跑的是编译产物**：只改 `src/` 不重新 build 直接 `node --test` 会测旧代码。
  - **打包边界红线**：`package.json` 的 `files` 只允许随包必需的运行产物与资源（`dist/`、`cordis.patch.yml`、`locale/`、`icon.svg`、`skills/`、`README.md`、`LICENSE` 等）；`scripts/check-pack.mjs` 明确禁止把 `src/`、`test/`、`docs/`、`scripts/` 打进 npm 包，**勿把 `docs/` 加进 `files`**。`README.md` 随包发布但包内不带 `docs/`、`examples/`、`AGENTS.md`，因此 README 中指向这些非随包资源的链接统一用 GitHub `blob/master` 绝对 URL，预览图用 `raw.githubusercontent.com` 绝对 URL，避免 npm 页面出现死链或裂图（`docs/README.en.md` 不随包发布，内部仍用仓库相对链接）。
  - `npm run verify`：`check` + `lint` + `test` + `verify:pack`，提交前必跑并全绿。
  - `npm run verify:mutants`：变异守护（改写产物验证测试能抓红，结束后自动重建恢复），必须串行独占运行；关键逻辑新增分支、文案变更涉及变异锚点或修复漏守缺陷时必须跑通。
- 新增或改变行为必须配测试。测试使用合成 fixture、注入 fake `fetch`（如 `withBuiltinRuntime`），离线测试不访问真实供应商接口、不读真实凭据或 `.env`。

## 生效方式与重启红线

- **构建后才生效**：`link:`（本地目录）安装是符号链接、不会自动构建，改完源码必须先 build。有 HMR 的 profile 下，用有管理权限的会话调 `plugin_manager`：对插件条目 `set_plugin`（`enabled: true`，即使原本已启用也会触发 profile recomposition，重载链接目录里已变更的文件）或 disable→enable。同 spec 重复 `install_bundle` 只返回 `already-installed`、不重载；被动 watcher 不 evict 插件源码模块，改 `cordis.patch.yml` 注释或 `dependencies` 只 reload 配置层。
- **热重载干净的前提**：所有定时器、监听器、HTTP 路由、工具/skill、适配器注册都放在 `ctx.effect`（或 `ctx.on`）里并正确返回清理函数；Client 工厂函数保持无副作用，slot 注册用公开 `ctx.slots` API。清理不干净会在重载后导致重复轮询、`duplicate route` 或残留工具。
- **行为探针验证**：热重载后用插件自身可观察行为验证（调工具看新字段/新文案、探 HTTP 路由、`cordis_inspect` 查注册），不只看 `plugin_manager` 返回值；disable 期间插件注册的工具/skill 应从会话能力消失。Client bundle 经 Client HMR 推给已打开页面；怀疑整页刷新拿到启动缓存旧产物 URL 时，以新行为探针核对。
- `package.json` 的 `exports` / `dsh.*` 等 manifest 字段只在进程启动扫描时读取，改动后需重启进程。
- **重启红线**：共享 DSH 进程（如 `dsh-web.service`）承载多个并发会话，重启会打断所有在跑回合。**agent 严禁自行重启或排定重启 DSH 进程**（`systemctl restart`、`busctl ... RestartUnit`、`systemd-run --on-active` 等一律禁止）。确需重启时只完成准备并报告用户（为什么必须重启、改了什么、影响面），由用户或指定协调者安排窗口执行。

## 契约稳定与安全边界

- **不可轻改的稳定标识**（见 `README.md`「命名备注」）：Loader id `quota-board`（`cordis.patch.yml` 的 `id`）；包名 `dsh-quota-board`（同时是 Client bundle module id）；HTTP 路由 `/api/dsh-quota-board/*`；数据目录 `$DSH_HOME/dsh-quota-board/`；已发出的 localStorage key（如 `dsh-quota-board.collapse.v1`）；工具名 `query_model_quota`。
- `src/contract/` 与 `./contract` 导出是外部适配器的公开契约：不限定适配器传输方式（HTTP/SDK/RPC 均可），本插件负责路由匹配、凭据解析、调度、取消、结果校验、脱敏、持久化与展示。改动须同步 `docs/ADAPTERS.md`、README、`test/adapter-contract.test.js` 与 `test/types/public-contract.ts`。
- **凭据卫生**：凭据只经 `ctx.credentials.resolve` 等宿主机制解析，值绝不进日志、快照、持久化文件、工具输出、文档或测试；SDK/HTTP 错误对象可能含请求 header 凭据，禁止直接打印整个错误对象（`test/credential-hygiene.test.js` 守护）。测试 key 用 `test-key-placeholder` 等明显假值。任务涉及凭据文件时，只按键名引用，禁止 cat/grep 打印值。
- **软依赖与优雅降级**：`inject` 不硬绑非必需服务（当前为 `[]`）；tools/skills/routes 各自按需挂载，其他服务用 `ctx.get` 后立即窄化类型（不把含 `any` 的返回值直接用下去）。可选连接器 `dsh-qwenwork-connect`、`dsh-codex-subscription` 缺席是正常降级，不影响其他供应商。
- **禁止实现方式**：全局 `uncaughtException` / `unhandledRejection` handler；未获专门授权的 `child_process` / shell 执行、远程代码加载、遥测上报；读写其他插件的私有 DOM 或修改原型进入宿主内部。
- **主题样式**：骨架表面、文字、描边与状态色用宿主 `--dsw-alias-*` 令牌和 `--dsw-radius-*` 圆角，跟随明暗主题；供应商品牌色 hex 只允许集中在 `src/client/provider-colors.ts`，不散落在组件中硬编码。

## 批量机械翻译协作流程（seppia 优先）

- 大批量注释或文案中文化外派给 `seppia/qwen4-35b-a3b`，**必须显式指定 `reasoning_effort: max`**（默认档是 `off`，不等于 max）。lead 不亲自做机械替换，负责定规则、裁术语、审 diff 与串行跑门禁。
- 固定顺序，不跳步：
  1. **建干净基线**：先提交当前工作区代码（含已通过的 `AGENTS.md`），确认 `git status` 干净、基线 `npm run verify` 绿。
  2. **只读疑难调查**：派 seppia 只读盘点待译范围，列出拿不准的术语、一词多义、应保留英文的边界词及 `file:line` 证据呈报 lead，**不直接改文件**。
  3. **lead 定术语表**：结合本文件「固定术语表」扩充拍板「英文 → 中文」对照表、保留英文清单、特殊句式与测试断言改法，写进翻译任务书。
  4. **seppia 分批翻译**：按写集小批量并行（写集互不重叠），子代理**禁任何 git 写操作、禁跑 build/test/verify/lint:fix**，只做编辑与只读自检。**防上下文溢出与自检死循环的三条硬规矩（实测教训）**：
     - **单代理小块**：每个 seppia 切片控制在 ≤35～40 个注释块（或 ≤3 个小文件）；遇到 >800 行的大文件（如 `panel-render.test.js`、`quota-service.ts`）不整读，由 lead 用 AST 预提取英文注释块精确行号坐标表写进任务书。
     - **小窗口读 + 自检最多 2 轮**：所有源码 `read` 必须带 `offset` 且 `limit ≤ 20`，禁止整文件反复 read；翻译完跑自检（AST 非注释逐字节比对 + 按行英文残留扫描），若未过**最多修 1 次再验第 2 轮，仍未过立即停手把报错原文交 lead 手工修**（实测多起 `CONTEXT_WINDOW_EXCEEDED` 都是翻译已做完却死在十几轮自检循环，或纯读代码阶段撑爆）。
     - **溢出与 503 处置**：`CONTEXT_WINDOW_EXCEEDED` 会话**禁止 `send_message` 续做**（上下文仍满会立刻再溢出），改派 fresh 代理并按 AST 坐标小窗口接手；seppia 服务返回 `HTTP 503` 属并发过载，立即降到 1～2 并发、不追加请求冲击，小尾巴可由 lead 直接精准收尾。
  5. **lead 验收**：亲自读 diff 确认改动只落在允许范围（纯注释批次：代码行与代码 token 零变化；文案批次：只动指定字符串与对应测试断言，不改逻辑）、术语统一、中文自然通顺、无残留英文普通词。lead 串行跑 `npm run verify`（文案批次必须带测试断言一起过）。变异抽查关键断言非空守护（防把断言改成恒真）。
  6. **不合格返工 / 合格即提交**：不通过时给出具体关键点清单（文件、行、错因、期望改法），用 `send_message` 续派原 seppia 修正；通过后按显式文件列表做一次干净签名提交，**每轮迭代都在干净 diff 基线上进行**。
