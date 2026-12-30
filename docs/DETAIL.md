# dsh-quota-board 实现细节（DETAIL）

> 设计基线见 `docs/DESIGN.md` v1；本文记录**实现层**的事实：数据怎么取、每个数字从哪来、UI 每个元素代表什么，以及**已知的降级**。

## 1. 一个 provider 一行：行是怎么来的

| 来源 | 行身份 | 取数路径 | 窗口语义 |
|---|---|---|---|
| 适配器（13 家：DeepSeek / Moonshot / Kimi / GLM / MiniMax / OpenCode Go / OpenRouter / SiliconFlow / ZenMux） | 路由 id | host 直连各供应商公开端点 | 余额 = `balance` 行；套餐 = 若干 `rate` 窗口 |
| Codex（ChatGPT 订阅） | `openai-codex` | **provider 插件 RPC**（`POST /api/codex-subscription/usage`，进程内、owner Peer、不自己刷 OAuth） | 按 `limit_window_seconds` ±5% 分类的 `rate` 窗口 |
| 外部共享账户适配器 | `match.routeIds` 中第一条已配置路由 | 外部 Host-only 插件自管传输，经 `quotaAdapters` 注册 | `rowGroup` 多路由一次 read、一行输出 |
| QwenWork（`.cn` / `.intl`） | `qwenwork` / `qwenwork-intl` | 只经 `dsh-qwenwork-connect` 的 `lib/credentials-seam.js`（动态 import，**只认链接了本插件的 profile**） | **积分池余额**，无重置 |
| 其余（anthropic 等无额度接口者） | 路由 id | 不探测 | `no-api` 占位，**零数字** |

## 2. 每个数字的口径

- `usedPercent` 一律是**已用**百分比（100 = 用尽）。各家口径已在适配器层逐条固化：GLM `CREDIT_LIMIT` 用 `currentValue/usage` 精确比、MiniMax 是**剩余**% 取反、OpenCode Go `percent==0` 丢弃占位 `resetsAt`、QwenWork `used/total` 优先（degraded 路径的 0..1 比例才 ×100）。
- `windowLengthMs` 是**权威长度**（codex 秒数 / Kimi `duration × timeUnit` / GLM unit 码 / MiniMax+OpenCode 硬编码 / 外部适配器 `periodMs`）。Kimi 的未知 `timeUnit` **不给长度**，因此不画配速线（宁缺勿错）。
- `windowStartMs`：适配器明确上报真实起点时 `startIsEstimate: false`；否则可按 `resetAt - length` 反推并标 `startIsEstimate: true`。
- 配速位置 `pace = clamp((now - start) / (reset - start), 0, 1)`；仅 `kind==='rate'` 且 start/reset 齐全且 `reset > start` 时画线。
- 红色条件 = **超配速 或 `usedPercent >= 100`**（参考图里 100% 用尽的行即使重置在即也是红的）。
- 余额行：显示金额（`¥66.78` / `5,488 积分`），**不画条、不画线、不倒计时**。非数值金额直接丢弃该行，不把上游原文塞进 label。

## 3. 刷新节奏

