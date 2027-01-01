# 发布手册：签名 tag + 人工审批 + npm 分阶段暂存与 2FA 终审

本手册参考 `dsh-session-webhook` 已上线的 CI 发布链，适配本仓的 pnpm 包管理、预构建产物布局与 npm **Staged Publishing（分阶段发布）** 安全模型。本仓的发布物为预构建 npm 包（`dist/` 已随包构建好，消费者安装后**无需现场构建**）。

正式版本发布采用 **签名版本提交、签名 annotated tag、不可变候选包（SHA-256 锁定）、GitHub 环境人工审批、npm stage publish 暂存（OIDC + provenance）、npm 侧维护者手动选择并 2FA 批准** 的多层约束；日常正式发版**禁止在开发机上直接 `npm publish`**（初始 `0.3.0-rc.1` 一次性手动首发属建包引导特例，此后不再使用）。

## 1. 一次性人工配置（只有维护者能完成）

### GitHub（已随 CI 接入配置）

1. **仓库可见性**：仓库需为 **Public**（私有仓库无法生成公开可验证的 provenance，且本仓 Environments 保护规则依赖公开仓库或付费计划）。
2. **Environments → `npm-publish`**：启用 **Required reviewers**（指定维护者 `lightrabbit`）；`Deployment branches and tags` 选择自定义 tag 策略并添加 `v*.*.*`。
3. **`github-release` Environment**：部署分支/标签策略同样限制为 tag `v*.*.*`（此环境仅授权 `contents: write` 创建 GitHub Release，无 OIDC 权限）。
4. **分支保护 `master`**：启用 **Require signed commits**、**Require linear history**、**Do not allow force pushes / deletions**（单人维护模型下普通签名提交可直接推送）。不要用 GitHub UI 的 squash/rebase 合并（会丢 SSH 签名），用本地签名提交。
5. **Tag ruleset**：`refs/tags/v*.*.*` 禁止 update（改写）和 deletion（删除）。
6. **签名公钥**：维护者的 SSH **签名公钥**（Signing key，不只是 Authentication key）必须已添加到 GitHub 账户（CI 会通过 `gh api users/<owner>/ssh_signing_keys` 拉取它离线验签）。

### npm（首次走 CI 前必须在网页配置一次）

包已经存在（`0.3.0-rc.1` 已首发），在 npmjs.com 打开 **`dsh-quota-board` → Settings → Publishing access → Trusted Publisher**，选择 **GitHub Actions** 并填写：

| 字段 | 值 |
|---|---|
| Provider | GitHub Actions |
| Organization or user | `lightrabbit` |
| Repository | `dsh-quota-board` |
| Workflow filename | `release.yml`（只填文件名，不带路径） |
| Environment name | `npm-publish`（**必须填，不能留空**） |
| Allowed actions | **`Allow npm publish` 不勾、`Allow npm dist-tag` 也不勾**（保持全不勾；`npm stage publish` 是 Trusted Publisher 默认始终允许的动作，无需任何勾选） |

> 为什么保持全不勾：这样 CI 的 OIDC 短期 token **只能把包送入暂存区**，没有权限直接公开上架或改 dist-tag；真正让版本公开上架必须由维护者本人在 npm 侧完成 **2FA（proof-of-presence）批准**。若误勾了 `Allow npm publish` 给 CI 开了直发权限，本仓脚本用的仍是 `npm stage publish`，不会直发，但建议在网页上保持最小权限不勾。

**配置完成前不要推送发布 tag。** CI 和仓库均**不保存 `NPM_TOKEN`**：审批通过后 `publish` job 才获得 `id-token: write` 换取短期 npm OIDC 身份。npm 版本不可覆盖，重发必须升版本号。

**可选推荐加固（包级 Publishing access）**：在 npm 包 Settings → **Publishing access** 中选择 **Require two-factor authentication and disallow tokens (recommended)**。这不会阻止 OIDC `npm stage publish` 与 Staged Packages 2FA 批准，但能阻止本机任何 npm token 绕过 CI 直接向这个包发版本。

### 本地签名配置

