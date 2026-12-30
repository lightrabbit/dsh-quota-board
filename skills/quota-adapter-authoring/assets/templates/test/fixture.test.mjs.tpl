/**
 * 生成的 Host-only 适配器 bundle 的生产注册测试夹具。
 *
 * 在本机宿主包中把真实的 dsh-quota-board 根插件加载进真实的 Cordis Context，
 * 再加载本生成的插件，用假 fetch 驱动 QuotaService。
 * 合成凭据用来证明宿主绝不持久化、也不回显它；
 * 实现真实 API 时，把合成响应测试夹具与断言
 * 替换成供应商文档规定的结构。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire, register } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as generatedPlugin from '../src/index.js'
import {
  ADAPTER_ID,
  DISPLAY_NAME,
  ENDPOINT,
  ROUTE_IDS,
  ROW_GROUP,
} from '../src/adapter.js'

const HOST_ROOT = process.env.DSH_QUOTA_BOARD_ROOT ?? {{HOST_ROOT_JSON}}
const hostRequire = createRequire(pathToFileURL(join(HOST_ROOT, 'package.json')))
const cordisUrl = process.env.QUOTA_ADAPTER_CORDIS_URL
  ?? pathToFileURL(hostRequire.resolve({{CORDIS_PACKAGE_JSON}})).href
const hostManifest = JSON.parse(await readFile(join(HOST_ROOT, 'package.json'), 'utf8'))
const rootExport = hostManifest.exports?.['.']
const hostEntryRel = (typeof rootExport === 'string' ? rootExport : rootExport?.default) ?? hostManifest.main ?? './dist/index.js'
// 安装后的宿主包以 peerDependencies 声明宿主核心包（由 DSH Loader 在运行期注入），
// 在纯 Node 子进程里 import 宿主 dist/ 时，若 profile 未放 peer 软链接会解析不到。
// 这里注册一个轻量 ESM 解析兜底：先试默认解析，仅失败时才从宿主包与 cordis 的祖先目录解析，
// 并把 cordis 根导入统一指向同一个 cordisUrl，确保全进程只有一份 cordis 实例。
const ancestorUrls = []
const collectAncestors = (startDir) => {
  let current = resolve(startDir)
  for (;;) {
    const url = pathToFileURL(current + '/').href
    if (!ancestorUrls.includes(url)) ancestorUrls.push(url)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
}
collectAncestors(HOST_ROOT)
collectAncestors(dirname(fileURLToPath(cordisUrl)))
collectAncestors(process.cwd())
for (const extra of (process.env.QUOTA_ADAPTER_MODULE_ROOTS ?? '').split(process.platform === 'win32' ? ';' : ':')) {
  if (extra !== '') collectAncestors(extra)
}
// PATH 上的 dsh 可执行文件指向真实的宿主安装目录，其 node_modules 下有宿主提供的全部 peer 包。
for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
  if (dir === '') continue
  const binPath = join(dir, process.platform === 'win32' ? 'dsh.cmd' : 'dsh')
  try {
    if (existsSync(binPath)) collectAncestors(dirname(realpathSync(binPath)))
  } catch {}
}
const loaderSource = [
  `const cordisPkg = ${JSON.stringify({{CORDIS_PACKAGE_JSON}})};`,
  `const cordisTarget = ${JSON.stringify(cordisUrl)};`,
  `const roots = ${JSON.stringify(ancestorUrls)};`,
  'export async function resolve(specifier, context, nextResolve) {',
  '  if (specifier === cordisPkg) return { url: cordisTarget, shortCircuit: true };',
  '  try { return await nextResolve(specifier, context); } catch (err) {',
  '    if (!specifier || specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("file:") || specifier.startsWith("node:")) throw err;',
  '    for (const parentURL of roots) {',
  '      try { return await nextResolve(specifier, { ...context, parentURL }); } catch {}',
  '    }',
  '    throw err;',
  '  }',
  '}',
].join('\n')
register('data:text/javascript;charset=utf-8,' + encodeURIComponent(loaderSource), import.meta.url)
const { Context } = await import(cordisUrl)
const quotaBoardPlugin = await import(pathToFileURL(join(HOST_ROOT, hostEntryRel)).href)
const { QuotaService } = quotaBoardPlugin

const SYNTHETIC_KEY = 'fixture-key-not-a-real-secret'
const NOW = Date.UTC(2026, 0, 1, 0, 0, 0)
const RESET_AT = Date.UTC(2026, 0, 2, 0, 0, 0)

/** 生成的占位适配器的合成响应体。 */
function syntheticQuotaBody() {
  return {
    remaining: 80,
    limit: 100,
    unit: 'credits',
    periodMs: 86_400_000,
    resetAtMs: RESET_AT,
  }
}