- host 后台全量兜底：**固定间隔** `pollIntervalSec`（schema 默认 **900s = 15 分钟**供应商友好默认，30–3600s 收敛，bundle patch **不覆盖** schema 默认），每轮 `poll` 结束后重新计时，已用 99% 或失败都不会把后台节奏拉快。首轮 `2s` 探测若早于凭据本地存储加载完产生 `no-credential` 行，15s 后有一次性补偿定时器（`BOOT_CREDENTIALS_RETRY_MS`）在等首轮 `inFlight` 退出后补一轮 `refresh(true)`；`pause`/`dispose` 清理该定时器。
- host 每次 `adapter.read` 有默认 45s 的整体看门狗（测试可注入 `adapterTimeoutMs`）：超时只中止该适配器的 per-read signal，race 返回脱敏 `error` + 上一轮 stale 数字，其他 provider 正常完成；轮询不会卡在 inFlight，下一轮可重试，晚 resolve/reject 被消费且不写快照/不产生 unhandled rejection。内置 HTTP helper 的单请求 10s 预算仍独立存在；整体预算不限制外部适配器的传输方式。
- host 注册表在成功提交后发出同步、无历史 backlog 的变更通知；QuotaService 在内置注册完成后才订阅。注销按内部 adapter/路由归属立即使对应行失效（不按显示名猜）、中止旧周期，注册/注销以默认 25ms 短窗合并刷新；旧周期与较旧的持久化写入都不能覆盖新快照。`enabled:false` 的暂停态不发供应商请求。外部适配器与内置重叠的 `id`/`routeIds`/`familyOnlyRouteIds`/`baseURLRules` 允许共存并按「外部优先于内置」解析（只接管重叠部分），外部卸载后重建索引自动回落内置；外部之间冲突与 `rowGroup` 重名仍 fail-closed。
- **模型活动钩子定向刷新（`activityRefresh` 默认开）**：`ctx.on('llm/stream', ..., { global: true })` 在流开始和 `finally` settle 时调用 `service.pokeActivity(options.provider)`。`ActivityThrottle` 按 `resolveActivityKey`（`options.provider` → 行组 canonical 行 id，无适配器路由返回 undefined 忽略）做 leading 节流（`activityThrottleSec` 默认 **60s**）+ trailing 防抖（`activityDebounceSec` 默认 **60s**，每次 poke 重置倒计时）。同组读取不重叠（`targetedInFlight` 在内存提交后立即释放名额，`persisted` 由串行队列落盘）；防抖到期时若仍在读则置 `pendingAfterRun`，读完后最多补一次追赶。定向刷新复用 `probeGroup`（含 45s 看门狗、stale 保留、失败/脱敏语义），只替换 `snapshot.providers` 中该行并 `sortProviders`、更新 `rowOwners`、`commitSnapshot`（唤醒长轮询），**不触碰**后台 `this.timer` 与 `nextAllowedAtMs`。
- client：`store.start()` 先读一次 host 快照，随后用 `ETag / If-None-Match` 做条件长轮询；host revision 变化立即返回 200 + 当前快照，15s 不变返回 304 并立即建立下一次等待。快照 body 仍是 wire v1，revision 只在 HTTP header。`/overview` 只回 host 内存快照，不触发供应商请求；网络/服务异常回落 30s 普通轮询。
- client 手动刷新：`refreshing` 由独立的 `refreshSeq`/最新手动刷新 id 管理，与快照防回写的 `requestSeq` 解耦。后台 overview `load()/open()` 若在刷新期间推进 `requestSeq`，过期的 refresh 快照会被丢弃，但最新 refresh 仍在 `finally` 清除 `refreshing`；连续两次手动刷新只有较新的一次能清状态。client API 超时分为 overview 20s、manual refresh 60s；超时会在 UI 报错并保留上一份快照，不再永久显示「刷新中」。
- client **空板热启动重试**：若当前未建立长轮询，首页比 host 首次探测更早加载时按 3s（`CLIENT_WARMUP_POLL_MS`）重试，最多 10 次（`CLIENT_WARMUP_RETRIES`）再回落 30s；长轮询可用时则直接等待 host 首次提交。`store.dispose()` 会 abort 挂起请求并清理 timer，旧响应既不能覆盖新快照，也不能把 ETag 回滚。
- client 的「当前时间」基准：分栏挂载期间每 10s 走一次（更新「x 秒前」与配速线）；分栏随会话面板隐藏而卸载，计时器随之清理。
- 设置项是 Cordis **volatile**：改动会在运行中的实例上生效（无需重启），插件监听 `loader/volatile-update`  reconciled `enabled` / `activityRefresh`（其余 `pollIntervalSec` / `activityThrottleSec` / `activityDebounceSec` 每轮由函数引用实时读取，`activityRefresh` 关为 false 时立即 `pauseActivity()` 取消待执行定时器）。
- **设置表单挂载**：DSH 不会把 `settings.describe()` 命名空间自动渲染成页面，必须由插件 client 半部分注册槽组件。本插件 client 在 `ctx.inject(['configForms'], ...)` 下动态加载 `QuotaSettings.tsx`，注册两个官方槽（仅在 `configForms.whileServed(['quota-board'])` 服务该命名空间时挂载）：`plugins.bundle.config`（`key: 'dsh-quota-board'`，即包名，出现在 `dsh-quota-board` 包自身详情页的设置区；DSH 0.3.x 直接内联展示，0.4.x 在「设置」标签页内）与 `plugins.row.config`（`key: 'dsh-quota-board#quota-board'`，出现在 `quota-board` 行详情页）。**不注册 `plugins.item`**：该槽在 DSH 0.3.x/0.4.x 都属于官方内置插件设置页（0.4.x 槽文档已明确 bundle 配置应走 `plugins.bundle.config` 或 `plugins.row.config`），注册后会被列进「内置插件」分组造成误导。`plugins.bundle.config` 与 `plugins.row.config` 自 DSH 0.3.0-rc.1 起即存在，因此该挂载方式对 0.3.x 与 0.4.x 通用。表单用官方 `SettingsForm` + `SettingsFormModel` + `SettingsValueField` + `Switch`，暂存后点「保存」经 revision-fenced `settings.mutate` 一次性写入；数值规格在 `settings-spec.ts`（纯逻辑、与 schema 范围一致，空白清除覆盖回默认，越界/非整数阻止保存）。`SettingsForm` 上方另挂一个独立的 `GithubLinkPreferenceSwitch`（`data-pref="show-github-link"`，同样使用官方 `Switch`）：它是 `localStorage` 本地外观偏好，不走 `SettingsFormModel` 暂存，点击 `Switch` 的 `onChange` 立即调用共享偏好实例 `setShow`，无需点「保存」，也不受表单 `readOnly` / `unavailable` 影响；通过 controller `inject()` 的 `hooks.showGithubLink`（渲染器绑定为 `useShowGithubLink`）与顶层 `setShowGithubLink` 函数传入。`primitives/client` 走 `dsh.client.external` + esbuild external 惰性 `require`，Node 入口测试无 `ctx.inject` 时不加载。