```bash
git config user.signingkey /path/to/public-signing-key.pub   # 本机已配置
git config gpg.format ssh
git config commit.gpgsign true
# 本地 git verify-commit / verify-tag 需要 allowed_signers 文件（本机已配置 gpg.ssh.allowedsignersfile）：
git config gpg.ssh.allowedsignersfile /path/to/allowed_signers
```

签名私钥只留在维护者的安全存储（如硬件密钥 / 1Password agent），**绝不能进仓库或 CI**。

## 2. 准备签名版本提交（本地执行，不自动推送）

在代码已合入 `master`、远端同步且本地 `pnpm run verify` 可跑通的状态下执行：

```bash
# 预发布版本直接写显式版本号（如当前 0.3.0-rc.1 要发 0.3.0-rc.2）：
pnpm run release:prepare -- 0.3.0-rc.2
# 也支持 patch / minor / major（如 patch 从 0.3.0 到 0.3.1；0.3.0-rc.1 到正式版 0.3.0 可直接显式写 0.3.0）：
pnpm run release:prepare -- patch
```

`scripts/prepare-release.mjs` 会依次检查：工作区干净、当前分支为 `master`、`commit.gpgsign=true` 且 `gpg.format=ssh`、远端 `master` 没有本地未包含的提交、本地新增提交与 HEAD 均签名有效；然后跑 `pnpm install --frozen-lockfile --ignore-scripts`（跳过构建脚本与重复 prepare）和 `pnpm run verify`（类型检查 + 严格 ESLint + 构建 + 全部离线测试 + 打包检查），确认本地与远端都没有同名 tag、npm registry 上该版本返回 404 未占用，再更新 `package.json` 版本号、创建 SSH 签名提交 `chore(release): 发布 vX.Y.Z` 与签名 annotated tag 并本地验签（版本号必须严格高于当前版本，禁止回退或重发同版本）。**该脚本不会自动修改 `CHANGELOG.md`**：运行前先把目标版本的 `## [X.Y.Z]` 段落写好并提交（CI 候选阶段会检查该段落存在且非空）。

审查后**严格分两步推送（必须先推 `master` 再推 tag）**：

```bash
git log --show-signature -1
git verify-tag vX.Y.Z
git push origin master
git push origin vX.Y.Z
```

发布 CI 会校验 tag 指向的提交**正好是远端 `master` 的 HEAD**（不允许游离提交或未合入代码发包），因此不要用 `--follow-tags` 一次性推送。**推送 tag 属于发版动作，agent 必须取得维护者明确授权后才可执行。**

## 3. 人工审批前确认什么

tag 只触发 `Release → candidate` job（只有 `contents: read` 权限），该 job 会：

1. 校验 tag 格式（支持 `vX.Y.Z` 与 `vX.Y.Z-rc.N`）与 `package.json` 版本一致、属于本仓库，且 `CHANGELOG.md` 含该版本的非空段落。
2. 通过 GitHub API 检查 HEAD 提交 `verified: true` 且 `reason: valid`、作者与提交者邮箱一致。
3. 拉取维护者在 GitHub 登记的 SSH Signing keys，用 `ssh-keygen` 离线验证 HEAD 提交与 annotated tag 签名，且 tag 签名者与提交者邮箱一致。
4. 确认 tag 指向远端 `master` 的 HEAD，且 npm registry 上该版本返回 **HTTP 404（未占用）**。
5. `pnpm install --frozen-lockfile --ignore-scripts` 后跑 `pnpm run verify` 全套检查，再用 `npm pack --ignore-scripts` 生成候选 `.tgz`，并对**候选包实体文件**校验必要产物、`exports` 目标、随包 skill 关键文件（`SKILL.md`、脚手架与校验脚本）、`CHANGELOG.md` 随包、README 相对链接随包可达、无 `package-lock.json` / `.env`。
6. 计算候选包 SHA-256 并上传为 Actions artifact（保留 7 天），在运行摘要中列出版本、commit、包文件名、SHA-256 与本次提交清单。

核对摘要与提交后，到 GitHub Actions 该次运行点击 **Review deployments → Approve and deploy**（`npm-publish` 环境）。点拒绝不会产生任何 npm 版本或 GitHub Release。

