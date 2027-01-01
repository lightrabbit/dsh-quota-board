# Quota Board · 额度面板

**所有模型供应商的额度，一块面板看清——别人只告诉你「用了多少」，它还告诉你「用得是快是慢」。**

[![npm](https://img.shields.io/npm/v/dsh-quota-board)](https://www.npmjs.com/package/dsh-quota-board)
[![license](https://img.shields.io/npm/l/dsh-quota-board)](https://github.com/lightrabbit/dsh-quota-board/blob/master/LICENSE)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20%3C0.5.0--0-blueviolet.svg)](https://github.com/lightrabbit/dsh-quota-board/blob/master/package.json)
[![GitHub stars](https://img.shields.io/github/stars/lightrabbit/dsh-quota-board?style=social)](https://github.com/lightrabbit/dsh-quota-board)

**简体中文** · [English](https://github.com/lightrabbit/dsh-quota-board/blob/master/docs/README.en.md)

> **English summary** — An all-provider quota and pace board for DeepSeek Harness. It adds a native **Quota** section to the Session panel with one bar per quota window and a **pace line** showing whether you are burning quota faster than time. Includes a read-only **`query_model_quota`** agent tool (pace budget, reset countdown, model pricing & multipliers, progressive disclosure), **15 built-in adapters** plus a public **`quotaAdapters`** Cordis contract, and a bundled **`quota-adapter-authoring`** skill — like DSH itself, it lets agents write and plug in their own adapter plugins.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/lightrabbit/dsh-quota-board/master/docs/assets/panel-preview-dark.png">
  <img src="https://raw.githubusercontent.com/lightrabbit/dsh-quota-board/master/docs/assets/panel-preview-light.png" width="416" alt="额度面板预览：「额度面板」标题与 GitHub 入口，DeepSeek 余额收起摘要、Kimi Coding 月窗口超配速标红、MiniMax 折叠摘要与 GLM 额度窗口配速线">
</picture>

<p align="left"><sub>预览图由真实的 QuotaPanel 组件与官方设计令牌渲染（读数为合成演示数据）。进度条是用量，竖线是配速线：Kimi Coding 每月窗口用得比时间快（41.73% 已标红），5 小时与 GLM 窗口仍在安全节奏内；DeepSeek 为纯余额（收起行内联显示金额摘要），无凭据 / 无接口供应商收进标题悬停提示。</sub></p>

---

## 为什么装它？

1. **配速线：一眼看穿「照这个速度会不会提前撞墙」**
   大多数面板只告诉你「用了 68%」。Quota Board 多画一条**配速线**（窗口已过去的时间比例）：进度条填充冲过竖线就是**超配速**，插件立即**标红**提醒。除了默认的「用量 × 完整」视图，还能一键切换「用量 / 剩余 × 完整 / 配速」四种口径——配速口径直接按**配速预算**看余量，而不是干巴巴的总百分比。
2. **不只给人看，agent 自己也会算预算**
   内置只读工具 **`query_model_quota`**：模型能直接查询剩余额度、配速预算、距重置倒计时、模型单价与套餐倍率，自己决定「现在该不该放开跑大任务」。采用**渐进式披露**：默认概览不带价格表，不浪费模型上下文；需要哪家价格再点名展开。
3. **和 DSH 自身一样，agent 也能给它「写插件」**
   DSH 的魅力在于用插件扩展自己、让 agent 自己写插件；Quota Board 把同一套自举能力内置进了面板：开箱即有 **15 个内置适配器覆盖 11 个供应商家族**，遇到还没支持的新供应商，**不用提 issue 等作者更新**——开放的 **`quotaAdapters` 热插拔服务**、**`dsh-quota-board/contract` 公开类型契约**，加上随包内置的 **`quota-adapter-authoring` skill**（自带脚手架与离线 `verify` 机械验证），可以让当前会话的 agent **现场给这个插件写一个外部 Host-only 适配器插件**，离线测试验证通过后装进看板就能跑；外部适配器还能**直接覆盖内置适配器**（同路由/规则外部优先、卸载自动恢复内置），供应商官方额度 API 变更时 skill 还会引导 agent **先查上游 issue/PR 复用未合并方案做本地热修，再经你授权给 PR 点赞/反馈或提 issue/PR**，避免每个用户重复造轮子。生成的插件也是标准 Cordis 插件，卸载即自动注销、无残留（已在隔离实例中真机验证过生成插件热加载激活与热卸载）。
4. **对上游克制：为大规模安装设计**
   默认 **15 分钟固定低频兜底**（绝不按用量百分比自动加速），**只有正在调用某家模型时才加速刷新这一家**（60 秒节流 + 60 秒防抖，共享账户合并成一次读取）；前端只读宿主快照，走 **`ETag` 条件长轮询**，面板不动就不给上游发请求。单适配器默认 **45 秒看门狗**，一家卡住只标该行过期、保留上一轮正常数字，不拖垮整板。
5. **诚实不编造，凭据零落盘，原生融入宿主**
   余额型供应商（如积分池、账户余额）只显示金额，**不画假窗口、不编配速线**；没有额度接口的路由标为无接口，绝不塞 `0%` 假数据。凭据只在内存中经宿主凭据服务解析，快照与工具输出只存凭据**种类**，所有错误经多层脱敏。挂在官方 `conversation.session.panel.section` 槽位，不改宿主 DOM 属性/类名、不改原型，原生跟随明暗主题与中英文 locale。

### 和同类插件怎么选？

我们不试图取代所有工具——按你要解决的问题选（也可以同时装、互补使用）：

| 你关心什么 | **Quota Board（本插件）** | 历史费用账本类<br>（如 `dsh-cost-meter`） | 单供应商桌宠挂件类<br>（如 `dsh-whale-widget`） | 订阅账号接入类<br>（如 `dsh-plugin-subscriptions`） |
|---|---|---|---|---|
| 核心定位 | **实时额度与配速节奏**，人用 + agent 用 | 历史费用明细、趋势与热图 | DeepSeek 余额桌宠陪伴 | 多平台订阅登录与配额查看 |
| 配速线 / 超配速标红 / 配速预算 | ✅ **核心特色**（4 种口径切换） | ❌ 侧重历史账单 | ❌ | ❌ |
| agent 自助查询工具 | ✅ `query_model_quota`（价格渐进披露） | 未见内置 | ❌ | ❌ |
| agent 能给插件写适配器插件（自举扩展） | ✅ **主打**：`quotaAdapters` 热插拔 + `contract` + 内置创作/验证 skill | 封闭适配器模板为主 | 不需要 | 只覆盖其订阅渠道 |
| 历史费用曲线 / 日历热图 | ❌ **不做**（聚焦当下） | ✅ **强项** | 部分消耗明细 | ✅ |
| 超额主动推送告警 | ❌ 用面板标红表达，不轰炸 | ✅ 预算提醒 | ✅ 余额提醒 | 部分 |
| 多订阅账号切换 / OAuth 托管 | 不接管 OAuth 刷新（复用官方插件衔接） | 视插件而定 | — | ✅ **强项** |

---

## 30 秒安装

**环境要求**：DSH `>=0.3.0-rc.1 <0.5.0-0`（**兼容 DSH 0.3.0-rc.1 起的 0.3.x 系列与 0.4.x 系列**；`<0.5.0-0` 同时拦截未经验证的 `0.5.0` 预发布版）。

**1. 安装**（npm 包内置构建产物，无构建步骤）：

```bash
dsh plugin --profile web add dsh-quota-board
```

- **指定版本安装**：`dsh plugin --profile web add dsh-quota-board@<版本号>`（如预发布版本 `dsh-quota-board@0.3.0-rc.1`）。
- **插件商店 / 插件管理页安装**：也可以在 DSH 左侧 **插件** 面板里直接搜索 `dsh-quota-board`，点击安装并启用。
- **为什么不用自己编译**：发布到 npm 的 `dsh-quota-board` 包已经内置了编译好的 Host 与 Client 产物（`dist/`）、内置 `skills/` 适配器编写资源和多语言词条，安装时直接解包使用——你的机器上**不需要**准备 `pnpm` 构建链、TypeScript 或 esbuild，也不需要像源码安装那样批准 `prepare` 构建脚本。

**2. 让它生效并打开面板**：

- 在**支持 HMR** 的 profile 下，通过插件管理页启用或会话内 `plugin_manager` 安装会自动激活 bundle 并即时热加载（返回 `applied`）。
- 如果你的 profile 未启用 HMR，或安装结果提示需要重启（`restart-required`），请在宿主终端执行重启后再打开页面（例如 `systemctl restart dsh-web.service`；共享环境请由维护者安排重启窗口）。
- 生效后点击会话标题栏右侧的**会话面板**开关，在分栏里找到 **「额度」** 即可看到所有供应商的进度条与配速线。

**3. 升级到新版**：

发布新版本后，在插件管理页点击更新，或运行 `dsh plugin --profile web add dsh-quota-board@latest`（也可指定新版本号）。升级后按上面的生效规则加载新版本。

### 装完在哪看

- **额度面板**：点击会话标题栏右侧的**会话面板**开关，在分栏里找到 **「额度」**。
- **插件简介**：插件管理页 **我的**（DSH 0.3.x 为 **已安装**）列表里的 `dsh-quota-board` 卡片（显示「额度面板 / Quota Board」与新简介）。
- **插件配置**（两个入口任选）：
  1. 左侧边栏 **插件** → **我的**（DSH 0.3.x 为 **已安装**）→ 点 **「额度面板」** 包卡片 → **「设置」** 标签（DSH 0.3.x 在包详情页内直接展示设置表单）；
  2. 左侧边栏 **插件** → **我的** → 包卡片 `dsh-quota-board` → 行 `quota-board` → 详情页配置区。

设置表单挂在 `dsh-quota-board` 包自身详情页与 `quota-board` 行详情页，不再占用 `plugins.item`，所以不会作为「内置插件」出现在插件页的官方分组里。

---

## 面板怎么看、怎么用

每个「供应商 × 窗口」一行，行外观与原生「环境」分栏对齐：

```text
额度                         8 秒前更新   [用量] [完整] [刷新]
──────────────────────────────────────────────────────────
  [D] DeepSeek          谷            ▾
      5 小时    05:40 重置                68%
      ████████████████░░│░░░░░░░░░░░░    ← 填充超过竖线 = 超配速（标红）
      余额                                ¥66.78
  [K] Kimi Coding                     ▾
      5 小时    04:24 重置                41%
      ████████░░░░░░░░░░░│░░░░░░░░░░░    ← 填充在竖线左侧 = 节奏安全
```

- **进度条 vs 配速线**：填充代表该窗口已用比例；竖线代表窗口已过去的时间比例 `(now − 窗口起点) / (重置时刻 − 窗口起点)`。
- **超配速标红规则**：当已用比例 **≥ 100%（窗口已用尽）或已用比例跑在时间进度前面（超配速）** 时，进度条与读数标红。不是等 100% 才提醒——提前发现「用得太快」才是配速线的意义。
- **两组读数开关（共 4 种口径）**：
  - 第一个开关切换 **用量 ↔ 剩余**（看已花多少还是剩多少）；
  - 第二个开关切换 **完整 ↔ 配速**（完整 = 原始额度比例并画配速线；配速 = 按配速预算视角展示读数，此视图不画配速线，悬停可看配速预算剩余/已花明细）。
- **重置时间切换**：点窗口上的重置时间文字，可在「绝对日期时间」与「相对倒计时」之间切换。
- **折叠与徽标**：点供应商标题行折叠/展开，折叠后标题行直接显示关键窗口的读数摘要；折叠状态记忆在本地。`峰` / `谷` 等价格时段徽标悬停或键盘聚焦会弹出说明浮层（部分供应商附带模型价格小表格）。
- **余额型与特殊行**：余额、积分池只显示金额（如 `¥66.78`、`5,488.81 积分`），不画进度条和配速线；上游未给出窗口长度时即使知道重置时刻也不画估算配速线（宁缺勿错）。
- **估算起点**：若供应商只给重置时刻与周期长度，插件按 `重置时刻 − 窗口长度` 推导起点，并在内部数据标记 `startIsEstimate: true`，绝不冒充上游精确起点。
- **百分比精度**：Kimi 月窗口最多保留 2 位小数，5h/周窗口最多 1 位小数，末尾多余的 `0` 自动去掉（`12.80%` → `12.8%`）；展开行、折叠摘要与提示用同一格式化器。

---

## 给 agent 用的 `query_model_quota` 工具

工具是**只读**的，读取宿主当前快照（`refresh: true` 才先触发一轮实时探测）：

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `provider` | string | — | 供应商 id 或显示名（如 `kimi-coding`、`openai-codex`、`qwenwork`）。省略时查询全部供应商 |
| `refresh` | boolean | `false` | 是否先触发一轮实时探测再回答；默认只读当前快照 |
| `include_unconfigured` | boolean | `false` | 是否额外列出无凭据或无额度接口的占位行；显式指定 `provider` 时该供应商始终返回 |
| `include_pricing` | boolean | `false` | 是否展开模型价格（每百万 token）与计费倍率；配合 `provider` 查看单家完整价格表 |

以下是真实 `renderToolText` 渲染出的文本（合成演示快照，非真实账户数据）。

无参数查询概览（`{}`）：

```text
模型额度看板 — 共 2 个供应商，生成时间 2026-12-28 18:45Z
- deepseek-official (DeepSeek) [ok, api-key, 谷]
    徽标 valley（谷）：当前处于谷时优惠时段
    5h  已用 62%  剩余 38  重置时间 2026-12-28 20:57Z  配速 56%（超配速）  配速预算剩余 0%  距重置 2 小时 12 分钟
- kimi-coding (Kimi Coding) [ok, oauth]
    每周  已用 35%  重置时间 2027-01-01 18:45Z  配速 42.9%  配速预算剩余 18.3%  距重置 4 天
备注：有模型价格与倍率数据可展开，传 include_pricing:true 查看
```

指定供应商并展开价格（`{ provider: "deepseek-official", include_pricing: true }`）：

```text
模型额度看板 — 共 1 个供应商，生成时间 2026-12-28 18:45Z
- deepseek-official (DeepSeek) [ok, api-key, 谷]
    徽标 valley（谷）：当前处于谷时优惠时段
    5h  已用 62%  剩余 38  重置时间 2026-12-28 20:57Z  配速 56%（超配速）  配速预算剩余 0%  距重置 2 小时 12 分钟
    模型价格（每百万 token）：
      deepseek-chat：输入 2，输出 3 CNY
```

- **有界输出**：默认最多返回固定数量的供应商、每供应商固定窗口数与价格行数，截断时显式注明，防止一次把模型上下文撑满。
- **隐藏提示**：默认只返回有读数的供应商；若隐藏了无凭据/无接口的供应商或价格表，会在备注里写明数量和打开方式（如传 `include_unconfigured:true`）。
- **配速预算字段**：对有配速的窗口输出剩余配速预算与距重置倒计时，agent 据此可估算「到下次重置前还能花多少」。
- **Web 工具卡**：在 DSH Web 会话中，`query_model_quota` 的调用记录会渲染成专用工具卡（折叠摘要 + 可展开的额度读数、进度条与配速线、价格表与倍率、截断/隐藏提示），数据来自工具单独的 `presentationMeta` 有界投影；模型看到的文本仍由 `renderToolText` 生成。缺少 meta 的历史会话或错误结果自动回退到原始输入/输出文本。

### HTTP 路由（面板与受信集成使用）

- `GET /api/dsh-quota-board/overview`：当前快照 JSON，支持 `ETag` / `If-None-Match` 条件请求与最多 15s 的变更长轮询（客户端 20s 超时内提前响应，失败回落普通轮询）。
- `POST /api/dsh-quota-board/refresh`：强制触发一轮 Host 探测并返回刷新后的快照（客户端超时 60s）。
- 两条路由均经过信任栅栏：只接受被宿主准入的请求，拒绝伪造 Origin / 跨源写入；状态码由 Host 与路由门禁明确给出（401/403/405），错误体经脱敏。

---

## 配置项

所有配置字段都是 `volatile`，**保存后无需重启立即生效**。表单先在本地暂存修改（带范围校验），点击 **「保存」** 一次性写入；每个字段可单独点 **「恢复默认」** 清空覆盖。注意：如果在 profile `cordis.patch.yml` 里显式写死了某个非默认值，「恢复默认」恢复的是组合层/schema 默认值，以实际生效层为准。

默认参数面向对上游友好的日常运行：

| 配置字段 | 默认 | 范围 | 含义 |
|---|---|---|---|
| `enabled` | `true` | 布尔 | 启用后台轮询：关闭后暂停后台全量兜底与活动刷新（面板仍显示最近快照），重开免重启恢复并补查 |
| `pollIntervalSec` | `900`（15 分钟） | 30–3600 秒 | **后台全量兜底间隔**：每轮全量结束后固定等待这么久再跑下一轮，不按用量加速，也不因失败做 5 秒狂刷重试 |
| `activityRefresh` | `true` | 布尔 | 模型调用活动驱动的**按供应商定向刷新**开关（挂在官方 `llm/stream` 上，只读旁路监听，不改写模型请求也不阻塞流） |
| `activityThrottleSec` | `60` | 1–300 秒 | 同一供应商活跃期间两次节流探测的最小间隔：首次触发立即查一次，之后按此间隔限频 |
| `activityDebounceSec` | `60` | 0–300 秒 | 模型活动停止后保持安静多久再补一次收尾探测（拿到本次扣费后的最新额度） |

标题旁的 GitHub 小图标显隐是**当前浏览器本地偏好**（`localStorage`）：在插件设置表单上方的 **「显示标题 GitHub 图标」** 开关点击即生效、无需点「保存」，重开浏览器保持选择（默认显示）。悬停该图标也会弹出两行自定义提示，在链接说明下方给出这个关闭入口。

**一次模型调用时实际发生什么**：流开始与流结束/中止都会发活动信号给对应供应商（共享账户 `rowGroup` 算同一组）。默认参数下，活跃期最多 **1 次/分钟** 定向探测，流结束静默后再补最多 1 次收尾；无适配器、无额度接口的路由直接忽略。若某次读取失败，该行保留上一轮数字与原始 `fetchedAtMs` 并标记过期，不做高频退避重试。

---

## 支持的供应商与可选连接器

内置 **15 个适配器**（13 个通用公开端点适配器 + QwenWork、Codex 两个可选连接器适配器），口径统一为已用百分比（100 = 用尽）：

| 供应商家族 | 内置适配器 / 行身份 | 取数方式 | 窗口语义 |
|---|---|---|---|
| DeepSeek | `deepseek`（1 个） | 直连官方公开接口 | 周期窗口 + 余额，附峰/谷价格表徽标 |
| Moonshot（国内 / 国际） | 2 个适配器（分站点路由） | 直连公开接口 | 额度窗口 |
| Kimi Coding | `kimi-coding`（1 个） | 直连公开接口 | 5h / 周 / 月窗口（月窗口高精度百分比） |
| GLM / 智谱（国内 / 国际） | 2 个适配器（分站点路由） | 直连公开接口 | 额度窗口，附峰/谷徽标 |
| OpenCode Go | `opencode-go`（1 个） | 直连公开接口 | 额度窗口 |
| MiniMax（国内 / 国际） | 2 个适配器（原生剩余百分比取反统一口径） | 直连公开接口 | 额度窗口 |
| OpenRouter | `openrouter`（1 个） | 直连公开接口 | 额度窗口 |
| SiliconFlow（国内 / 国际） | 2 个适配器（分站点路由） | 直连公开接口 | 额度窗口 |
| ZenMux | `zenmux`（1 个） | 直连公开接口 | 额度窗口 |
| QwenWork（`.cn` / `.intl`） | 1 个连接器适配器（匹配 `qwenwork` / `qwenwork-intl`） | 仅经 `dsh-qwenwork-connect` 凭据衔接点 | 积分池余额，**无重置**，附模型倍率 |
| Codex（ChatGPT 订阅） | `openai-codex`（1 个连接器适配器） | 经 `dsh-codex-subscription` 的进程内 RPC | 按窗口长度 ±5% 容差分类，**不自行刷新 OAuth** |

### 可选依赖（缺席是正常降级）

- **`dsh-qwenwork-connect`**：装了才会出现 QwenWork 行；没装时该行显示连接不可用提示，**不影响其他所有供应商**。解析时只信任与本插件安装在同一 profile 下的连接器（绝不跨 profile 借用别的 profile 的账号凭据）。
- **`dsh-codex-subscription`**：装了且已登录才有 Codex 用量；没装或未登录时该行明确显示未登录/不可用，绝不伪造数字。
- 两者都**不在** `peerDependencies` 里，缺了不会导致安装报错。

---

## 扩展新供应商：公开契约 + 内置 skill

外部 Host-only 适配器是一个普通的 DSH 插件包：在自己的 `apply(ctx)` 里通过 `ctx.quotaAdapters.register(adapter)` 注册即可。

- **生命周期与隔离**：注册绑定调用方插件的 fiber，插件卸载时适配器自动注销，对应快照行立即失效、在途读取被取消；晚注册也会触发合并刷新，无需重挂宿主。
- **外部之间冲突保护（fail-closed）**：外部适配器之间出现重复的 adapter `id`、重复/交叉路由（含 `familyOnlyRouteIds`）、重叠 `baseURLRules` 时会在注册时直接拒绝，不破坏已有注册。
- **外部可覆盖内置适配器（本地热修）**：外部声明与内置适配器重叠的 `id`/`routeIds`/`familyOnlyRouteIds`/`baseURLRules` **不会冲突报错**，解析时**外部优先于内置**（只接管重叠的路由与规则，内置其余路由/规则继续生效）；外部插件禁用或卸载后自动回落到内置实现。`rowGroup` 仍保持全局唯一（内置适配器不使用 `rowGroup`）。覆盖内置时建议保持其 `id` 与 `match` 不变、只改 `read`/解析逻辑，上游发版后卸载本地补丁即可还原。
- **传输自由**：适配器是受信任代码，可用 HTTP GET/POST、SDK 或 RPC；宿主负责路由匹配、凭据解析、调度与取消、结果白名单投影、脱敏、持久化与展示。公共类型从 `dsh-quota-board/contract` 导入。
- **`rowGroup` 多路由合并**：同一共享账户的多条路由声明同一个 `rowGroup` 后，由宿主按 `match.routeIds` 顺序合并为**一次 `read(ctx)`、一行输出**，适配器无需自己维护多行或写供应商特例。
- **公开边界**：只提供数据契约，不提供 UI DSL 或样式注入；徽标仅支持受白名单约束的纯文本与纯文本表格（自动脱敏与长度/行列上限保护）。

### 用内置 `quota-adapter-authoring` skill 快速生成

只要插件已安装（**即使 `enabled: false` 暂停轮询，skill 也会注册**），agent 就能在技能列表发现 `quota-adapter-authoring`。它随包放在 `<宿主插件包>/skills/quota-adapter-authoring/`，无需克隆主仓库、也无需仓库里有 `.git`：

```bash
SKILL_DIR="<宿主插件包目录>/skills/quota-adapter-authoring"

# 1) 生成骨架到工作区的一个新目录（非空目录会拒绝覆盖，绝不破坏已有代码）
node "$SKILL_DIR/scripts/init-adapter.mjs" \
  --target "./quota-adapters/<package-name>" \
  --package <package-name> \
  --adapter <adapter-id> \
  --display "<display-name>" \
  --route <route-id> \
  --env <ENV_NAME>

# 2) 修改 src/adapter.js 与 test/fixture.test.mjs 实现真实接口（特殊签名/传输也可调整 src/http.js 或新增模块），然后运行机械验证：
node "$SKILL_DIR/scripts/verify-adapter.mjs" --target "./quota-adapters/<package-name>"
```

`verify-adapter.mjs` 会检查必需文件与清单、JS 语法、硬编码凭据形态（**只报文件行号、绝不回显密钥值**），并直接用当前 Node 运行生成项目的真实 Cordis 注册测试（无需 `npm install`），同时校验宿主插件包未被改动。完整流程见随包的 [`skills/quota-adapter-authoring/SKILL.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/skills/quota-adapter-authoring/SKILL.md)。

### 供应商额度 API 变更时：社区协同 + 本地热修

内置供应商的官方额度 API 发生变化时，不用干等作者发版、也不必每个用户各自重复适配。skill 内置了完整的上游协同流程（详见 [`skills/quota-adapter-authoring/references/upstream-change.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/skills/quota-adapter-authoring/references/upstream-change.md)）：

1. **先判断是否公共 AI 供应商官方接口变更**：用户自建网关/内网代理的私有改动直接本地适配，不去打扰上游公共 issue/PR。
2. **先查重上游 `lightrabbit/dsh-quota-board` 的 Issues 与 PRs**（只读查询）：
   - **已有未合并的相关 PR**：agent 把该 PR 的方案提炼成本地外部覆盖插件（保持内置 `id`/`match`，只替换新接口取数与解析逻辑），离线 `verify` 通过后交给你安装，**立刻覆盖内置恢复读数**；**经你明确允许后**，agent 还可以给这个 PR 点 👍 或在评论区留下你的本地实测反馈。
   - **没有现成 PR（或只有 issue）**：agent 会先征求你授权，再向上游提交 **issue 或修复 PR**（在隔离源码工作区改内置适配器、补齐测试、跑门禁后推到你自己的 fork，绝不直推上游 master）；授权提 PR 时还会**同步把同一修复落地为本地覆盖插件**，让你不用等维护者合并就能先用上。
3. **所有 GitHub 写操作（点赞、评论、issue、PR、推送）都必须先经你授权**，发送文案先给你确认并脱敏；agent 也不会自动安装本地插件或重启宿主。等上游正式版发布并升级后，卸载这个本地覆盖插件即可回到内置实现。

---

## 安装后怎么生效（热重载与重启边界）

DSH 对不同类型的改动有不同的生效路径——**能热生效的不用重启，必须重启的不要硬猜**：

| 你改了什么 | 生效方式 |
|---|---|
| 首次安装 npm 包 / 更新到新版本 | 插件管理页更新或 `pluginManager` 安装：在支持 HMR 的 profile 下安装并激活返回 `applied` **即时热生效**；无 HMR 或提示 `restart-required` 时重启宿主进程加载 |
| 把已有的 `link:` 包替换为 `.tgz` 解包目录（或反之） | 因模块真实目录改变，运行时会报告 `restart-required`（`package-moved`）；需要重启宿主进程才能安全切换 |
| 本地 `link:` 目录里改了源码（Host 或 Client） | 先 `pnpm run build` → 用 `plugin_manager` 的 `set_plugin`（`enabled: true`）触发 profile recomposition 重载变更文件；Client bundle 经 Client HMR 推到已打开页面 |
| `cordis.patch.yml`（插件配置层） | HMR 重载配置层；所有配置字段是 `volatile`，改设置表单里的项直接免重启生效 |
| `package.json` 的 `exports` / `dsh.*` 等 manifest 字段 | 只在进程启动扫描时读取，改动后**必须重启进程** |

> **重启纪律**：共享 DSH 进程往往同时跑着多个会话。agent **严禁自行执行 `systemctl restart` / `busctl` / `systemd-run` 或排定重启共享进程**；若某项变更确实需要重启，请把原因和影响面报告给维护者，由维护者安排窗口执行。

---

## 命名备注与稳定标识

npm/包名是 `dsh-quota-board`，而运行期 Loader 行 id 叫 `quota-board`，两者刻意不同——标识一旦发布就不随便改，避免老用户的快照、设置与页面失效：

| 标识 | 值 | 稳定性说明 |
|---|---|---|
| 包名 | `dsh-quota-board` | 同时作为 Client bundle 的模块 id，改包名必须同步构建脚本壳 `id` |
| `cordis.patch.yml` 的 `id` | `quota-board` | Loader 条目 id，也是插件设置表单的寻址键 |
| HTTP 路由前缀 | `/api/dsh-quota-board/*` | 已打开页面与外部脚本依赖该路径 |
| 数据目录（`$DSH_HOME` 下） | `dsh-quota-board/` | 存放持久化 `snapshot.json`，改名等于丢掉历史快照 |
| localStorage 键前缀 | `dsh-quota-board.*` | 如 `dsh-quota-board.collapse.v1`（带版本后缀），不读错旧结构也不丢用户偏好 |
| agent 工具名 | `query_model_quota` | 只读工具稳定名称 |

---

## 文档导航

- [`docs/DETAIL.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/docs/DETAIL.md) —— 当前实现细节：数字口径、UI 元素含义、刷新与降级行为（现行细节以此为准）
- [`docs/ADAPTERS.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/docs/ADAPTERS.md) —— 适配器公开契约：`QuotaAdapter`、`quotaAdapters` 服务、`rowGroup`、徽标/表格与脱敏规则
- [`docs/DESIGN.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/docs/DESIGN.md) —— 早期设计基线（历史演进记录；与现行实现冲突时以 `DETAIL.md` / `ADAPTERS.md` / 本 README 为准）
- [`skills/quota-adapter-authoring/SKILL.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/skills/quota-adapter-authoring/SKILL.md) —— 外部适配器生成 skill 手册
- [`examples/host-only-adapter-bundle/`](https://github.com/lightrabbit/dsh-quota-board/blob/master/examples/host-only-adapter-bundle/README.md) —— 默认不安装的外部适配器示例包
- [`CHANGELOG.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/CHANGELOG.md) —— 版本更新记录、变更分组与升级提示
- [`docs/RELEASING.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/docs/RELEASING.md) —— 发布手册：签名 tag、CI 候选包校验、人工审批与 npm OIDC provenance
- [`AGENTS.md`](https://github.com/lightrabbit/dsh-quota-board/blob/master/AGENTS.md) —— 开发约定、术语表、代码风格与提交规范

## 开发

### 从源码构建与本地安装（开发者）

普通用户装 npm 包无需本节步骤；只有改源码、做二次开发时才需要从仓库本地构建。包管理统一使用 **pnpm**（不要运行 `npm install`，以免生成 `package-lock.json` 并改变依赖布局）：

```bash
git clone https://github.com/lightrabbit/dsh-quota-board.git
cd dsh-quota-board
pnpm install --frozen-lockfile
pnpm run build          # 产出 dist/（link: 符号链接安装不会自动构建，必须先 build）
```

- **本地 `link:` 安装**：在 DSH 插件管理页添加本地目录，或运行 `dsh plugin --profile web add "$(pwd)"`；改完源码后先 `pnpm run build`，再用 `plugin_manager` 的 `set_plugin`（`enabled: true`）触发热重载（见上表）。
- **打本地 `.tgz` 包**：运行 `pnpm pack` 生成 `dsh-quota-board-<version>.tgz`（含最新 `dist/`），可在插件管理页添加本地安装包离线分发。
- **直接从 GitHub 源码安装**：`dsh plugin --profile web add git+https://github.com/lightrabbit/dsh-quota-board.git` 会在安装时运行 `prepare` 现场构建。pnpm 默认拦截 git 依赖构建脚本（`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`），需按报错提示把给出的 `key` 加入 profile 的 `pnpm-workspace.yaml` 中 `onlyBuiltDependencies` 后重跑（commit 变化后 key 会变需重新批准）——这也是普通用户优先装 npm 包的原因。

### 质量门禁命令

```bash
pnpm run check          # tsc 类型检查
pnpm run lint           # 严格 ESLint（4 空格、分号、单引号、零警告红线）
pnpm test               # 构建 host/client 产物并运行离线测试（含示例包集成测试）
pnpm run verify         # check + lint + test + 打包完整性检查（提交前必过）
pnpm run verify:mutants # 变异守护：故意改坏产物验证测试能抓红（串行独占运行）
```

工程要点：

- **Host 半**由 `tsc` 直出 ESM 到 `dist/`（保留 `.js` import 后缀便于审计）；**Client 半**由 esbuild 打包成 `dist/client.js`，外层 `window.__ModuleLoader__.load` 壳由 `scripts/build-client.mjs` 生成（模块 `id` 必须等于包名），React 四件套保持 external 绝不打包第二份 React；产物一律临时文件 + 原子重命名写入。
- **测试跑的是编译产物**（`dist/` 与 `dist-test/`），改完 `src/` 请先重新构建再测；离线测试一律注入假 `fetch` 与合成 fixture，绝不访问真实供应商接口或读取真实凭据。
- 注释与说明文档使用简体中文，术语统一口径（配速线、限额窗口、额度而非配额等）见 `AGENTS.md`。

## License

[MIT](https://github.com/lightrabbit/dsh-quota-board/blob/master/LICENSE)

标题栏 GitHub 链接图标采用 simple-icons（CC0）原版 GitHub 标识（实心圆底 + 内部镂空猫形，`12×12`），可在插件设置中关闭显示。

---

如果这个插件帮到了你，欢迎到 [GitHub](https://github.com/lightrabbit/dsh-quota-board) 点个 Star ⭐ —— 它是对维护最直接的反馈。
