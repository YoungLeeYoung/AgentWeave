import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { renderSite, checkSite } from '../src/browser-check.mjs'
const file = (name) => resolve('examples/fusion', name)
const read = (name) => readFileSync(file(name), 'utf8').replaceAll('\r\n', '\n')
const site = renderSite({ html: read('body.html'), css: read('style.css'), js: read('app.js') })
if (process.argv.includes('--build')) writeFileSync(file('index.html'), site)
assert.equal(read('index.html'), site)
const result = await checkSite(
  site,
  ['ArrowLeft', 'ArrowDown'],
  new AbortController().signal,
  (bytes) => {
    if (process.argv.includes('--build')) writeFileSync('.local-archive/Fusion-preview.png', bytes)
  }
)
assert.ok(result.passed, JSON.stringify(result.failures))
const browser = await chromium.launch({ channel: 'msedge', chromiumSandbox: true })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true })
  page.setDefaultTimeout(3000)
  await page.goto(pathToFileURL(file('index.html')).href)
  const frame = page.frameLocator('iframe')
  const state = () => frame.locator('#state').innerText()
  await frame.locator('#board').tap()
  await page.keyboard.press('ArrowLeft')
  assert.equal(await state(), '第 1 步')
  await frame.locator('#undo').tap()
  await frame.getByText('第 0 步', { exact: true }).waitFor()
  const cdp = await page.context().newCDPSession(page)
  for (const [type, x] of [
    ['touchStart', 300],
    ['touchMove', 80],
    ['touchEnd', 0]
  ])
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y: 400 }] : [] })
  await page.waitForTimeout(600)
  assert.equal(await state(), '第 1 步')
  await frame.locator('#reset').tap()
  await frame.getByText('第 0 步', { exact: true }).waitFor()
  console.log('keyboard, undo, swipe, restart OK')
} finally {
  await browser.close()
}
