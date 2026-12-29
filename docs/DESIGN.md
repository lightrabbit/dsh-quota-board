# dsh-quota-board 设计基线 v1（历史记录）

> 本文是初版（v1）设计基线与关键取舍的历史记录，保留 `§1`–`§9` 章节编号以兼容源码注释中的
> `docs/DESIGN.md §...` 引用。早期内置的部分取数方案后续已重构或拆分为外部适配器，正文已作脱敏与过时标注。
>
> **现行事实以这三份文档为准**：安装与功能说明见 `README.md`，当前实现细节见 `docs/DETAIL.md`，
> 供应商适配器公开契约见 `docs/ADAPTERS.md`。冲突时以后者为准。

## 1. 目标与裁决

TypeScript DSH 插件，覆盖本机所有已配置供应商的额度/余额：agent 工具 `query_model_quota` + DSH 0.3.0 会话侧边栏（会话面板）中的额度分栏（行内进度条 + 配速线）。

**裁决 D1（取数架构）**：host 半自建适配器层，**不做 dsh-usage 的纯代理**。理由：需要独立完整的供应商适配与工具能力，且部分订阅/积分源早期第三方插件覆盖不到；工具不能依赖第三方面板插件存活。早期参考了 `dsh-usage` 的公开端点解析经验，后续已演进为公开适配器契约（见 `docs/ADAPTERS.md`）。

**裁决 D2（codex 取数）**：优先**复用 codex 插件 RPC** `POST /api/codex-subscription/usage`（`connection.fetch` 注册、带宿主连接栅栏、返回浏览器安全投影、refresh 责任在 provider 侧）。host 侧通过 `ctx.connection` 的共享 fetch handler 调用；RPC 不可用（插件未装/未登录）时回落「无凭据」状态，**不自己实现 OAuth refresh**（避免与供应商插件抢 `refresh_token` 轮换）。

**裁决 D3（qwenwork 取数）**：复用 `dsh-qwenwork-connect` 的凭据衔接导出（`fetchQuota`/`getAccountContext`）。⚠️ 该衔接层动态加载，**必须在宿主进程内、插件已接线后**调用；host 半用动态 `import()` 解析当前插件所属 profile 的 `node_modules` 包路径。模型倍率读取宿主 LLM 注册表已注册的描述符，**不自行复刻签名**。

**裁决 D4（早期内部计费源取数 —— 已外置，不在主仓内置）**：初版曾内置过某一特定部署环境的第三方额度源直连逻辑；因其端点与凭据强绑定特定部署环境，后续版本已从主仓移除并拆分为独立 Host-only 适配器插件。此决策留作演进记录，主仓不再包含相关端点或凭据约定。

**裁决 D5（会话侧边栏分栏）**：面板注册到 DSH 0.3.0 的 `conversation.session.panel.section`（`id: quota-board`，`order: 50`，标题随 locale），由会话面板统一提供浮层/停靠容器、标题折叠与拖拽排序；行使用面板的 `data-session-panel-row` 行标记。**不**再用 `shell.overlay` FAB/浮窗，也**不**走 DOM 注入路线。

**裁决 D6（hmr，已被后续机制取代）**：早期开发曾把本仓 `dist` 追加进 profile 被动 watcher 的 `hmr.config.root`。当前推荐做法见下文 `§7` 与 `README.md`（先构建，再用 `plugin_manager` 触发 profile recomposition，不把构建产物目录挂进被动源码监听）。

## 2. 供应商覆盖与取数入口

| providerId | 窗口语义 | 入口 | 状态 |
|---|---|---|---|
| deepseek / deepseek-official | balance CNY | 内置适配器 `GET api.deepseek.com/user/balance` | 现行 |
| moonshotai-cn / moonshotai | balance CNY/USD | 内置适配器 | 现行 |
| openrouter / zenmux / siliconflow(-cn/-intl) | balance USD/CNY | 内置适配器 | 现行 |
| kimi-coding | rate 5h+week | 内置适配器 `GET api.kimi.com/coding/v1/usages` | 现行 |
| zai-coding-cn / zai / zai-coding | rate 5h+week(+month) | 内置适配器，**raw key 无 Bearer** | 现行 |
| minimax-cn / minimax | rate 5h(+week) | 内置适配器，响应是剩余% ⇒ `100-remaining` | 现行 |
| opencode-go | rate 5h/week/month | 内置适配器；percent==0 时丢弃 resetsAt | 现行 |
| openai-codex | rate 按 limit_window_seconds | **复用 RPC**（D2） | 现行 |
| qwenwork / qwenwork-intl | **balance 积分池，无重置** | **复用凭据衔接层**（D3） | 现行 |
| 外部适配器插件（如独立拆出的供应商适配器） | 由适配器契约声明 | 经 `quotaAdapters` 注册（`docs/ADAPTERS.md`） | 现行 |
| anthropic / 其余无接口者 | 占位 `no-api` | 不造假数字 | 现行 |