## 4. 失败语义（三种，不可混）

| 状态 | 含义 | 数字 |
|---|---|---|
| `ok` | 探测成功 | 新鲜值；若辅助价格读取半失败仍 `ok` + `error` 备注 |
| `error` | 本次失败（网络/401/超时/connector 缺） | **保留上一轮数字，并保留其原始 `fetchedAtMs`**（面板因此显示「旧数据」，不会假称刚刷新） |
| `no-credential` | 结构性无凭据（未登录/无 key） | 清空数字（不留陈旧余额冒充现状） |
| `no-api` | 供应商根本没有额度接口 | 零数字，不在面板正文占行，计数移入标题悬停 tooltip |

## 4b. v0.3 会话侧边栏额度分栏（client 半）

- **位置与外壳**：注册到 `conversation.session.panel.section`（`id: quota-board`、`order: 50`、`label: () => ...`；标题文案 zh「额度面板」/ en「Quota panel」）。标题、浮层/停靠定位、折叠、用户拖动分栏顺序都由 DSH 0.3.0 的会话面板负责；本插件不再注册 `shell.overlay`，没有 FAB、拖拽几何或独立对话框（标题汇总 tooltip 自身支持 Escape 关闭）。v0.2 的环形 FAB 与「入环点选」随之移除。
- **标题 GitHub 图标与标题汇总 tooltip**：宿主 `label` 只接受字符串且 `section.actions` 在非 Environment 分栏悬停时会被拖拽手柄替换隐藏，因此 `SectionTitleExtras.tsx` 只针对本分栏（`section[data-session-panel-section="quota-board"]`）做无副作用增强：① 把 GitHub 官方原版 Mark 图标 `<a>`（SVG 显示尺寸 `12×12px` 与标题文字字号一致，在 16×16 的 `<a>` 内由 flex `align-items: center` 居中、**不加硬编码 px 垂直偏移**；造型取自 CC0 simple-icons `github` 原版图稿：实心圆底 + 内部镂空猫形，`viewBox="0 0 24 24"` 单 `<path>` 闭合填充，`fill="currentColor"` 默认 `--dsw-alias-label-tertiary`、悬停加深为 `label-primary`，明暗主题自动跟随链接墨色）经 `createPortal` 挂进本分栏 `<h2>` 末尾（作为 flex 末子项紧跟标题文字，`margin-inline-start: 3px`、`z-index: 2` 高于标题整行按压伪元素，`::before` 用 `inset: -4px -4px -4px -1px` 扩隐形点击热区，`href="https://github.com/lightrabbit/dsh-quota-board"`、`target="_blank" rel="noopener noreferrer"`，`aria-label` 取 `section.githubLink`（不挂原生 `title`）），卸载时 React 自动移除节点，不修改宿主 DOM 属性、类名或内联样式。图标自身悬停/聚焦弹出 `TitleGithubLink` 内的自定义 tooltip（`GithubLinkTooltipContent` 两行纯文本：主行链接说明 `label`、副行关闭引导 `hint` 取 `section.githubHideHint`——zh「可在「插件」页的额度面板设置中关闭此图标」/ en「You can turn this icon off in the Quota panel plugin settings」，直接告诉想隐藏图标的用户去哪关；内容不加内联样式、颜色全走 `--dsw-alias-*` 类名令牌）。`TitleGithubLink` 用 Floating UI `useHover`（220/100ms + `safePolygon`）/`useFocus`/`useDismiss({ escapeKey: false, outsidePress: true })`/`useRole` + `FloatingPortal` 定位，宽度收进本分栏右缘内，Escape 同样在 `window` 捕获阶段 `preventDefault() + stopPropagation()` 后关闭（与标题汇总 tooltip 一致，不误关 overlay 面板）。**图标显隐由本地偏好 `showGithubLink`（默认 `true`，`localStorage` key `dsh-quota-board.show-github-link.v1`）控制**：`panel-prefs.ts` 提供宽容读取/写入（脏 JSON、非布尔值、存储异常一律回退默认显示）与 `createShowGithubLinkPreference(storage)` 可订阅实例（`getSnapshot`/`subscribe`/`setShow`/`refresh`，相同值去重通知，`setShow` 立即持久化并通知）；`main.tsx` 在 `apply` 时创建**同一个实例**分别传给分栏 `Section`（`useSyncExternalStore` 订阅后经 `QuotaPanel` 透传 `showGithubLink` 给 `SectionTitleExtras`）和 `registerQuotaSettings(..., githubLinkPref)` 设置表单，并监听 `window` `storage` 事件（key 匹配或为 `null` 时调 `refresh()`，dispose 时移除监听）同步跨标签页修改。`showGithubLink` 为 `false` 时 `SectionTitleExtras` 不渲染该 `<a>` portal（React 自动摘除，不残留占位），而标题悬停汇总 tooltip 完全不受影响——因此设置里拨动开关立即显隐标题图标、刷新页面后保持，且无需改动 Host `Config` schema 或重载 Host 插件；② 在标题折叠按钮上挂原生 `mouseenter`/`mouseleave`/`focus`/`blur`/`click` 监听（卸载全部 `removeEventListener`），用 `useFloating({ elements: { reference: trigger } })` + `FloatingPortal`（`offset` / `flip({ crossAxis: false })` / `shift` / `size`、`role="tooltip"`、`pointer-events: none`）在标题下方弹出未配置供应商汇总：`size` 把宽度收窄到「按钮左缘到分栏右缘」与 320px、视口宽的最小值，使浮层左右都收在面板内、不被 `shift` 推到聊天正文上，`maxHeight` 取 `availableHeight`；移出 100ms 后关闭、点击标题/失焦即关，无隐藏供应商时不弹。**Escape 用 `window` 捕获阶段监听并 `preventDefault() + stopPropagation()`**（避开 `isComposing`/`defaultPrevented`）：因为宿主 overlay 模式的 `useOverlayDismissal` 在 `document` 冒泡阶段先注册、以 `event.defaultPrevented` 让位，冒泡阶段关闭会把 tooltip 和整个浮层 Session 面板一起关掉。该组件在分栏正文里只返回 portal、不产生任何占位 DOM，因此空看板「正文为空则宿主隐藏标题」的行为不变。
- **行结构**：都使用会话面板的 `data-session-panel-row` 行标记，图标列、字号、hover 与焦点环沿用宿主规则，但 rate 与 balance 分支不同：
  - **rate 窗口行（单行）**：`body` 内依次是 `icon`（**空列**：不渲染 Swatch 圆点，保留 16px `data-row-part="icon"` 作为左留白占位，使窗口名与进度条左缘位置不动）、窗口名（`content`，加 `.quota-board__window-label` 设 `flex:none`）与重置时间原生 `<button type="button">`，百分比放在 `trailing`（`.quota-board__row-percent` 设 `flex:none`），不再使用 `lines`/`detail` 双行结构（宿主只在 `body` 内存在 `detail` 时切成两行高度）。窗口名与百分比不缩，**重置文本是唯一弹性收缩项**（`flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`），窄侧栏只省略重置文本、不横向溢出；首版固定用短格式，不做容器查询或双行 fallback。进度条与配速线在其下，基础 `margin: 0 6px 4px 30px`；**供应商间距统一设计（去掉内部发丝线，块间距单一来源）**：供应商块之间不再画 `border-top` 发丝线或额外 `padding-top`（发丝线只留给宿主的分栏边界，与下方「子智能体」「后台任务」的分栏分隔完全一致），`.quota-board__provider + .quota-board__provider` 只设统一的 `margin-top: 2px`（折叠供应商行盒 pitch 保持 30px）；同时把每个供应商块的外底边严格归一到「最后一个可见内容的底边」——`.quota-board__provider` 保持 flex column 阻止底 margin 折叠穿透，末窗口后无价格/倍率块且非 `blocked` 尾注时给末行进度条加 `.quota-board__bar--last`（`margin-bottom: 0`），`.quota-board__provider-body > :last-child` 与倍率块内末个 `.quota-board__pricing` 统一 `margin-bottom: 0`，`blocked` 尾注 `.quota-board__row > .quota-board__provider-error` 显式 `display: block` 且 `margin-bottom: 0`。这样无论上一家以进度条、余额、价格表还是折叠标题收尾，到下一家行盒上缘的间距都严格等于同一个 `2px`（不再随收尾类型漂移），分栏底部则由宿主的 `.section` `padding-bottom: 6px` 与下一分栏 `margin-top: 2px / padding-top: 8px` 原生接管，和「子智能体」「后台任务」分栏间距完全同源；字号、顶部工具不变，底部两条汇总 `<p>` 已移入标题 tooltip（省下的高度大于间距对齐增加的少量高度，整体更紧凑）。进度条、`role="progressbar"` ARIA、配速线、blocked 文案与超配速/`usedPercent>=100` 标红全部保留。
  - **重置时间切换**：点击任意一行的重置 `<button>` 全局在绝对与相对模式间切换，所有行同步，复用 `QuotaPanel` 现有 10s `nowMs` tick，不新增 timer。`onToggleResetTimeMode` 在 `ProviderBlockProps` 与 `QuotaRowProps` 上均为**必填**函数（杜绝「渲染出点了没反应的按钮」及漏透传）。默认绝对，行内短格式如 `12/23 00:37 重置`（en `resets 12/23 00:37`）；`title` 在绝对与相对两种模式下都放含星期的完整绝对时间（`formatReset`）。相对模式经 `panel.resetsIn` 显示中文「N 天 N 小时后重置」（不足一天用小时/分钟，如 `1 小时 5 分钟后重置`、`45 分钟后重置`），英文为自然英文 `resets in …`（单复数区分）；时长来自 `core/format.ts` 的 `formatRelativeCountdown`，与工具的 `formatCountdown` 共用 `countdownParts` 边界语义（向下取整到分钟、负值钳到 0、`>=24h` 丢分钟、零小时/零分钟省略）。时间合法性由 `validResetDate` 单次校验，`resetText` 只判 `fullReset === undefined`；无有效 `resetAtMs`（缺失/NaN/Infinity/超 Date 范围）时保持 `panel.noReset` 纯文本 `<span>`（`无重置` / `no reset`），不渲染按钮。按钮 `aria-label` 以可见文字开头并附下一动作提示，原生 `type="button"` 支持 Tab 聚焦与 Enter/Space 触发，`:focus-visible` 用 `--dsw-focus-ring-*` 令牌。测试除行为断言外还对 `dist-test` 编译产物锁定「toggle 内持久化 + Panel→Block→Row 回调透传」，QA 的 M1/M4/M6 接线变异均会转红。
  - **balance 行**：保留 `lines`/`content`/`detail` 与 `trailing`，只显示金额（`¥66.78` / `5,488 积分`），不画条也不画线；与 rate 行一样去掉 Swatch 圆点、保留空白 `icon` 列。
  - **进度百分比自定义 tooltip（替代原生 `title`）**：`trailing` 里的 `.quota-board__row-percent` 由 `PercentTooltip.tsx` 渲染，触发器保留原类名、`data-over-pace`、`data-view` 且**绝不带 `title` 属性**（不再弹浏览器原生 alt 提示框）。正文由 `rowPercentTooltipText`（原 `rowTitle` 逻辑不变，仍一次性给出已用/配速线或配速预算原始口径，并随 `nowMs` tick 刷新）计算，内容里用 ` · ` 分隔的各句经 `PercentTooltipContent` 拆成独立行纯文本展示（无 HTML 注入）。交互用 Floating UI（`useHover` 沿用 `BADGE_TOOLTIP_OPEN_DELAY_MS = 220` / `CLOSE_DELAY_MS = 100` + `safePolygon`、`useFocus` 可 Tab 聚焦、`useRole` 打开时关联 `aria-describedby`、`useDismiss` 只负责外点关闭即 `escapeKey: false`），`FloatingPortal` + `autoUpdate/offset/flip({ crossAxis: false })/shift/size` 以 `bottom-end`（不足翻 `top-end`）对齐百分比右缘，宽度上限 280px 且不超本分栏宽度；Escape 由 `window` 捕获阶段 `preventDefault() + stopPropagation()` 单独吃掉（避免 overlay 浮层模式下连 Session 面板一起关闭）。`usedPercent` 缺失时降级为无 `tabindex` 的纯文本 span。重置时间按钮的完整绝对时间原生 `title` 保持不变。
