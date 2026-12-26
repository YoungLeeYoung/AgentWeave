import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'
import { serve } from '../server.ts'

test('Edge engineering flow with real local models', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'weave-edge-'))
  const server = serve(root, 0)
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  let browser
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const button = (name) => page.getByRole('button', { name })
    await page.goto(origin)
    await page.getByLabel('工程配置').selectOption({ label: 'budget.json' })
    await page.getByLabel('编程前确认计划').check()
    await page.getByPlaceholder('工程协作模板名').fill('本机审核')
    await button('保存协作模板').click()
    await button('本机审核').waitFor()
    await page.reload()
    await page.getByLabel('工程配置').selectOption({ label: 'budget.json' })
    await button('本机审核').click()
    assert.ok(await page.getByLabel('编程前确认计划').isChecked())
    await button('开始本地开发').click()
    await button('批准并编程').click({ timeout: 90000 })
    const link = page.getByRole('link', { name: /下载通过验收的补丁/ })
    await link.waitFor({ timeout: 240000 })
    const download = page.waitForEvent('download')
    await link.click()
    const path = await (await download).path()
    const id = (await link.getAttribute('href')).split('/').pop()
    const report = JSON.parse(readFileSync(join(root, id, 'report.json'), 'utf8'))
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), report.patchSha256)
    assert.equal(report.status, 'passed')
    await button('结果对比').click()
    await page.getByLabel('按工程筛选').selectOption('budget.json')
    assert.ok((await page.locator('tbody').innerText()).includes('本地推理'))
    assert.deepEqual(errors, [])
    t.diagnostic('Approved plan, verified downloaded patch ' + report.patchSha256)
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})