## 4. GitHub 批准后发生什么（送入 npm 暂存区）

- `publish` job 进入 `npm-publish` 环境，拿到 `id-token: write`。**它只下载审批前的候选 artifact**（放在工作区之外的 `${{ runner.temp }}/release-candidate`），复查 HEAD / `origin/master` / tag 均未漂移，用 `scripts/publish-candidate.mjs` 核对包名、文件名、SHA-256 与包内版本后，以固定版本 npm CLI（`npm@11.15.0`）执行 `npm stage publish <候选包> --provenance --tag latest`：**不重新构建、不安装本插件依赖、不运行任何生命周期构建脚本**。
  - **为什么显式带 `--tag latest`**：npm CLI 对 `X.Y.Z-rc.N` 预发布版本强制要求显式 `--tag`（缺失直接报错拒绝暂存）；本仓与 DSH 自身一致将 RC 放在 `latest`，保证 README 默认安装命令 `dsh plugin --profile web add dsh-quota-board` 始终装到当前版本。tag 在暂存时就写入暂存包属性且不可改（要换 tag 只能先拒绝该暂存包再重新暂存）。如需将预发布改投 `next`，只需修改 `scripts/publish-candidate.mjs` 中的 `PUBLISH_DIST_TAG` 常量并配测试。
  - **provenance 依然保留**：provenance 声明在上传暂存阶段就已用 Sigstore 签好并附在包元数据里，批准上架后正常显示 Provenance 徽章。
  - **为什么不加 `--json` 硬解析 `stageId`**：首次 CI 实跑（`0.3.0-rc.3`）发现 `npm stage publish` 已经上传成功并写入 Sigstore 后，返回的 JSON 顶层可能没有脚本预期的 `stageId` 字段，导致「已进暂存区但 job 误报失败」。因此改为由 npm 原生日志直接输出 `(staged with id ...)` 并用进程退出码判定上传成败，不再解析 npm 内部 JSON 字段。
- 脚本在退出码为 0 后从本地候选字节计算并打印 `SHASUM (SHA-1)`（供你在 npm Staged Packages 页面直接核对）与 `integrity (SHA-512)`（供上架后核对），以及中文审批指引。若 npm 上已存在同版本（说明此前已批准上架），脚本核对远端 `dist.integrity` 与发布签名是否与候选完全一致：一致则幂等跳过重复暂存，不一致则立即报错终止。
- 随后独立的 `release` job（`github-release` 环境，有 `contents: write`、无 OIDC）用**同一个候选 `.tgz`** 创建（或补齐上传）GitHub Release，附件字节与已暂存的包完全一致。Release 说明正文由 `scripts/verify-release.mjs --release-notes` 直接提取 `CHANGELOG.md` 中对应 `[VERSION]` 的段落生成（附固定的安全验证与 npm 链接尾注），不再拼接 `git log` 单行标题。注意此时 npm 版本可能尚在暂存区等你批准（Release 说明里已注明以 npm 侧 2FA 批准为准）。

## 5. 在 npm 手动选择并批准上架（第二道、也是最终生效的一步）

`publish` job 成功后，版本在 npm **Staged Packages** 中处于待审状态，**全世界用户都还装不到它**（npm registry 对该版本号仍返回 404）。由维护者本人二选一操作：

1. **网页操作（推荐，最省事）**：登录 npmjs.com → 右上角头像 → **Staged Packages**（账号设置里的 Staged Packages 标签页）。在列表里核对包名、`版本`、dist-tag（`latest`）、**SHASUM**，可与 GitHub Actions 的发布摘要与 `publish` job 日志交叉比对（页面也支持查看或下载暂存 tarball 检查）。确认无误点 **Approve** 并按提示完成 **2FA 验证**；不想要该版本则点 **Reject**（同样需 2FA，拒绝后该暂存版本被移除，若以后还想用同版本号可重新暂存，但若已批准上架则永远不能再覆盖）。
2. **CLI 操作**：在已登录维护者本人账号（有 2FA）的终端执行 `npm stage list` 找到暂存 `stageId`，再执行 `npm stage approve <stageId>` 并按提示输入 OTP（`publish` 日志里 npm 原生日志的 `staged with id <id>` 也是这个 id）。若本地默认 `npm` 低于 `11.15.0`（没有 `stage` 子命令），直接执行 `npx npm@11.15.0 stage list` / `npx npm@11.15.0 stage approve <stageId>`，或用上面的网页批准。下载暂存包检查：`npx npm@11.15.0 stage download <stageId>`。