- **身份色**：`src/client/provider-colors.ts` 是唯一来源——已知家族常量表（codex `#10a37f`、deepseek `#4d6bfe`、kimi `#8b5cf6`、minimax `#ef4444`、qwenwork `#06b6d4`、zai `#6366f1` 等），未知 id 用 FNV-1a 落到 8 色后备环。仅供应商标题的 monogram 读取 `--qb-provider-color`；窗口行不再渲染小圆点（`Swatch` 组件与 `.quota-board__swatch` 规则已移除）。这是**数据色**；分栏 chrome 全部走 `--dsw-alias-*`。
- **主题与配速线**：进度条底槽用侧边栏同款 `--dsw-alias-border-l2` 细线色（亮/暗都可见）；填充 `--dsw-alias-state-business-primary`、超配速 `--dsw-alias-state-error-primary`；配速线 2px，使用 `--dsw-alias-label-primary`（侧边栏主文字色，浅色近黑、深色近白）。`test/panel-render.test.js` 锁定这些 token，`test/client-bundle.test.js` 锁定 chrome 无硬编码颜色。
- **双口径开关**：正文头部是刷新按钮 + 两个独立开关（用量/剩余 × 完整/配速；可见文字是当前状态，`aria-label` 同时给出当前与下一动作，非默认态用 `data-active` 高亮）。行填充与配速线由同一个 `rowAxisView` 计算：用量口径下填充 = 已用、线 = 时钟；剩余口径下填充 = 剩余、线 = 应剩余；配速口径下填充 = 配速预算剩余份额且不画线（pace 在分母上）。红条/红字判定 `isHotWindow` 始终基于原始 `usedPercent`。
- **折叠与折叠摘要**：供应商标题行是 aria accordion（`aria-expanded`/`aria-controls`）；右侧 caret 使用与 DSH 官方 `IconChevron*OutlineRegular` 完全相同的结构（引用 `ui-theme` 维护的官方 SVG sprite 符号 `dsw-icon-chevron-right-outline-regular`（折叠）/ `dsw-icon-chevron-down-outline-regular`（展开）的 `<use>` 元素，`14×14` 1px 圆角描边轮廓箭头，`data-icon` 同步官方 id），外层槽位 `16×16`、颜色 `--dsw-alias-label-tertiary`——不再用 `▾`/`▸` 文字实心三角或 `10px` 字级，与宿主分栏头及活动行展开箭头形状、粗细、颜色一致，折叠状态持久化（`dsh-quota-board.collapse.v1`），caret、`aria-expanded`、`aria-controls` 与折叠持久化逻辑不变。**折叠时**在标题行 `trailing`、caret 前渲染 `collapsed ? … : null` 的窗口摘要（`collapsedSummaryEntries`）：按 `provider.windows` 原始顺序过滤出最多 2 个**有可读数值**的窗口——`rate` 取 `rowAxisView(window, nowMs, mode).fillPercent` 经 `formatPercent`（与当前 mode 下展开行 `trailing` 的百分比严格一致，含 2×2 口径与 pace 回退），`balance` 在 `remaining` 有限时复用 `formatAmount`；无值窗口跳过（不拿 `—` 占位）。摘要项用 `·` 紧凑分隔。**披露放在标题行 `<button data-row-part="body">` 上，摘要容器自身标 `aria-hidden="true"` 纯作视觉装饰，摘要项、`+N` 与容器均不带 `title`/`aria-label`**（原因：trailing 继承 `pointer-events: none`，摘要项上的 `title` 永远悬停不到，generic span 的 `aria-label` 也不进无障碍树；若给摘要设 `pointer-events: auto` 又会在整行按压区制造死区）。折叠且有摘要时，`button` 的 `title` 与 `aria-label` 为「`展开「name」`（en `Expand name`）+ ` · ` + **全部**有效窗口的 `窗口名=值` 列表」——保留展开/折叠动作与 provider 名，且超过 2 个有效值追加 `+N`（`N = 有效值数 − 2`）时 button 的 `title`/`aria-label` 依然**列全**（含未行内展示的项）；展开时 `button` 维持原 `收起「name」` title、不设 `aria-label`（保留隐式名称），折叠无有效值时维持原 `展开「name」` title、不设 `aria-label`；一个有效值都没有时不渲染摘要容器（只留 caret）。超配速或 `usedPercent>=100` 的 rate 摘要值带 `data-over-pace="true"`，复用 `--dsw-alias-state-error-primary` 红态。**展开时完全不渲染摘要**（不是 `hidden` 隐藏）。窄栏下 provider 名所在的 `content`（`flex: 0 1 auto; min-width: 0`）优先省略，摘要与 caret 均 `flex: none` 不被挤没，`.quota-board__provider-head` 以 `overflow: hidden` 兜底不横向溢出。
- **计划标签移除与未配置汇总归位**：面板标题行**不再渲染 `provider.planName`**（该字段通常来自套餐名称或档位，并非当前模型/effort），对应的 `.quota-board__provider-plan` CSS 已一并删除；但 `planName` 仍保留在 core 数据类型、探测采集与 `query_model_quota` 工具输出（`套餐 …`）中。`no-credential` 与 `no-api` 不再在面板底部各渲染一条 `<p>`，而是汇总进「额度面板」标题悬停 tooltip（`buildTitleSummaryItems`）：每个非空分组先给计数主行（`{count} 个供应商无凭据` / `{count} 个供应商没有额度接口`），其下以次级墨色（`--dsw-alias-label-secondary`，浅色对比度过 AA）给具体显示名（`、` 连接，超 `TITLE_TOOLTIP_NAME_LIMIT = 10` 家用「等 N 家」/「and N more」，纯文本无 HTML 注入；计数本身仍是精确全量）。正文只保留加载、整体读取失败 notice；当**一家可见供应商都没有、只有被折叠的无凭据/无接口供应商**时，隐藏无意义的「用量/完整」开关（保留「刷新」），并显示一行紧凑引导 `panel.emptyUnconfigured`（「暂无可展示的额度行，悬停标题查看未配置供应商」/ `No quota rows yet; hover the panel title for unconfigured providers`），既不把计数搬回正文也不留空白面板。
- **持久化**：`dsh-quota-board.display-mode.v1`、`dsh-quota-board.collapse.v1`、`dsh-quota-board.reset-time-mode.v1`，容错规则同 `panel-prefs`（坏 JSON/不可用存储读作未设置，写失败吞掉）。其中 `reset-time-mode.v1` 存 JSON 字符串 `"absolute"` 或 `"relative"`，`parseResetTimeMode` 严格只认这两个值（不做 legacy 映射），其余一律回落 `DEFAULT_RESET_TIME_MODE = 'absolute'`。
- **文案**：用户可见文案统一用「配速线」（旧称已废弃；`test/client-bundle.test.js` 有守卫，连文档里出现都会红）。

