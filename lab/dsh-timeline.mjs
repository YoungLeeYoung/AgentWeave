import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { serve } from '../server.ts'

// Only the isolated reports from lab/dsh-weave.mjs. No user profile or model requests.
export async function checkTimeline(root) {
  const server = serve(root, 0)
  await once(server, 'listening')
  let browser
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('http://127.0.0.1:' + server.address().port)
    const button = (name) => page.getByRole('button', { name })
    await button('执行时间线').click()
    const selected = page.getByLabel('运行记录')
    await page.getByText(/5 \/ 5 通过/).waitFor()
    await button(/^上一版 /).click()
    const child = await selected.inputValue()
    await page.getByText(/5 \/ 5 通过/).waitFor()
    await page
      .getByText(/返回值不符合预期/)
      .first()
      .waitFor()
    await button(/^上一版 /).click()
    const parent = await selected.inputValue()
    assert.notEqual(parent, child)
    await page.getByText(/3 \/ 3 通过/).waitFor()
    await button('续改 ' + child.slice(0, 8)).click()
    await page.getByText(/5 \/ 5 通过/).waitFor()
    assert.equal(await selected.inputValue(), child)
    assert.equal(await button('批准并编程').count(), 0)
    assert.deepEqual(errors, [])
    console.log('Edge: DSH feedback navigation and failure explanations passed')
  } finally {
    await browser?.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}
