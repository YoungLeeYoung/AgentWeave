import { chromium } from 'playwright-core'
import { desktop } from '../dsh/weave.mjs'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const root = mkdtempSync(resolve('.weave-smoke-'))
const queue = [
  { steps: ['创建计数器，点击一次增加一分'], actions: ['click:#go'] },
  {
    html: '<button id="go">0</button>',
    css: 'button{font-size:48px}',
    js: 'document.querySelector("button").onclick=e=>e.target.textContent="1"'
  },
  { accepted: true, reason: '符合要求' }
]
const calls = []
const requestedCaps = []
const prompts = []
let url
const run = desktop(
  {
    listProviders: () => [{ id: 'sample' }],
    listModels: () => ['flash', 'pro', 'review'].map((id) => ({ id })),
    prepareCall: async (config) => ({
      config,
      async *stream(options) {
        prompts.push(options.messages[0].content[0].text)
        calls.push(config.model)
        requestedCaps.push(Object.hasOwn(config, 'maxTokens') ? config.maxTokens : 'auto')
        if (!queue.length) throw Error('offline')
        yield { type: 'text-delta', index: 0, text: JSON.stringify(queue.shift()) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    })
  },
  {
    root,
    openPanel: async (address) => {
      url = address
    }
  }
)
const browser = await chromium.launch({ channel: 'msedge', chromiumSandbox: true })
try {
  const cmd = (text) =>
    run('demo', text, { model: { current: () => ({ provider: 'sample', model: 'flash' }) } })
  const response = await cmd('面板')
  assert.match(response, /已打开/)
  assert.ok(!response.includes(url))
  const origin = new URL(url).origin
  const api = origin + '/api'
  const headers = {
    'Content-Type': 'application/json',
    Origin: origin,
    Authorization: 'Bearer ' + url.split('#')[1]
  }
  const post = (data, options = {}) =>
    fetch(api, { method: 'POST', headers: { ...headers, ...options }, body: JSON.stringify(data) })
  assert.equal((await post({ op: 'state' }, { Authorization: 'wrong' })).status, 403)
  assert.equal((await post({ op: 'state' }, { Origin: 'http://localhost' })).status, 403)
  const page = await browser.newPage({ viewport: { width: 1220, height: 860 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.goto(url)
  await page.locator('#native').click()
  await page.getByLabel('编程模型').selectOption({ index: 2 })
  await page.getByLabel('审查模型').selectOption({ index: 3 })
  await page.locator('#budget summary').click()
  assert.equal(await page.getByLabel('返工输出上限').inputValue(), '')
  await page.getByLabel('编程输出上限').fill('8192')
  await page.locator('#budget summary').click()
  await page.locator('#task').fill('做一个简单的网页计数器，点击加一按钮更新数字')
  await page.locator('#preview').click()
  const button = (op) => page.locator('[data-op=' + op + ']')
  await button('start').waitFor()
  assert.equal(calls.length, 0)
  assert.match(await page.locator('#details').innerText(), /编程 · sample \/ pro/)
  const old = await (await post({ op: 'state' })).json()
  assert.equal(old.caps[1], 8192)
  assert.deepEqual(old.caps, ['auto', 8192, 'auto', 'auto'])
  await button('start').click()
  await button('approve').waitFor()
  assert.match(await page.locator('#details').innerText(), /创建计数器/)
  assert.match((await (await post({ op: 'approve', stamp: old.stamp })).json()).error, /变化/)
  assert.deepEqual(calls, ['flash'])
  mkdirSync('.local-archive', { recursive: true })
  await page.screenshot({ path: '.local-archive/aw-panel.png', fullPage: true })
  await page.setViewportSize({ width: 390, height: 800 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await button('approve').click()
  await page.locator('#details').filter({ hasText: 'index.html' }).waitFor({ timeout: 55000 })
  assert.deepEqual(calls, ['flash', 'pro', 'review'])
  assert.match(await page.locator('#events').innerText(), /4\/4/)
  assert.match(await cmd('试玩'), /4\/4/)
  const passed = await (await post({ op: 'state' })).json()
  queue.push({ steps: ['创建计数器'], actions: ['click:#go'] })
  await page.locator('#newTask').click()
  await page.locator('#task').fill('创建另一个计数器')
  await page.locator('#preview').click()
  await button('start').click()
  await button('approve').click()
  await button('restore').waitFor()
  assert.match(await page.locator('#details').innerText(), /调用中断/)
  assert.doesNotMatch(await page.locator('#details').innerText(), /需核对写入/)
  const failed = await (await post({ op: 'state' })).json()
  await page.reload()
  await button('restore').click()
  await page.waitForFunction(() => document.querySelector('#task').value === '创建另一个计数器')
  await page.locator('#task').fill('')
  await page.reload()
  await page.locator('#search').fill(failed.id)
  await page.locator('#records button[data-id="' + failed.id + '"]').click()
  await page.waitForFunction(() => document.querySelector('#task').value === '创建另一个计数器')
  await page.locator('#task').fill('')
  await cmd('退出网页')
  await page.reload()
  await page.locator('#search').fill('')
  await page.locator('#records button[data-id="' + passed.id + '"]').click()
  await page.locator('#hint').filter({ hasText: passed.id }).waitFor()
  assert.equal(calls.length, 5)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.screenshot({ path: '.local-archive/history.png' })
  await page.locator('#task').fill('加一个归零按钮')
  await page.locator('#preview').click()
  await button('start').waitFor()
  assert.match(await page.locator('#details').innerText(), new RegExp(passed.id))
  assert.equal(calls.length, 5)
  queue.push(
    { steps: ['增加清零按钮'], actions: ['click:#go', 'click:#reset'] },
    {
      html: '<button id="go">0</button><button id="reset">归零</button>',
      css: 'button{font-size:48px}',
      js: 'document.querySelector("#go").onclick=e=>e.target.textContent="1";document.querySelector("#reset").onclick=()=>document.querySelector("#go").textContent="0"'
    },
    { accepted: true, reason: '通过' }
  )
  await button('start').click()
  await button('approve').click()
  await page.locator('#details').filter({ hasText: 'index.html' }).waitFor({ timeout: 55000 })
  const revised = await (await post({ op: 'state' })).json()
  assert.notEqual(revised.current, passed.id)
  assert.equal(revised.id, revised.current)
  assert.equal(calls.length, 8)
  await page.locator('#newTask').click()
  assert.equal(await page.locator('#title').innerText(), '新建任务')
  assert.equal(await page.locator('#review').isVisible(), false)
  assert.equal(await page.locator('#task').inputValue(), '')
  await page.locator('#records button[data-id="' + revised.id + '"]').click()
  await page.locator('#hint').filter({ hasText: revised.id }).waitFor()
  await page.screenshot({ path: '.local-archive/history.png' })
  queue.push({ steps: ['调整按钮颜色'], actions: ['click:#go'] })
  await page.locator('#task').fill('改成蓝色按钮')
  await page.locator('#preview').click()
  await button('start').click()
  await button('approve').click()
  await page.locator('#records button').filter({ hasText: '重试修改' }).first().waitFor()
  await page.reload()
  await page.locator('#records button').filter({ hasText: '重试修改' }).first().click()
  await page.waitForFunction(() => document.querySelector('#task').value === '改成蓝色按钮')
  assert.match(await page.locator('#hint').innerText(), new RegExp(revised.id))
  assert.equal(calls.length, 10)
  await page.locator('#newTask').click()
  queue.push(
    { steps: ['显示按钮'], actions: ['click:#go'] },
    { html: '<meta charset="utf-8"><button id="go">0</button>', css: 'button{}', js: 'void 0' }
  )
  await page.locator('#task').fill('测试格式错误后恢复')
  await page.locator('#preview').click()
  await button('start').click()
  await button('approve').click()
  await button('restore').waitFor()
  assert.match(await page.locator('#details').innerText(), /HTML 含禁用标签/)
  const invalid = await (await post({ op: 'state' })).json()
  await page.reload()
  await page.locator('#records button[data-id="' + invalid.id + '"]').click()
  await page.waitForFunction(() => document.querySelector('#task').value === '测试格式错误后恢复')
  await page.locator('#preview').click()
  await button('start').waitFor()
  assert.equal(calls.length, 12)
  await button('cancel').click()
  await page.locator('#newTask').click()
  queue.push(
    { steps: ['点击重开'], actions: ['click:#restart'] },
    { html: '<p>计数器</p>', css: 'p{color:red}', js: 'void 0' }
  )
  await page.locator('#task').fill('做一个可重开的计数器')
  await page.locator('#preview').click()
  await button('start').click()
  await button('approve').click()
  const recover = page.locator('#records button').filter({ hasText: '继续修复' }).first()
  await recover.waitFor({ timeout: 45000 })
  await button('recover').waitFor()
  assert.match(await page.locator('#details').innerText(), /未能完成操作 · click:#restart/)
  await page.reload()
  await recover.click()
  await page.locator('#preview').click()
  await button('start').waitFor()
  assert.match(await page.locator('#details').innerText(), /保留原操作 click:#restart/)
  assert.equal(calls.length, 15)
  await button('cancel').click()
  await page.locator('#newTask').click()
  queue.push(
    { steps: ['点击加分'], actions: ['click:#go'] },
    {
      html: '<button id="go">0</button>',
      css: 'button{color:teal}',
      js: 'document.querySelector("#go").onclick=e=>e.target.textContent="1"'
    },
    { accepted: false, reason: '缺少归零按钮' }
  )
  await page.locator('#task').fill('做一个有加分和归零的页面')
  await page.locator('#rounds').selectOption('0')
  await page.locator('#preview').click()
  await button('start').click()
  await button('approve').click()
  await page.locator('#download').waitFor({ timeout: 45000 })
  const checked = await (await post({ op: 'state' })).json()
  assert.equal(checked.playable.candidate, true)
  assert.match(await page.locator('#reviewNote').innerText(), /缺少归零按钮/)
  await page.locator('#useReview').click()
  assert.match(await page.locator('#task').inputValue(), /缺少归零按钮/)
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.locator('#download').click()
  ])
  assert.match(download.suggestedFilename(), /-candidate.html$/)
  assert.match(readFileSync(await download.path(), 'utf8'), /sandbox="allow-scripts"/)
  const { readdirSync } = await import('node:fs')
  const dir = resolve(
    root,
    readdirSync(root).find((name) => name.startsWith(checked.id))
  )
  const originalSource = readFileSync(resolve(dir, 'source.json'))
  writeFileSync(
    resolve(dir, 'source.json'),
    JSON.stringify({ html: '<p>changed</p>', css: 'p{}', js: 'void 0' })
  )
  const tampered = await (
    await post({
      op: 'download',
      id: checked.id,
      stamp: checked.stamp,
      version: checked.playable.version
    })
  ).json()
  assert.match(tampered.error, /不符/)
  writeFileSync(resolve(dir, 'source.json'), originalSource)
  assert.equal(calls.length, 18)
  await page.locator('#task').fill('')
  await page.locator('#newTask').click()
  await page.locator('#rounds').selectOption('2')
  const app = {
    html: '<button id="go">0</button>',
    css: 'button{color:teal}',
    js: 'document.querySelector("#go").onclick=e=>e.target.textContent="1"'
  }
  queue.push(
    { steps: ['加分'], actions: ['click:#go'] },
    app,
    { accepted: false, reason: '增加清零操作' },
    {
      ...app,
      html: app.html + '<button id="reset">清零</button>',
      js:
        app.js +
        ';document.querySelector("#reset").onclick=()=>document.querySelector("#go").textContent="0"'
    },
    { accepted: true, reason: '复核通过' }
  )
  await page.locator('#task').fill('加分和清零')
  await page.locator('#preview').click()
  await button('start').waitFor()
  assert.match(await page.locator('#details').innerText(), /最多 7 个模型阶段/)
  await button('start').click()
  await button('approve').click()
  await page.locator('#download').waitFor({ timeout: 60000 })
  assert.deepEqual(calls.slice(18), ['flash', 'pro', 'review', 'flash', 'review'])
  assert.match(prompts[21], /增加清零操作/)
  assert.match(prompts[22], /reset/)
  const final = await (await post({ op: 'state' })).json()
  assert.equal(final.playable.candidate, false)
  assert.equal(final.history.filter((e) => e.label === '验收').length, 2)
  await page.locator('#play').click()
  const frame = page.frameLocator('#screen iframe').frameLocator('iframe')
  await frame.locator('#go').click()
  assert.equal(await frame.locator('#go').innerText(), '1')
  await frame.locator('#reset').click()
  assert.equal(await frame.locator('#go').innerText(), '0')
  assert.equal(
    await frame.locator('#go').evaluate(() => {
      try {
        return top.sessionStorage.length
      } catch {
        return 'isolated'
      }
    }),
    'isolated'
  )
  await page.locator('#play').click()
  const [finishedDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download').click()
  ])
  assert.equal(finishedDownload.suggestedFilename(), 'AgentWeave-' + final.id + '.html')
  assert.match(readFileSync(await finishedDownload.path(), 'utf8'), /reset/)
  await page.locator('#records button[data-id="' + checked.id + '"]').click()
  await page.locator('#reviewFix').click()
  await button('start').waitFor()
  assert.match(await page.locator('#details').innerText(), /仅调用返工和审查模型/)
  await button('start').click()
  await button('approve').waitFor()
  assert.equal(calls.length, 23)
  queue.push(
    {
      ...app,
      html: app.html + '<button id="reset">清零</button>',
      js:
        app.js +
        ';document.querySelector("#reset").onclick=()=>document.querySelector("#go").textContent="0"'
    },
    { accepted: true, reason: '复核通过' }
  )
  await button('approve').click()
  await page.locator('#download').waitFor({ timeout: 60000 })
  assert.deepEqual(calls.slice(23), ['flash', 'review'])
  assert.deepEqual(requestedCaps.slice(0, 3), ['auto', 8192, 'auto'])
  assert.deepEqual(requestedCaps.slice(23), ['auto', 'auto'])
  assert.match(prompts[23], /缺少归零按钮/)
  assert.equal((await (await post({ op: 'state' })).json()).playable.candidate, false)
  assert.deepEqual(errors, [])
  assert.match(await cmd('关闭面板'), /已关闭/)
  console.log(
    'Edge panel passed: authorization, preview, stale approval, mobile, completion and DSH sync'
  )
} finally {
  run.close()
  await browser.close()
  rmSync(root, { recursive: true, force: true })
}