## 4c. agent 工具 `query_model_quota` 的返回范围（v0.2.1）

- **默认只返回「真正有读数」的供应商**：`status ∈ {no-credential, no-api}` 的行被隐藏（前者是没配凭据、后者是供应商根本没有额度接口）。理由：典型配置下占位行远多于有读数的行（供应商目录里的多数条目并没有额度接口），默认回给模型的全是噪音；面板也已把这两类折叠到标题悬停汇总 tooltip 中。
- 被隐藏时会加一条 note：「N 个无凭据或无额度接口的供应商已隐藏，传 include_unconfigured:true 显示」（N 为被隐藏数；没有隐藏时不出现）。`totalProviders` 是**过滤后**的口径。
- **`include_unconfigured?: boolean`（默认 false）**：true 时返回全部行，包含占位行。
- **显式指名优先**：`provider: "anthropic"` 即使它默认被隐藏，也照样返回该行（`include_unconfigured` 对指名查询无影响）——按名字问就答那一行。
- `error` 行**不算**未配置：探测失败是真读数（带 error 摘要），默认保留。
- 输出 schema 未变（只是参数增加），工具描述与参数描述都写明了默认隐藏了什么。

## 4d. QwenWork 倍率的来源链（v0.2.2）

```
dsh-qwenwork-connect wireSite()
  └─ createCatalogStore({siteId})            ← 内存目录，随 TTL 刷新
      └─ toPiModel(info) → name = displayName(info) = "高级 · x1.00 · 默认"
          └─ ctx.llm.registerAdapter([provider], adapter)   (lib/index.js:608)
              └─ ctx.llm.listModels(provider) → LlmModelInfo[]   ← quota-board 读这里
                  └─ parseRateLabel(name) → number
```

