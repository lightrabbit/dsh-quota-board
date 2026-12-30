# 验证与凭据零回显规则（参考）

## 1. 常用命令

设 `SKILL_DIR` 为本 skill 的资源目录（Base directory），`TARGET` 为你选择的新输出目录：

```bash
# 生成一个全新 Host-only bundle（替换尖括号中的元数据；无需 cd 进 skill 目录）
node "$SKILL_DIR/scripts/init-adapter.mjs" \
  --target "$TARGET" \
  --package <package-name> \
  --adapter <adapter-id> \
  --display "<display-name>" \
  --route <route-id> \
  --env <ENV_NAME>

# 在生成目录直接运行 Node 测试（无需 npm install，也可用 npm test）
cd "$TARGET"
node --test test/fixture.test.mjs

# 执行完整机械验证（内部已包含上述测试）
node "$SKILL_DIR/scripts/verify-adapter.mjs" --target "$TARGET"
```

共享账户多路由时，init 追加重复 `--route`（或逗号分隔的列表）和 `--rowGroup <group>`；
生成测试会检查一次 read、一行输出与卸载注销。

**覆盖内置适配器时**：`--adapter` 传被覆盖内置的 `id`。如果内置有多条 `routeIds` 但本身
**没有** `rowGroup`（各路由独立成行），不要为了绕过 init 的「多 `--route` 必填 `--rowGroup`」
保护而编造 `rowGroup`——可以先用一条主 `--route` 生成骨架，再在 `src/adapter.js` 中把 `ROUTE_IDS`
与 `match`（含 `baseURLRules`、`familyOnlyRouteIds` 等）直接改为该内置适配器的完整声明。
生成模板测试按 `ROW_GROUP` 是否为 `null` 自动适配「一次合并读取」或「每路由一次读取」，
并按加载前是否已有内置适配器自动验证卸载后是回落到内置还是回到 `no-api`。

## 2. init 的安全拒绝行为

- 只接受 `--target`、`--package`、`--adapter`、`--display`、`--route`、`--env`、
  `--rowGroup`；未知参数或缺少必填项直接失败（非零退出码）。
- `--target` 已存在且非空时**默认拒绝覆盖**；不会删除已有内容。空目录可用；请换新目录。
- `--target` 位于宿主插件包目录内部（例如已安装的 `node_modules/...` 包目录内）时拒绝，
  防止污染或破坏已安装的插件；放到工作区或用户目录下的独立位置即可。
- 多个 `--route` 未给 `--rowGroup` 时拒绝，避免把共享账户误拆成多行。
- init 只注入包/适配器/显示名/路由/env/rowGroup/目标元数据与宿主包路径、peer 依赖范围；
  生成清单同时携带与宿主一致的 `engines.dsh`（供 DSH 安装门禁按 DSH 版本校验；门禁不读 `engines.node`）；
  模板里的端点与响应形状只是合成占位，必须由创作者按目标供应商真实接口规格替换。

## 3. verify 的机械检查

`scripts/verify-adapter.mjs --target <dir>` 只读取宿主包做校验，不改生成项目、不安装插件：

1. 定位宿主插件包根（优先环境变量 `DSH_QUOTA_BOARD_ROOT`，否则从脚本位置向上查找含
   `package.json` 和 `dist/index.js` 的插件包目录；传入路径必须含这两样，防止误指到日志目录）；
2. target 存在且不在宿主插件包目录内部；必需文件齐全
   （`package.json`、`cordis.patch.yml`、`src/index.js`、`src/http.js`、`src/adapter.js`、
   `test/fixture.test.mjs`、`README.md`）；
3. Host-only manifest 合法：有 `dsh.bundle.patch`、无 `dsh.client`；
4. 对生成目录所有 `.js/.mjs/.cjs` 运行 `node --check`；
5. 扫描生成目录文本里的**凭据形态**（只报告文件/行号和规则名，不打印命中的值）：
   常见前缀 key、JWT、平台 `hk_` 形态、云 AK、私钥头、字面量 `Bearer <长值>` 等；
   命中即失败，要求改成运行时 `ctx.credential`/占位符或合成假值；
6. 直接用当前 Node 运行 `node --test test/fixture.test.mjs`（不依赖系统是否安装 `npm`），
   并向子进程传入 `DSH_QUOTA_BOARD_ROOT` 与预先解析好的 Cordis 模块 URL；
7. 测试运行前后只对宿主插件包的 **`dist/` 和 `skills/` 子目录**计算文件哈希并比较；任何变化都失败。
   只哈希这两个运行目录，不会去扫 `$DSH_HOME` 或 profile 里的会话日志与状态文件。

verify 不访问网络、不读取真实凭据、不安装生成插件、不调用 plugin_manager、不重启宿主。
失败时修改生成目录中的实现或测试后重跑，不要修改 verify 脚本或绕过检查。

## 4. 凭据零回显规则

- 生成项目、测试 fixture、README、日志、错误和测试输出中都不能出现真实凭据；
  测试使用固定的合成假值（例如 `fixture-key-not-a-real-secret`），只用于证明宿主不持久化它。
- 适配器只通过 `ctx.credential.key` 在请求头/请求内使用凭据；不要写入文件、打印、
  放进 `warnings`/`badges`/错误消息或抛出的异常文本。
- HTTP helper 的错误只描述网络/超时/状态码；不要回显请求头、请求体或原始错误正文。
- 宿主快照只保存 `credentialKind`；测试必须断言 `JSON.stringify(snapshot)` 和
  `snapshot.json` 文件不含合成凭据值。

## 5. 完成标准

- 生成项目的测试通过（真实 Cordis 注册测试：一条/一组合并行、外部覆盖生效、卸载后回落到加载前解析、凭据零回显）；
- `node scripts/verify-adapter.mjs --target <dir>` 退出码 0；
- 目标位于宿主插件目录之外的独立目录，未覆盖已有文件；代码中的接口字段来自真实规格而非编造。