凭据链：`credentials.readRecord(credentialKey('llm-pi-ai', provider))` → api-key/grant → env 回落（`apiKeyEnv`，DeepSeek 默认 `DEEPSEEK_API_KEY`）→ none。codex 另兼容 `refs.OPENAI_CODEX_SUBSCRIPTION_OAUTH` 与 `records['codex-subscription/accounts']`，accountId 字段 **`accountId` 与 `chatgpt_account_id` 都认**（pi-ai 写 `accountId`）。

## 3. 数据契约（host → client / tool 共用）

```ts
interface QuotaWindow {
  id: string;              // '5h' | 'week' | 'month' | '7d' | 'balance' | …
  label: string;
  kind: 'rate' | 'balance';
  usedPercent?: number;    // 0..100 已用口径（100=用尽），与 OpenChamber 一致
  remaining?: number;
  limit?: number;
  currency?: string;       // 'CNY'|'USD'|'credits'
  windowStartMs?: number;
  startIsEstimate?: boolean; // 反推的起点标 true；适配器上报真实起点为 false
  resetAtMs?: number;
  windowLengthMs?: number;
  blocked?: boolean;
}
interface ProviderQuota {
  providerId: string;
  displayName: string;
  planName?: string;
  status: 'ok' | 'error' | 'no-api' | 'no-credential';
  error?: string;          // 脱敏摘要（providerErrorMessage 形状）
  credentialKind?: 'api-key' | 'env' | 'oauth' | 'none'; // 只给种类不给值
  windows: QuotaWindow[];
  pricing?: { model: string; inputPer1M: number; outputPer1M: number; cacheReadPer1M?: number; unit: string; source?: string }[];
  rateMultipliers?: { model: string; rate: number }[];   // qwenwork 倍率，≠单价
  fetchedAtMs: number;
}
interface QuotaSnapshot { version: 1; generatedAtMs: number; providers: ProviderQuota[]; }
```

### 3.1 窗口起点与配速线（核心数学）

- `pace = clamp((now - windowStartMs) / (resetAtMs - windowStartMs), 0, 1)`；仅 `kind==='rate'` 且 start/reset 齐全且 reset>start 时画线。
- **起点来源优先级**：① 适配器明确上报的真实起点（`startIsEstimate: false`）；② 其余按 `resetAtMs - windowLengthMs` 反推（`startIsEstimate=true`）。
- **窗口长度来源**：codex 用 `limit_window_seconds` 原值（**±5% 容差匹配标签**，⛔ 按位置假定 primary=5h——实测 primary 常是周窗口）；kimi 用 `window.duration+timeUnit`；GLM 用 unit 码 {3:5h,5:month,6:week}；minimax/opencode 硬编码 5h/week/month。**保留秒数原值进 windowLengthMs，别只存分类 key**。
- qwenwork **不画线不画倒计时**（无重置语义）；`next_due_date` 是套餐到期≠额度重置，不填 resetAt。
- `usedPercent/100 > pace` ⇒ 警示色（主题令牌见 §6）。
- 百分数口径：qwenwork `quota/usage.total_usage_percentage` 是 **0..1 比例**，须 ×100；凭据衔接层返回的 `usedPercentage` 为 0..100 整数时，需要精确小数按 `used/total*100` 自算。

### 3.2 快照与刷新

- 落盘 `$DSH_HOME/dsh-quota-board/snapshot.json`，原子写（tmp+rename），同一服务内按调用顺序串行化，较旧写入不能晚于注销结果覆盖文件。
- 后台全量兜底轮询为**固定间隔** `pollIntervalSec`（schema 默认 **900s = 15 分钟**供应商友好默认，`pollIntervalDelayMs` 收敛到 30–3600s）：每轮 `poll` 完成（含持久化）后再排下一次，不看用量百分比、不做失败 5s 退避。
- 模型活动驱动定向刷新：监听官方 `'llm/stream'`（`{ global: true }`），流开始与流结束/异常/提前关闭（`finally`）各上报一次 `options.provider` 给 `ActivityThrottle`（按 canonical 行组 key 节流 `activityThrottleSec` 默认 **60s** + 防抖 `activityDebounceSec` 默认 **60s**，公开发布防上游压力）。钩子同步返回 `next()` 包装流、绝不 await 配额读取，回调异常隔离不影响模型流。定向刷新只跑匹配 `RouteGroup`（共享 `rowGroup` 合并读一次写回一行），走 `commitSnapshot`（递增 revision 唤醒长轮询）+ 串行 `persist`，不打乱后台定时器；`pause()`/`dispose()`/注册表变更会清理活动定时器并中止在途定向读取，提交前校验 `registryEpoch` 防过期写入。
- 凭据 none ⇒ 不探测、快照重置为仅状态（关键行为）；token 过期保留旧值+error 标 stale。