为什么这条链是合法的（三条禁令都验过）：
1. **不需要 COSY 签名** —— 目录刷新由 connector 自己做，quota-board 只读它的产出；
2. **不自持 credential** —— 不经 `getValidToken`/`getValidCredential`，不碰 token；
3. **不绕 trust gate** —— 不走它的 `/plugins/.../status` HTTP 路由（那条 403），走的是宿主进程内的服务调用。

代价与边界：倍率以**格式化文本**到达（`x1.00`），所以要解析回数字；解析不出来就丢弃（宁可没有，不猜）。connector 若改 `formatRate` 的文本形态，这里会退化为「无倍率」而不是错误值——`test/qwenwork-multipliers.test.js` 覆盖了各种形态与失败模式。

## 4e. 工具的价格渐进披露（v0.2.3）

照 `list_subagent_models` 的渐进披露形状（无参=概览；指名=该家；指名+详情=完整）：

| 调用 | 返回什么 |
|---|---|
| 无参 | 每家「有读数」的供应商：窗口、百分比、配速。**不含任何价格/倍率**；若存在价格数据，附一条「有模型价格与倍率数据可展开，传 include_pricing:true 查看」 |
| `provider: "deepseek-official"` | 只该供应商一行（无论是否已配置）；仍**不含价格**，但保留同一条提示 |
| `include_pricing: true` | 每家的价格表（每供应商 20 行上限，截断注明）+ 倍率列表 |
| `provider: "deepseek-official"` + `include_pricing: true` | **单供应商价格明细**：该家上限放宽到 **40 行**（截断仍注明），其余行不受影响 |
| `include_unconfigured: true` | 追加无凭据 / 无接口的占位行；与 `include_pricing` **正交**（四个组合都有测试） |

