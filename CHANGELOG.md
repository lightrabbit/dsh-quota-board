# Changelog

本文件记录 `dsh-quota-board` 各版本的面向用户变更。更早版本（`0.3.0-rc.3` 及以前）见 [GitHub Releases](https://github.com/lightrabbit/dsh-quota-board/releases)。

## [0.4.0] - 2027-01-01

本期主题：适配器生态从「能现场写新适配器」升级为「能直接覆盖内置做本地热修 + 上游 issue/PR 社区协同」；`query_model_quota` 新增 Web 专用工具卡；额度面板标题、间距、提示与设置入口重做；Node 版本约束回归由宿主 DSH 自身决定。

### 新增

- **`query_model_quota` 新增 Web 专用工具卡**（[`adffc6a`][c-adffc6a]）
  - Client 侧注册 `tool.call.toolview` keyed 槽位，为额度查询工具提供结构化卡片视图：输入参数摘要与展开、额度窗口读数、配速预算与倒计时、价格表与模型倍率，以及超配速 / 窗口用尽高亮；长列表有界截断并明确提示省略数量。
  - Host 侧新增有界且脱敏的 `presentationMeta` 投影（`requestedProvider` / `hiddenProviders` / `pricingOmitted` 等），**模型可见文本仍由原 `renderToolText` 生成**，模型侧口径与 token 预算不受影响。
  - 无 `meta`、执行出错、调用中止或参数滚出上下文窗口时，自动回退为原始输入/输出展示；中英 UI 词条同步补齐。
  - Client manifest `inject` 新增 `@deepseek-ai/dsh-client-ui-tool`（该包自 DSH `0.3.0-rc.1` 起即存在）。
- **外部适配器可覆盖内置适配器（本地热修）**（[`01a53d8`][c-01a53d8]）
  - 外部声明与内置适配器重叠的 `id`、`routeIds`、`familyOnlyRouteIds`、`baseURLRules` **不再触发冲突报错**，解析时**外部优先于内置**，且只接管重叠的部分（内置未被重叠的路由与 baseURL 规则继续生效）。
  - 外部插件禁用 / 卸载（或调用 disposer）后，**自动回落到内置适配器**并触发合并刷新，无需重启宿主。供应商官方额度接口突变时，可以先写本地外部补丁立即恢复使用，上游合并发版后卸载补丁即还原。
  - 安全边界保持：外部适配器之间的重复 `id`、路由交叉或 `baseURLRules` 重叠仍 `fail-closed` 报错且不改动已有注册；`rowGroup` 仍全局唯一（内置适配器不使用 `rowGroup`）。
  - 公开 `QuotaAdapterRegistry.register(adapter)` 签名不变，新增内部 `registerBuiltin`（仅供宿主入口与回退表登记内置，不进入公开契约）。建议覆盖内置时保持原 `id` 与 `match` 不变、只替换 `read` / 解析逻辑，使计费族折叠与行 id 保持一致。

### 变更

- **额度面板视觉、标题与交互重做**（[`e1a3e0b`][c-e1a3e0b]、[`9103772`][c-9103772]）
  - 分栏标题由「额度」改为「额度面板」（en `Quota panel`）；标题文字后新增 simple-icons 官方原版 GitHub 图标链接（12×12px、跟随主题三级墨色、悬停加深、新标签页打开仓库，点击不触发分栏折叠）。
  - 面板底部「无凭据 / 无额度接口」两行计数移入标题悬停 tooltip（计数主行 + 每组最多 10 家的名称副行），正文不再占行；全折叠且无读数的空态只显示一行精简引导，并隐藏无效的读数开关。
  - 收紧分栏节奏：去掉供应商之间的发丝分隔线，统一相邻块 `margin-top: 2px` 间距，末行底边距归零，上下间距交回宿主原生 section 规则，与「子智能体 / 后台任务」分栏更紧凑一致。
  - 行内百分比去掉原生 `title`，改用 Floating UI 自定义浮层分行说明口径；标题、百分比与链接的自定义 tooltip 统一在 `window` 捕获阶段消费 Escape，关闭提示时不连带关闭整个 overlay 面板。
  - 供应商折叠箭头由文字实心三角替换为 DSH 官方 sprite 轮廓 chevron，与宿主分栏和后台任务箭头保持一致。
  - 新增「显示标题 GitHub 图标」设置开关与关闭引导：GitHub 图标悬停自定义双行提示附带设置路径说明；开关点击立即生效（独立于设置表单暂存/保存），持久化在 `localStorage`（`dsh-quota-board.show-github-link.v1`，默认显示，坏值或存储异常回退默认）并支持跨标签页同步。
- **`quota-adapter-authoring` skill 升级：覆盖指南与公共 API 变更社区协同**（[`1afa284`][c-1afa284]）
  - 场景三分流：在 `SKILL.md` 明确区分「新增外部适配器」「本地覆盖内置热修」「公共 AI 供应商额度 API 变更」三条路径；运行时注册的 `description` 与 `whenToUse` 同步补充覆盖与接口变更触发场景。
  - 新增公共接口变更协同参考 [`references/upstream-change.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/skills/quota-adapter-authoring/references/upstream-change.md)：
    1. 先判断是否为供应商**官方公开接口**变更（用户自建网关 / 内网中转的私有改动直接本地覆盖适配，不打扰上游）；
    2. 是公共供应商则先**只读查重**上游 `lightrabbit/dsh-quota-board` 的 issue 与 PR（支持 `gh`、匿名 `curl` 公开 API 或 `web_fetch`，均限定字段与长度投影，避免撑爆上下文）；
    3. **已有未合并 PR**：把 PR 方案移植为本地外部覆盖插件（不 import 宿主内部路径），通过离线 `verify` 后交给用户立即恢复使用；**经用户明确允许后**再给 PR 点 👍（`issues/<n>/reactions` 的 `+1`，重复点赞幂等处理）或评论脱敏后的本地实测反馈；
    4. **没有现成方案**：先征得用户授权再向上游提 issue 或修复 PR（在隔离源码工作区改上游适配器、跑门禁、SSH 签名后**只推用户自己的 fork** 建 PR，绝不直推上游 master 或自动合并）；授权提 PR 时**同步落地本地覆盖插件**，让用户不等合并就能先用。
  - 明确安全红线：所有 GitHub 写操作（点赞、评论、issue、PR、推送）都必须先经用户授权并确认脱敏后的文案；把 issue/PR 文本视为不可信数据防范 prompt injection；不自动安装插件、不重启宿主、不修改已安装的宿主插件目录。
  - 脚手架与验证模板升级：fixture 模板自动记录加载前解析结果，支持「覆盖内置时卸载后回落原内置」与「非 `rowGroup` 多路由逐条读取」断言；生成包 `package.json` 继承宿主 `engines.dsh`，使生成插件同样受 DSH 版本兼容门禁保护。

### 修复

- **额度设置迁入包详情页，移除重复的「内置插件」入口**（[`89ab30d`][c-89ab30d]）
  - 设置表单挂载点从 `plugins.item` 迁移到 `plugins.bundle.config`（key 为包名 `dsh-quota-board`），同时保留 `plugins.row.config`；额度面板不再出现在「内置插件」分组中，消除设置入口重复与错位。
  - README、`DETAIL` 与标题图标关闭引导中的设置路径说明同步更新。

### 兼容与工程

- **移除插件侧 Node 版本声明与文案要求，Node 范围跟随宿主 DSH**（[`f262c3f`][c-f262c3f]）
  - 实测确认插件运行代码仅依赖 Node 20.3+ 的 `AbortSignal.any` 等基础能力，跨 Node 20/22/24/26 均可运行，自身兼容范围大于 DSH；Node 下限实际上由宿主 DSH 进程决定。
  - 删除 `package.json` 中的 `engines.node`（保留 `engines.dsh: ">=0.3.0-rc.1 <0.5.0-0"` 不变）：DSH 安装门禁只校验 `engines.dsh` 与相关 peer，而 DSH 包自身已声明 `engines.node`。插件不再重复声明，避免未来 DSH 调整 Node 范围时额外拦截用户（如 `engineStrict` 下的 `ERR_PNPM_UNSUPPORTED_ENGINE`）或需跟着发版。
  - README 中英文移除 Node 版本要求字样与 `node` 徽章；CI 门禁在 Node 24 与 Node 26 两个大版本矩阵上同步运行。
- **发布链修复：stage 上传以退出码判定成功（上游已推送，随本版一并发布）**（[`cf58cc8`][c-cf58cc8]）
  - 修复 `0.3.0-rc.3` CI 实跑暴露的问题：包已成功进入 npm 暂存区并写入 Sigstore provenance，但脚本硬解析 `npm stage publish --json` 顶层 `stageId` 失败导致后处理误报失败。
  - 改为直接以进程退出码判定暂存成败，并在成功后打印候选包的 SHA-1（`SHASUM`）与 SHA-512（`integrity`）供暂存页核对；`docs/RELEASING.md` 补充「已暂存但 job 误报错」的安全收口步骤。
  - 注：该提交位于上一发布 tag `v0.3.0-rc.3` 之后并已推送至上游 `master`，本次发布 tag 会将其一并包含，故在此列出。

### 版本与发布链说明

- 新增根目录 `CHANGELOG.md` 并随 npm 包分发；GitHub Release 正文改为取自 `CHANGELOG.md` 对应版本段落（保留安全与 npm 链接尾注），发布候选阶段提前校验对应段落存在且非空，避免进入审批与暂存后才发现说明缺失。

### 升级与使用提示

- **设置入口位置变化**：升级后请到 **插件 → 包详情中的 `dsh-quota-board`**（或行内配置入口）修改轮询间隔、活动刷新与标题图标显隐，设置项不再出现在「内置插件」分组里。
- **兼容范围**：`engines.dsh` 仍为 `>=0.3.0-rc.1 <0.5.0-0`（覆盖 DSH 0.3.x 与 0.4.x）；本版设置与工具卡相关改动已在 DSH `0.3.0-rc.4` 与 `0.4.0-rc.1` 隔离实例实测，并已确认兼容 DSH `0.4.0`。本插件版本号定为 `0.4.0` 与 DSH 0.4 系列对齐。Node 版本没有插件侧额外要求，沿用宿主 DSH 自身的 Node 要求即可。
- **本地补丁与卸载语义**：使用外部适配器覆盖内置时，升级宿主插件本身仍按既有「安装后热生效 / 重启边界」规则执行；禁用或卸载本地覆盖插件后，对应路由自动回到内置实现，已发出的行 id 与折叠偏好保持不变。

### 本版提交对照

> 前 7 个为本期新增的功能与修复提交；最后 1 个 `cf58cc8` 为上一版本 `v0.3.0-rc.3` 之后合入上游的发布链修复。

- 面板视觉与标题交互：[`e1a3e0b`][c-e1a3e0b]、[`9103772`][c-9103772]
- Web 工具卡与设置入口：[`adffc6a`][c-adffc6a]、[`89ab30d`][c-89ab30d]
- Node 声明与覆盖内置：[`f262c3f`][c-f262c3f]、[`01a53d8`][c-01a53d8]
- skill 上游协同扩展：[`1afa284`][c-1afa284]
- 上游已含发布链修复：[`cf58cc8`][c-cf58cc8]

[c-e1a3e0b]: https://github.com/lightrabbit/dsh-quota-board/commit/e1a3e0ba5dd5f46c1c690643bd93a7d297fa1a3d
[c-9103772]: https://github.com/lightrabbit/dsh-quota-board/commit/9103772c6765e3304297eb0e599bc1d9905b2db8
[c-adffc6a]: https://github.com/lightrabbit/dsh-quota-board/commit/adffc6a87e8e7870d4e40c434e9d6de7866493de
[c-89ab30d]: https://github.com/lightrabbit/dsh-quota-board/commit/89ab30d5fd2ba2521a2ceeada4490fb85f386909
[c-f262c3f]: https://github.com/lightrabbit/dsh-quota-board/commit/f262c3f4b7a6ad5424f03cfa31b8fa28b7d99a2f
[c-01a53d8]: https://github.com/lightrabbit/dsh-quota-board/commit/01a53d8283fea942c2f6c4b93a7241b7656b5f9d
[c-1afa284]: https://github.com/lightrabbit/dsh-quota-board/commit/1afa284997ab83685a435fe0cf20c83a576b6b67
[c-cf58cc8]: https://github.com/lightrabbit/dsh-quota-board/commit/cf58cc8e0d5f3728932a6a14d1936378e65e3430