## 4. agent 工具

- `query_model_quota`，`ctx.tools.register(defineTool(...))`（`@deepseek-ai/dsh-tools`）。
- 参数：`provider?: string`（省略=全部有读数行）、`refresh?: boolean`（默认 false 读快照）、`include_unconfigured?: boolean`（默认 false 隐藏无凭据/无接口占位行）、`include_pricing?: boolean`（默认 false 隐藏价格与倍率明细）。
- 输出有界：每供应商摘要行 + 窗口明细 + 截断注明；价格默认每个供应商最多 20 行，指名单一供应商时最多 40 行；⛔ 凭据值/cookie/token 不进输出（详见 `docs/DETAIL.md` §4c、§4e）。
- host 根注册，全会话可见；只读。

## 5. HTTP 路由与栅栏

- `GET /api/dsh-quota-board/overview`、`POST /api/dsh-quota-board/refresh`。
- overview 返回 `ETag: "quota-N"`；相同 `If-None-Match` 的 GET 最长持有 15s，revision 变化立即 200，超时 304。body 保持 wire v1，不新增 WS/SSE；client dispose abort 请求，host dispose/req close 释放 waiter。
- 栅栏第一版写对：`ctx.get('connection', false)` → `requestRejection({headers})` 非 undefined 即拒；Host 缺席退 loopback。⛔ 服务键不是 `'client-connection'`。测试含防假绿断言（bundle 必须用 `'connection'`）。
- client 取数用**文档相对路径** `api/dsh-quota-board/overview`（无前导 `/`，兼容 GUI 的 `<base href="./">` 子路径部署）。

## 6. UI（client 半）

- 会话面板分栏：`conversation.session.panel.section`，`id: quota-board`，`order: 50`，`label` 为函数（locale 切换后由面板重新求值）；不再有 `shell.overlay` FAB、拖拽、Escape/外点关闭。
- 供应商行沿用会话面板原生的 `data-session-panel-row` 行标记，与「环境」分栏对齐：供应商标题行保留 `body`/`icon`/`content`/`trailing`（monogram 保留），balance 行保留 `body`/`icon`/`lines`/`content`/`detail`/`trailing`（balance 只显示金额，无条无线；rate/balance 窗口行均不渲染 Swatch 圆点，`icon` 保留为空 16px 占位，窗口名与 bar 左侧位置不变）；**rate 窗口行为单行**：`body` 内是空 `icon` + 窗口名（`content`，`flex:none`）+ 重置时间原生 `<button type="button">`，`trailing` 是百分比（`flex:none`），去掉 `lines`/`detail` 双行结构。重置文本是唯一弹性收缩项（`min-width:0` + 单行省略），不得横向溢出；不做容器查询或双行 fallback。窗口下方仍是进度条 + 配速线（2px 竖线，pace 位置；bar `margin: 0 6px 4px 30px`，相邻供应商分隔 `margin-top/padding-top: 1px`），blocked/pace/超配速/ARIA 保留，字号不变。点击任一重置按钮经 `QuotaPanel` 的单一 state 全局切换绝对（默认，行内短格式 `12/23 00:37 重置`）与相对（zh `N 天 N 小时后重置`，不足一天用小时/分钟；en 自然英文 `resets in …`）模式，所有行同步，`dsh-quota-board.reset-time-mode.v1` 持久化；`onToggleResetTimeMode` 在 `ProviderBlockProps`/`QuotaRowProps` 均为必填；两种模式的 `title` 都放含星期的完整绝对时间，无有效 `resetAtMs` 时保持纯文本 `noReset`（单次 `validResetDate` 校验）。倒计时复用现有 10s `nowMs` tick 与 `formatCountdown` 的边界语义（`formatRelativeCountdown`）。供应商标题行是 aria accordion，折叠状态持久化（`aria-expanded`/`aria-controls`/caret 不变）。**折叠时**在标题行 `trailing` 的 caret 前显示最多 2 个有可读数值的窗口摘要（`provider.windows` 原顺序，跳过无值窗口）：`rate` 与当前 `mode` 的 `rowAxisView(window, nowMs, mode).fillPercent` 一致，`balance` 复用 `formatAmount`；`·` 紧凑分隔，超过 2 个有效值追加 `+N`（`N = 有效值数 − 2`），无有效值不渲染空摘要。披露放在可命中且有无障碍名称的标题行 `button` 上：折叠且有摘要时 `button` 的 `title`/`aria-label` 含展开动作、provider 名与**全部**有效窗口的 `窗口名=值`（`+N` 未行内展示的项也列全）；trailing 摘要容器标 `aria-hidden="true"` 作纯视觉展示、不带 `title`/`aria-label`（trailing `pointer-events: none` 下摘要自身 title 悬停不可达、generic span aria-label 不被 AT 命名；不给摘要 `pointer-events: auto` 以免制造按压死区）。展开时 `button` 维持原折叠提示且不覆写 `aria-label`；展开时摘要不渲染；超配速/用尽值复用 `data-over-pace` 红态。窄栏优先省略 provider 名（`min-width: 0` + ellipsis），摘要与 caret `flex: none` 不被挤没且不横向溢出。**面板头部不再渲染 `provider.planName`**（非当前模型/effort）并移除其死 CSS，但 core 字段、采集与 agent 工具输出仍保留 `planName`。
- 主题**只用解析后的 `--dsw-alias-*` 令牌**：进度条底槽用侧边栏同款 `border-l2` 细线色（亮/暗都可见）、填充 `state-business-primary`、超配速 `state-error-primary`、配速线 `label-primary`（侧边栏主文字色，亮/暗主题都清晰）；provider 身份色是唯一的数据色。CSS 以字符串 `<style>` 内联（无 ctx.styles）。
- locale zh/en，`meta.title/description` 供 Plugin Manager。
- 分栏正文头部有刷新按钮 + 「x 秒前」+ 两个独立的读数开关（用量/剩余 × 完整/配速）；client 从加载起先读快照再持续条件长轮询，变更即时返回、15s 无变化 304，异常回落 30s。空板仅回退路径按 3s 有界重试（≤10 次）。host 快照路由只读内存，不产生供应商网络请求。

