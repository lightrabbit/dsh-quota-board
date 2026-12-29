/**
 * 外部 bundle 生产构造 fixture：真实 Cordis Context + 真实 quota-board 根插件
 * 提供 `quotaAdapters` 服务，再加载本示例 Host-only 插件注册适配器；用假 fetch
 * 驱动 `QuotaService.refresh` 证明生成的插件可以注册、展示、并在卸载后消失。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import * as quotaBoardPlugin from '../../../dist/index.js'
import { QuotaService } from '../../../dist/host/quota-service.js'
import * as examplePlugin from '../src/index.js'

test('external bundle: plugin registers through ctx.quotaAdapters and produces a visible ProviderQuota row', async () => {
  const root = new Context()
  const dir = await mkdtemp(join(tmpdir(), 'quota-board-example-bundle-'))
  const originalFetch = globalThis.fetch
  try {
    await root.plugin({
      name: 'fixture-host-services',
      apply(inner) {
        inner.provide('llm', {
          listProviders: () => [{ id: 'acme-llm', name: 'Acme LLM' }],
          listConfigurableProviders: () => [],
        })
        inner.provide('credentials', {
          async readRecord() { return { kind: 'api-key', key: 'fixture-key' } },
          async resolve() { return { value: 'fixture-key' } },
        })
      },
    })
    const quotaFiber = await root.plugin(quotaBoardPlugin, { enabled: false })
    const exampleFiber = await root.plugin(examplePlugin)

    const seen = []
    globalThis.fetch = async (url, init) => {
      seen.push({ url: String(url), init })
      return new Response(JSON.stringify({
        plan: 'Acme Pro',
        remaining: 80,
        total: 100,
        unit: 'credits',
        periodMs: 86_400_000,
        resetAtMs: Date.UTC(2026, 11, 25, 0, 0, 0),
        badgeText: '×2',
        badgeTooltip: 'Acme 示例活动：当前积分消耗 ×2（纯文本说明）',
        warning: 'Acme auxiliary endpoint degraded',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }

    const service = new QuotaService(root, {
      snapshotDir: dir,
      manual: true,
      now: () => Date.UTC(2026, 11, 24, 12),
    })
    const snapshot = await service.refresh(true)
    const row = snapshot.providers.find((provider) => provider.providerId === 'acme-llm')
    assert.ok(row !== undefined, 'the example adapter must serve route acme-llm')
    assert.equal(row.status, 'ok')
    assert.equal(row.credentialKind, 'api-key')
    assert.equal(row.planName, 'Acme Pro')
    assert.deepEqual(row.windows, [{
      id: 'daily',
      label: 'Daily',
      kind: 'rate',
      usedPercent: 20,
      used: undefined,
      remaining: 80,
      limit: 100,
      currency: 'credits',
      windowLengthMs: 86_400_000,
      resetAtMs: Date.UTC(2026, 11, 25, 0, 0, 0),
      windowStartMs: Date.UTC(2026, 11, 24, 0, 0, 0),
      startIsEstimate: true,
    }].map((window) => Object.fromEntries(Object.entries(window).filter(([, value]) => value !== undefined))))
    assert.deepEqual(row.badges, [{ id: 'acme-promo', text: '×2', tooltip: 'Acme 示例活动：当前积分消耗 ×2（纯文本说明）' }])
    assert.deepEqual(row.warnings, ['Acme auxiliary endpoint degraded'])
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, 'https://api.acme.example/v1/quota')
    assert.equal(seen[0].init.headers.authorization, 'Bearer fixture-key')
    assert.equal(seen[0].init.method, 'GET')

    // 卸载示例插件 fiber：适配器自动注销，下一轮同一路由回到 no-api 占位。
    await exampleFiber.dispose()
    const after = await service.refresh(true)
    assert.equal(after.providers.find((provider) => provider.providerId === 'acme-llm')?.status, 'no-api')
    service.dispose()
    await quotaFiber.dispose()
  } finally {
    globalThis.fetch = originalFetch
    await root.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  }
})