为什么价格默认隐藏：概览回答的是「我还有多少额度」，价格表是又长又少用的表；把它塞进每次默认调用，会让模型的上下文里一半是价格行。倍率同理（它是价格事实，不是额度事实），所以两者共用**一个**开关。

范围：`pricing`（每百万 token 单价）与 `rateMultipliers`（套餐积分倍率）是两个字段、两块 UI，绝不互串。

## 4f. `query_model_quota` 的 Web 工具卡（`presentationMeta`）

- **宿主投影**：`buildQuotaTool` 的 `output.presentationMeta` 调用 `projectToolCardMeta(value)`（`src/core/tool-card.ts`），把同一次工具值投影成版本化 meta（`v: 1`，契约与上限在 `src/core/tool-card-meta.ts`）。工具名、参数 schema 与 `renderToolText` 文本均不变，模型看到的仍是原文本。
- **结构化事实**：`ToolValue` 额外带 `requestedProvider` / `hiddenProviders` / `pricingOmitted`（仅在相应情况下出现），供卡片按当前 locale 生成提示，不解析中文 note；`renderToolText` 不读取它们。
- **上限与脱敏**：meta 最多 12 个供应商、每供应商 8 窗口 / 10 行价格 / 4 徽标 / 8 条告警 / 20 行倍率；每处截断都记录 `{ shown, total }`；所有字符串再过 `redactCredentialText` / `sanitizeError`；整份 JSON 超过 32 KiB 时返回 `{ v: 1, omitted: true }`（不能返回 `undefined`，宿主 JSON 快照会拒绝），客户端据此回退原始文本。
- **客户端注册**：`src/client/main.tsx` 用 `ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: 'query_model_quota', locale: 'quotaBoard' }, ToolView))` 注册 keyed 槽位；`package.json` 的 `dsh.client.inject` 追加 `@deepseek-ai/dsh-client-ui-tool`。`ToolView` 每次渲染读取当前 locale，供卡片格式化本地时间。
- **卡片渲染**（`src/client/QuotaToolRow.tsx`、`quota-tool-view.ts`、`quota-tool-styles.ts`）：折叠行为自绘图标 +「查询模型额度」标题 + 参数/结果摘要；展开后按 meta 渲染供应商块（状态、套餐、凭据、徽标及表格 tooltip、错误/警告）、窗口行（已用百分比、进度条与配速线、剩余、配速预算、重置时间/倒计时、起点估算、窗口已用尽）、价格表与倍率表、截断/隐藏/价格省略提示与右下「查看」。样式只用宿主 `--dsw-alias-*` / `--dsw-radius-*` 令牌，不新增 DSH Client 运行时依赖。
- **回退**：`buildQuotaToolModel` 统一收窄 `preparing / start / result` 三阶段；无 meta、meta 校验失败/被省略、`isError`、`interrupted`（显示「已停止」）、`block.call === null`（调用参数已滚出加载窗口）均回退原始「输入 / 输出」文本区；错误摘要取输出首行。历史会话无 meta 同样回退。
- **测试**：`test/tool-card.test.js`（投影、上限、脱敏、省略、解析、模型文本不变）与 `test/tool-card-render.test.js`（视图模型、各阶段渲染、回退、中英词条）；`test/client-entry.test.js` 锁定 keyed 注册与 locale 注入。