## 7. 工程约定

- 源码位于仓库根目录：`tsc` 直出 host ESM（`tsconfig.build.json` exclude `src/client`）+ esbuild 打 client 单文件（`scripts/build-client.mjs`，React 四件套 external、bundle id == 包名、产物原子替换）。lint 与格式化规则见根目录 `eslint.config.mjs` 与 `AGENTS.md`。
- 测试 `node --test 'test/**/*.test.js'`（`npm test` 先 build）；纯函数模块无 React 可单测；分栏行标记与主题令牌由渲染标记测试与 bundle 守卫覆盖。
- 依赖落 bundle 自己 `node_modules`（`pnpm install`）；`dist` 每个运行时外部导入必须在 `peerDependencies` 或 `dependencies` 声明。
- 本地 link 安装改代码后：先构建，再用有管理权限的会话调 `plugin_manager` `set_plugin`（`enabled: true`）触发重载；`package.json` manifest 字段（`exports`/`dsh.*`）改动或确需重启宿主进程时，**必须由维护者统一安排重启，agent 不得自行重启共享进程**（见 `AGENTS.md`）。

## 8. 与旧插件关系

dsh-usage / status-board / codex-subscription / qwenwork-connect 均保留不动；路由独立命名空间。旧 dsh-usage 去留听用户终验后决定。

## 9. 实现者必修坑清单

1. codex 窗口按秒数±5% 匹配，不按位置；保留 `limit_window_seconds` 原值。
2. GLM raw key 无 Bearer；MiniMax 剩余%取反；OpenCode percent==0 丢 resetsAt。
3. 外部适配器取数经验：上游金额字段与单位可能变体（须核实，不硬编码猜测），分页与数组参数按上游契约传值。
4. qwenwork 两站凭据/模型 key 不互通；百分数 0..1 vs 0..100 不混用；凭据衔接层须在宿主进程内调用。
5. codex accountId 双键兼容；refresh 不自己做（D2）。
6. 凭据统一走 `ctx.credentials`，不手写读配置文件；值零泄漏。
7. 只读探测：禁止调用供应商写接口、配置变更接口或额度消费接口（如 Codex 额度消费接口）。
8. 信任栅栏服务键 `'connection'`；保留防假绿测试。
9. client 请求用无前导 `/` 的相对路径；React 不打进产物；Client 工厂外不依赖宿主模块 `require`。
10. token 名字≠解析值，选主题色前核对实际计算值。
