import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { serve } from '../server.ts'
import { projectModels } from '../src/gateway.ts'

// This check needs an existing local binding and Edge. Never approve a model call.
test('Edge allocation preview rejects over-budget plans and returns to manual routing', async () => {
  const targets = projectModels()
  assert.ok(targets.length, 'Install a local model before running the optional preview test')
  const source = { kind: 'manual', updatedAtMs: 1, method: 'test fixture only' }
  const profiles = targets.map((target) => ({
    target,
    source,
    available: true,
    configured: true,
    capabilities: ['plan', 'code', 'repair', 'review'],
    contextWindow: 8192,
    maxOutputTokens: 1536,
    price: {
      source,
      currency: 'CNY',
      inputPerMillion: '1',
      outputPerMillion: '1',
      validUntilMs: Number.MAX_SAFE_INTEGER
    }
  }))
  const root = mkdtempSync(join(tmpdir(), 'aw-preview-'))
  const server = serve(root, 0, undefined, profiles)
  await once(server, 'listening')
  let browser
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage()
    page.setDefaultTimeout(7000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('http://127.0.0.1:' + server.address().port)
    const mode = page.getByLabel('分配方式')
    assert.equal(await mode.inputValue(), 'manual')
    await mode.selectOption('auto')
    const budget = page.getByLabel('预算上限')
    await budget.fill('0')
    const button = (name) => page.getByRole('button', { name })
    await button('预览分配').click()
    await page.getByText(/最低估算/).waitFor()
    assert.equal(await button('批准分配并开始规划').count(), 0)
    await budget.fill('1')
    await button('预览分配').click()
    await button('批准分配并开始规划').waitFor()
    await button('放弃方案').click()
    await button('批准分配并开始规划').waitFor({ state: 'hidden' })
    await mode.selectOption('manual')
    await button('开始本地开发').waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})