批准完成后验证：

```bash
npm view dsh-quota-board@<版本> dist.integrity   # 应与暂存日志中的 integrity 完全一致
npm view dsh-quota-board dist-tags --json
```

## 6. 边界与故障处理

- **候选包位置红线**：下载 artifact 的目标目录必须在仓库工作区之外。`actions/checkout` 会先清空工作区，历史上同类发布链曾因把候选包放进工作区、后续 checkout 清掉目录而 ENOENT。
- **tag 不可改写**：`v*.*.*` ruleset 禁止删除与更新 tag。若推错了代码或版本号：到 Actions **拒绝审批**（未批准则不会暂存任何东西），确认 CI 未在跑后如需清理错误 tag 由维护者人工在网页处理；不要试图原地覆盖已发布 npm 版本，代码问题通过新的签名版本修复。
- **已暂存未批准时重复跑 job 会冲突**：暂存版本与已发布版本**共用同一版本号唯一索引**。如果一个版本已经 stage 进暂存区但还没在 npm 批准，你又手动 Re-run 了 GitHub Actions 的 `publish` job，第二次 `npm stage publish` 会因版本号已被暂存而失败——**这不是 bug，不要反复重跑**。直接到 Staged Packages 批准已有暂存包即可（批准后若再重跑 `publish` job，会因 registry `integrity` 一致而幂等跳过并自动补齐 GitHub Release）。
- **「包已进暂存区但 job 报错」的安全收口顺序（`0.3.0-rc.3` 实测先例）**：先看公开 registry 是否 404 与 npm Staged Packages 里是否已有该版本。若**已在暂存区但 job 因脚本后处理误报错**，正确顺序是：
  1. 本地修好脚本只 `commit` **先不 push 到 `master`**（因为重跑 `publish` 前的防漂移检查要求 `origin/master` 仍等于原 tag 的提交）；
  2. 维护者去 npm Staged Packages 核对 SHASUM 后 2FA **Approve 上架**；
  3. 在 GitHub Actions 对原 run 点 **Re-run failed jobs**（或 API `POST .../actions/runs/<id>/rerun-failed-jobs`）：`publish` 重跑走「npm 已有同 integrity 版本」幂等分支直接成功，随后 `release` 自动补齐 GitHub Release，整条 run 变绿；
  4. 确认 run 全绿后，再把本地修好的脚本提交 `git push origin master`。
  同理若 **candidate 阶段失败**（如 `0.3.0-rc.2` 因测试清理 `ENOTEMPTY` 抖动失败，未进入暂存也未发 npm），tag 因防改写 ruleset 不可移动，应修好代码后升下一个版本号（如 `0.3.0-rc.3`）重新走流程，npm 上跳过未使用的 `rc` 号属正常情况。
- **npm 侧 Trusted Publisher 未配好导致 `publish` 失败**：npm 上不会产生该版本也不会占用暂存位。**先不要动 tag**，去 npm 包设置里按第 1 节配好 Trusted Publisher（保持 Allowed actions 全不勾）；若此期间 `origin/master` 仍停在该 tag 对应的提交未前进，可直接在 GitHub Actions 里 **Re-run failed jobs** 重跑 `publish`（复用原候选 artifact）；若 `master` 已有新提交，防漂移检查会拦住重跑，此时升一个新版本号重走流程。
- 发布只交付 npm 包与 GitHub Release，**不会自动安装到任何 DSH profile，也不会重启宿主进程**。
- 发布后人工核对：`npm view dsh-quota-board@<版本> dist.integrity` 与 npm 页面 provenance 徽章、`npm audit signatures`、GitHub Release 附件 SHA-256、tag 与 commit 的 `Verified` 状态。
