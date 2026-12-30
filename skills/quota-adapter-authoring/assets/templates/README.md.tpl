# {{PACKAGE}}

由 `quota-adapter-authoring` 生成的 Host-only 额度适配器 bundle。

## 元数据

- adapter id：`{{ADAPTER}}`
- 显示名：{{DISPLAY}}
- 路由：{{ROUTE_IDS_TEXT}}
- 环境变量回落：`{{ENV_NAME}}`
- rowGroup：{{ROW_GROUP_TEXT}}

## 文件

| 文件 | 作用 |
|---|---|
| `package.json` | Host-only 清单：`dsh.bundle.patch` 指向 `cordis.patch.yml`，没有 `dsh.client`，`engines.dsh` 与宿主一致 |
| `cordis.patch.yml` | Loader 插件行模板；生成工具不会自动安装或启用 |
| `src/index.js` | Cordis 入口：`inject = ['quotaAdapters']`，`apply` 中注册适配器 |
| `src/http.js` | 通用 JSON HTTP helper（signal/超时/响应上限/零凭据日志） |
| `src/adapter.js` | 主要适配逻辑：请求端点、请求头、`read()` 与 `parseQuota()` |
| `test/fixture.test.mjs` | 生产注册测试：真实 Cordis + 宿主插件 + 合成响应/假凭据 |

## 如何修改与测试

- 主要在 `src/adapter.js` 和 `test/fixture.test.mjs` 中按供应商真实接口规格编写解析逻辑与测试用例；
  如果接口需要特殊签名、OAuth、SDK 或额外请求参数，可以新增辅助模块或调整 `src/http.js` 与入口骨架，
  但保持插件入口 `inject = ['quotaAdapters']` 与通过 `ctx.quotaAdapters.register(...)` 注册的契约不变。
- 不要凭空编造供应商未提供的额度字段（缺失的剩余量、重置时间、周期等留空，由宿主投影处理）。
- 覆盖内置适配器时，外部注册与内置重叠的 `id`/`routeIds`/`baseURLRules` 不冲突、解析外部优先；
  保持被覆盖内置的 `id` 与 `match` 不变可完整接管其路由与计费族，卸载本插件后宿主自动恢复内置适配器。
  生成的测试已自动识别「覆盖内置」并在卸载断言中验证回落到原内置适配器。
- 任何真实凭据都不要写进代码、测试、README、日志或错误消息；测试使用合成假值。
- 测试通过 `DSH_QUOTA_BOARD_ROOT` 定位宿主插件包（生成时已写入默认路径，也可用环境变量覆盖），
  使用 `node --test` 直接运行，不依赖 `npm install` 现场安装依赖。

## 命令

```bash
# 在生成目录内直接运行 Node 测试（也可用 npm test）
node --test test/fixture.test.mjs

# 使用宿主插件包内置 skill 的机械验证脚本（路径替换为实际 skill 目录）
node <宿主插件包路径>/skills/quota-adapter-authoring/scripts/verify-adapter.mjs --target <生成目录>
```

完整流程与公共契约参考宿主插件包内置 skill 的 `SKILL.md` 与 `references/`。
生成的 bundle 验证通过后是否安装、何时安装由用户决定；工具本身不会自动安装插件、修改宿主或重启进程。