## 5. 凭据卫生（三层）

1. 凭据只经 `ctx.credentials` 解析，**只有 kind 进快照**（`credentialKind`），值只进 probe 请求头。
2. **所有**网络/seam/RPC 错误走同一个脱敏出口 `redactError(error, secret)`：先**精确字面替换**本次用到的凭据值（对任意前缀成立）→ 再模式替换（`sk-/pk-/ak-/rk-`、JWT、`hk_live_/hk_test_`、GLM `<32hex>.<8+hex>`、`Bearer …`、`key=/token:` 等）→ **最后**截断（先截断会把 secret 腰斩而逃过字面匹配）。
3. 快照/工具输出/HTTP 响应都过白名单重建（`parseSnapshot`）：只保留契约字段，任何「看起来像 secret」的未知字段无法存活；单字段有字符上限，工具文本有总量上限且截断注明。

## 6. 已知降级（有意为之）

- **供应商图标用首字母 monogram**，不是各家 logo：本插件不随包发布品牌素材（版权 + 体积），行首的方块字母是刻意的占位。参考图的 Kimi 条纹球 / z.ai Z / DeepSeek 鲸不做。
- **QwenWork 模型倍率已交付（v0.2.2，K7 重启）**：倍率**不**直连 `/algo/api/v2/model/list`（那需要 COSY 签名），也**不**自持凭据，而是读 Host 的 **LLM 注册表**——connector 把每个模型注册成 pi-ai 描述符时，已把倍率拼进 `name`/`description`（`高级 · x1.00 · 默认` / `视觉 · 1M · x1.00`，见 `dsh-qwenwork-connect/lib/models.js` 的 `displayName()`/`formatRate()`，注册点在 `lib/index.js:608`）。quota-board 通过 `ctx.llm.listModels(provider)` 读到这些**已注入宿主进程**的描述符，再把文本解析回数字（`src/host/qwenwork-multipliers.ts`）。三条约束都没破：零签名、零自持凭据、零 HTTP 绕过 trust gate。
  - 面板：倍率单独成块（标题「模型倍率」/「Model multipliers」），上限 6 行并注明截断；`0` 显示「免费」/「free」，其余 `×1.00`。
  - **倍率 ≠ 单价**：`rateMultipliers` 与 `pricing`（每 1M tokens 单价）是两个字段、两块 UI，绝不混排（否则会把"倍率"误读成"每百万 token 多少钱"）。
  - 读失败（LLM 服务缺席、connector shim 未就绪、描述符无倍率）一律降级为「无倍率」，**不影响该行的额度读数**，也不写 error 行。
- **codex 的 `resetsAt` 是插件投影的秒**，`windowStartMs` 为其反推值（估算）。
- `no-api` 的 provider 不在面板逐条列出，只给计数（它们没有可看的数字）。