test('generated bundle: registers through real Cordis, reads once and unloads', async () => {
  const root = new Context()
  const dir = await mkdtemp(join(tmpdir(), 'quota-adapter-generated-'))
  const originalFetch = globalThis.fetch
  try {
    await root.plugin({
      name: 'generated-fixture-host',
      apply(inner) {
        inner.provide('llm', {
          listProviders: () => ROUTE_IDS.map((id, index) => ({
            id,
            name: index === 0 ? DISPLAY_NAME : id,
          })),
          listConfigurableProviders: () => [],
        })
        inner.provide('credentials', {
          async readRecord() { return undefined },
          async resolve() { return { value: SYNTHETIC_KEY } },
        })
      },
    })
    const quotaFiber = await root.plugin(quotaBoardPlugin, { enabled: false })
    // 在加载本外部插件前记录各目标路由原有的解析结果：
    // 若目标路由本来就有内置适配器，本插件就是「外部覆盖内置」，卸载后应回落到原内置而非 no-api。
    const registry = root.get('quotaAdapters')
    const beforeAdapters = new Map(ROUTE_IDS.map((id) => [id, registry.resolveAdapter(id)]))
    const unadaptedRoutes = ROUTE_IDS.filter((id) => registry.resolveAdapter(id) === undefined && !registry.isFamilyOnlyRoute(id))
    const adapterFiber = await root.plugin(generatedPlugin)

    const seen = []
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), init })
      return new Response(JSON.stringify(syntheticQuotaBody()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const service = new QuotaService(root, {
      snapshotDir: dir,
      manual: true,
      now: () => NOW,
    })
    const snapshot = await service.refresh(true)
    const effectiveAdapter = registry.resolveAdapter(ROUTE_IDS[0])
    assert.notEqual(effectiveAdapter, undefined, 'generated adapter must be registered')
    for (const id of ROUTE_IDS) {
      assert.equal(registry.resolveAdapter(id), effectiveAdapter, `route ${id} must resolve to the external adapter (override included)`)
    }
    if (ROW_GROUP !== null) {
      assert.equal(snapshot.providers.length, 1, 'rowGroup routes produce one provider row')
    } else {
      assert.equal(
        snapshot.providers.filter((provider) => ROUTE_IDS.includes(provider.providerId)).length,
        ROUTE_IDS.length,
        'non-rowGroup routes each produce their own provider row',
      )
    }
    const targetRows = snapshot.providers.filter((provider) => ROUTE_IDS.includes(provider.providerId))
    const expectedDisplay = ROW_GROUP !== null && ROUTE_IDS.length > 1
      ? `${DISPLAY_NAME} (${ROUTE_IDS.join(' / ')})`
      : undefined
    for (const row of targetRows) {
      if (expectedDisplay !== undefined) assert.equal(row.displayName, expectedDisplay)
      assert.equal(row.status, 'ok')
      assert.equal(row.credentialKind, 'env')
      assert.equal(row.windows.length, 1)
      assert.equal(row.windows[0].kind, 'rate')
      assert.equal(row.windows[0].usedPercent, 20)
      assert.equal(row.windows[0].windowLengthMs, 86_400_000)
      assert.equal(row.windows[0].resetAtMs, RESET_AT)
    }
    const expectedCalls = ROW_GROUP !== null ? 1 : ROUTE_IDS.length
    assert.equal(seen.length, expectedCalls, 'rowGroup routes read once; non-group routes read once per route')
    for (const call of seen) {
      assert.equal(call.url, ENDPOINT)
      assert.equal(call.init.method, 'GET')
      assert.equal(call.init.headers.authorization, `Bearer ${SYNTHETIC_KEY}`)
    }
    assert.equal(JSON.stringify(snapshot).includes(SYNTHETIC_KEY), false)
    assert.equal((await readFile(service.snapshotPath, 'utf8')).includes(SYNTHETIC_KEY), false)

    // 卸载生成的插件 fiber 会自动注销它注册的适配器：
    // 覆盖内置的路由回落到原内置适配器；原本无适配器的路由回到 no-api。
    await adapterFiber.dispose()
    const after = await service.refresh(true)
    for (const id of ROUTE_IDS) {
      assert.equal(registry.resolveAdapter(id), beforeAdapters.get(id), `route ${id} must fall back to pre-load resolution after unload`)
    }
    assert.deepEqual(
      after.providers
        .filter((provider) => unadaptedRoutes.includes(provider.providerId))
        .map((provider) => [provider.providerId, provider.status])
        .sort(),
      unadaptedRoutes.map((id) => [id, 'no-api']).sort(),
    )
    assert.equal(seen.filter((call) => call.url === ENDPOINT).length, expectedCalls, 'the unloaded external endpoint is not called again')
    assert.equal(ADAPTER_ID.length > 0, true)
    assert.equal(ROW_GROUP === null || typeof ROW_GROUP === 'string', true)
    service.dispose()
    await quotaFiber.dispose()
  } finally {
    globalThis.fetch = originalFetch
    await root.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
