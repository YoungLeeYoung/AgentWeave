import { chromium } from 'playwright-core'
import { existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setup } from '../dsh/setup.mjs'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
const replies = [
  { steps: ['按下按钮'], actions: ['click:#go'] },
  {
    html: '<button id="go">0</button>',
    css: 'button{font-size:40px}',
    js: 'document.querySelector("#go").onclick=e=>e.target.textContent="1"'
  },
  { accepted: true, reason: 'ok' }
]
const calls = []
let receivedHandoff = false,
  readBack = false,
  writeSent = false
let receivedTask = false,
  receivedSource = false
const mock = createServer(async (req, res) => {
  let raw = ''
  for await (const part of req) raw += part
  const { model, tools } = JSON.parse(raw)
  const native =
    tools?.some((t) => t.function?.name === 'read') &&
    raw.includes('检查 Python 项目结构') &&
    raw.includes('核对入口文件')
  const read = native && !receivedHandoff
  if (native) receivedHandoff = model
  if (raw.includes('AW_PYTHON_CHECK_482')) readBack = true
  const write = native && readBack && !writeSent && tools.some((t) => t.function?.name === 'write')
  if (write) writeSent = true
  const tool = read
    ? { name: 'read', arguments: JSON.stringify({ file_path: 'entry.py' }) }
    : write
      ? {
          name: 'write',
          arguments: JSON.stringify({ file_path: 'summary.md', content: '已核对 entry.py' })
        }
      : null
  receivedTask ||= raw.includes('将当前网页改成点击计数按钮')
  receivedSource ||= raw.includes('<p>original</p>')
  calls.push(model)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const [delta, finish_reason] of [
    [
      tool
        ? {
            role: 'assistant',
            tool_calls: [{ index: 0, id: 'call_' + tool.name, type: 'function', function: tool }]
          }
        : { role: 'assistant', content: JSON.stringify(replies.shift() ?? '模拟检查已完成') },
      null
    ],
    [{}, tool ? 'tool_calls' : 'stop']
  ])
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, delta, finish_reason }]
        }) +
        '\n\n'
    )
  res.end('data: [DONE]\n\n')
})
mock.listen(0, '127.0.0.1')
await once(mock, 'listening')
const home = mkdtempSync(join(tmpdir(), 'aw-sidebar-'))
const workspaceDir = join(home, 'project')
mkdirSync(workspaceDir)
const profile = join(home, 'profiles', 'web')
const root = mkdtempSync(resolve('.weave-smoke-'))
for (const path of ['AppData/Local', 'AppData/Roaming', 'profiles/web'])
  mkdirSync(join(home, path), { recursive: true })
const patch = join(profile, 'cordis.patch.yml')
writeFileSync(
  patch,
  '- id: llm-pi-ai\n  disabled: false\n  config: ' +
    JSON.stringify({
      providers: {
        fixture: {
          apiKeyEnv: 'AW_TEST',
          api: 'openai-completions',
          baseURL: 'http://127.0.0.1:' + mock.address().port + '/v1',
          models: [{ id: 'sample' }, { id: 'alternative' }]
        }
      }
    }) +
    '\n'
)
setup(profile, 'install')
const fixture = join(home, 'fixture.mjs')
writeFileSync(
  fixture,
  `export const inject=['workspaceController','sessionController'];export function apply(ctx){setTimeout(async()=>{console.log('fixture-start');const {workspace}=await ctx.workspaceController.create({path:process.cwd()});const {sessionId}=await ctx.sessionController.create({workspaceId:workspace.id});await ctx.sessionController.rename({sessionId,title:'SidebarFixture'});await ctx.sessionController.prompt({sessionId,requestId:crypto.randomUUID(),mode:'queue',content:[{type:'text',text:'/aw'}]},new AbortController().signal);console.log('fixture-ready')},600)}`
)
writeFileSync(
  patch,
  '\n- insert:\n    - id: fixture\n      name: ' + JSON.stringify(pathToFileURL(fixture).href) + '\n',
  { flag: 'a' }
)
writeFileSync(patch, readFileSync(patch, 'utf8').replace(/root: .*/, 'root: ' + JSON.stringify(root)))
const startHost = () =>
  spawn(
    process.execPath,
    [
      resolve('.agentweave/tools/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'),
      '--profile',
      'web',
      '--port',
      '0',
      '--no-open'
    ],
    {
      cwd: workspaceDir,
      windowsHide: true,
      env: {
        AW_TEST: 'fixture',
        SYSTEMROOT: process.env.SYSTEMROOT,
        PATH: process.env.PATH,
        TEMP: home,
        TMP: home,
        HOME: home,
        USERPROFILE: home,
        DSH_HOME: home,
        LOCALAPPDATA: home,
        APPDATA: home
      }
    }
  )
let child = startHost(),
  sessionId,
  logs = '',
  browser
const safe = (s) => s.replace(/https?:\/\/[^\s]+/g, '[url]').replace(/[\w-]{32,}/g, '***')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function hostLink() {
  logs = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (s) => (logs += s))
  for (
    let i = 0;
    i < 360 && !/http:\/\/(?:localhost|127\.0\.0\.1):\d+/.test(logs) && child.exitCode === null;
    i++
  )
    await wait(150)
  const link = logs.match(/http:\/\/(?:localhost|127\.0\.0\.1):\d+[^ \n\r\x1b]*/)?.[0]
  assert(link, 'no server')
  return link
}
try {
  const link = await hostLink()
  browser = await chromium.launch({ channel: 'msedge', chromiumSandbox: true })
  const page = await browser.newPage({ viewport: { width: 1520, height: 900 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => console.log('page', safe(e.message.slice(0, 170))))
  page.on('console', (msg) => {
    if (/agentweave|failed to load|fatal/i.test(msg.text())) console.log(safe(msg.text().slice(0, 170)))
  })
  page.on('response', (r) => {
    if (r.url().includes('agentweave/launch')) sessionId = r.request().headers()['x-agentweave-session']
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(link)
  await wait(2400)
  await page
    .getByText('SidebarFixture', { exact: true })
    .first()
    .click({ timeout: 2000 })
    .catch(() => {})
  await wait(850)
  await page
    .getByRole('button', { name: '继续', exact: true })
    .click({ timeout: 15000 })
    .catch(() => {})
  await page
    .getByRole('button', { name: '关闭', exact: true })
    .click({ timeout: 1200 })
    .catch(() => {})
  const composer = page.getByRole('button', { name: 'AgentWeave', exact: true })
  await page.locator('[contenteditable=true]').last().fill('将当前网页改成点击计数按钮')
  await composer.click()
  const dock = page.locator('section[popover]:visible')
  await dock.getByText(workspaceDir, { exact: true }).waitFor()
  mkdirSync('.local-archive', { recursive: true })
  for (const stage of ['规划', '编程', '返工', '审查']) {
    await dock.getByRole('button', { name: stage + '模型' }).click()
    await dock.getByText('fixture / alternative').waitFor()
    if (stage === '编程') await page.screenshot({ path: '.local-archive/composer-dark.png' })
    await dock.getByText('fixture / sample').click()
  }
  await dock.getByText('预览任务').click()
  await dock.getByText(/未找到可用的 JS/).waitFor()
  await dock.getByRole('button', { name: '新建网页', exact: true }).click()
  await dock.getByText('预览任务').click()
  const card = page.getByRole('region', { name: 'AgentWeave 任务' })
  await card.getByText(/开始规划 ·/).waitFor()
  assert.equal(calls.length, 0)
  await card.getByText('取消任务').click()
  await card.getByText('已取消', { exact: true }).waitFor()
  await composer.click()
  await dock.getByText('预览任务').waitFor()
  for (const [i, name] of ['body.html', 'style.css', 'app.js'].entries())
    writeFileSync(join(workspaceDir, name), ['<p>original</p>', 'p{}', 'void 0'][i])
  await dock.getByRole('button', { name: '当前网页', exact: true }).click()
  mkdirSync('.local-archive', { recursive: true })
  await page.screenshot({ path: '.local-archive/composer.png' })
  await dock.getByText('预览任务').click()
  await card.getByText(/开始规划 ·/).click()
  await card.getByText(/批准开发 ·/).click({ timeout: 20000 })
  await card.getByText('继续开发', { exact: true }).waitFor({ timeout: 45000 })
  await page.screenshot({ path: '.local-archive/conversation.png' })
  const [direct] = await Promise.all([
    page.waitForEvent('download'),
    card.getByText('下载网页', { exact: true }).click()
  ])
  assert.match(direct.suggestedFilename(), /AgentWeave.*html/)
  assert.equal(calls.length, 3)
  assert.ok(receivedTask && receivedSource)
  assert.equal(readFileSync(join(workspaceDir, 'body.html'), 'utf8'), '<p>original</p>')
  await page.keyboard.press('Escape')
  await page
    .getByRole('button', { name: '打开右侧边栏' })
    .click({ timeout: 2000 })
    .catch(() => {})
  await wait(450)
  await page.getByText('AgentWeave', { exact: true }).filter({ visible: true }).last().click()
  const panel = page.frameLocator('iframe[title="AgentWeave 工作台"]')
  await panel.locator('#connection.live').waitFor()
  await panel.locator('#toggleHistory').click()
  await panel.locator('#search').waitFor()
  await panel.locator('#toggleHistory').click()
  await panel.locator('#play').click({ timeout: 45000 })
  const app = panel.frameLocator('#screen iframe').frameLocator('iframe')
  await app.locator('#go').click()
  assert.equal(await app.locator('#go').innerText(), '1')
  assert.equal(calls.length, 3)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.locator('#download').click()
  ])
  assert.match(download.suggestedFilename(), /AgentWeave.*html/)
  await page.getByRole('button', { name: '关闭', exact: true }).first().click()
  await page.keyboard.press('Control+Alt+j')
  await panel.locator('#connection.live').waitFor()
  assert.equal(calls.length, 3)
  await page.locator('[contenteditable=true]').last().fill('增加重置计数按钮')
  await card.getByText('继续开发', { exact: true }).click()
  await card.getByText(/开始规划 ·/).waitFor()
  assert.match(await card.innerText(), /增加重置计数按钮/)
  assert.equal(calls.length, 3)
  await card.getByText('取消任务').click()
  await card.getByText('已取消', { exact: true }).waitFor()
  await page.getByRole('button', { name: '关闭', exact: true }).first().click()
  const file = join(workspaceDir, 'calc.js')
  const initial = 'export const twice = n => n'
  const fixed = 'export const twice = n => n * 2'
  writeFileSync(file, initial)
  replies.push(
    {
      steps: ['修复翻倍函数'],
      checks: [3, 0].map((n) => ({
        file: 'calc.js',
        fn: 'twice',
        args: [n],
        expected: n * 2,
        name: n + '的两倍'
      }))
    },
    { 'calc.js': fixed },
    { accepted: true, reason: '通过' }
  )
  await page.locator('[contenteditable=true]').last().fill('修复 calc.js 中的 twice，返回两倍')
  await composer.click()
  await dock.getByRole('button', { name: '当前工程', exact: true }).click()
  await dock.getByText('预览任务').click()
  await card.getByText(/开始规划 ·/).click()
  await card.getByText(/批准开发 ·/).click({ timeout: 25000 })
  await card.getByText('查看差异').click({ timeout: 45000 })
  await card.locator('pre').filter({ hasText: /twice/ }).waitFor()
  await card.getByText('复测并预览写入').click()
  await card.getByText('确认写入本机文件').waitFor()
  await page.screenshot({ path: '.local-archive/write-review.png' })
  assert.equal(readFileSync(file, 'utf8'), initial)
  await card.getByText('确认写入本机文件').click()
  await card.getByText('已写入', { exact: true }).waitFor()
  assert.equal(readFileSync(file, 'utf8').trim(), fixed)
  await page.screenshot({ path: '.local-archive/local-project.png' })
  await page.locator('[contenteditable=true]').last().fill('支持负数并补充测试')
  const enter = page.getByRole('switch', { name: 'AgentWeave 回车提交' })
  await enter.click()
  await page.locator('[data-composer-input]').last().press('Enter')
  await card.getByText(/开始规划 ·/).waitFor()
  assert.match(await card.innerText(), /支持负数/)
  assert.equal(calls.length, 6)
  await card.getByText('取消任务').click()
  await card.getByText('已取消', { exact: true }).waitFor()
  replies.push({ name: 'hello.txt', content: '你好，欢迎使用 AgentWeave！' })
  const editor = page.locator('[data-composer-input]').last()
  await editor.fill('在工作区创建一个 .txt 文件，内容是向我打招呼')
  await editor.press('Enter')
  await card.getByText(/生成文档 ·/).click()
  await card.getByText('确认创建文件').waitFor()
  assert.throws(() => readFileSync(join(workspaceDir, 'hello.txt')))
  await card.getByText('确认创建文件').click()
  await card.getByText('已写入', { exact: true }).waitFor()
  assert.equal(readFileSync(join(workspaceDir, 'hello.txt'), 'utf8'), '你好，欢迎使用 AgentWeave！')
  await page.screenshot({ path: '.local-archive/native-log.png' })
  await page
    .getByText(/已批准并创建 hello.txt/)
    .first()
    .waitFor()
  replies.push({ name: 'hello.txt', content: '本周安排' })
  await editor.fill('再创建一个 .txt 文件记录本周安排')
  await editor.press('Enter')
  await card.getByText(/生成文档 ·/).click()
  const filename = card.getByLabel('新文件名')
  await filename.waitFor()
  assert.equal(await filename.inputValue(), 'hello-2.txt')
  await filename.fill('本周安排.txt')
  await card.getByText('更新预览').click()
  await card.getByText('编辑正文').click()
  await card.getByLabel('编辑待确认内容').fill('本周安排：完成验收')
  await card.getByText('保存预览').click()
  await card.getByText('确认创建文件').click()
  await card.getByText('已写入', { exact: true }).waitFor()
  assert.equal(readFileSync(join(workspaceDir, '本周安排.txt'), 'utf8'), '本周安排：完成验收')
  assert.equal(readFileSync(join(workspaceDir, 'hello.txt'), 'utf8'), '你好，欢迎使用 AgentWeave！')
  assert.ok(sessionId)
  await wait(800)
  await page.goto('about:blank')
  const stopped = once(child, 'exit')
  child.kill()
  await stopped
  writeFileSync(
    fixture,
    `export const inject=['sessionController'];export function apply(ctx){setTimeout(async()=>{await ctx.sessionController.resolveAgent(${JSON.stringify(sessionId)});await ctx.sessionController.selectModel({sessionId:${JSON.stringify(sessionId)},provider:'fixture',model:'sample'});console.log('restored-agent')},600)}`
  )
  child = startHost()
  const resumed = await hostLink()
  await page.goto(resumed)
  for (let i = 0; i < 150 && !logs.includes('restored-agent'); i++) await wait(100)
  const afterRestart = async (op, extra = {}) => {
    const res = await page.request.post(new URL('/agentweave/launch', resumed).href, {
      headers: { 'X-AgentWeave-Session': sessionId, 'X-AgentWeave-Composer': '1' },
      data: { op, ...extra }
    })
    assert.equal(res.status(), 200)
    return res.json()
  }
  const restored = await afterRestart('state')
  assert.ok(
    restored.follow && restored.restored,
    JSON.stringify([restored.phase, restored.status, restored.cwd])
  )
  const continued = await afterRestart('follow', {
    stamp: restored.stamp,
    base: restored.current,
    cwd: workspaceDir,
    task: '增加小数支持'
  })
  assert.match(continued.message, /增加小数支持/)
  assert.equal(calls.length, 8)
  const step = async (op, data = {}) =>
    afterRestart(op, { stamp: (await afterRestart('state')).stamp, cwd: workspaceDir, ...data })
  await step('cancel')
  for (let i = 0; i < 80 && (await afterRestart('state')).phase !== 'finished'; i++) await wait(100)
  const { menu } = await afterRestart('models')
  writeFileSync(join(workspaceDir, 'entry.py'), '# AW_PYTHON_CHECK_482')
  replies.push({ steps: ['核对入口文件'], checks: ['说明验证结果'] }, '已完成模拟检查')
  const preview = await step('preview', {
    mode: 'project',
    routes: [menu.find((m) => m.model === 'alternative').binding],
    task: '检查 Python 项目结构并创建 summary.md'
  })
  assert.equal(preview.error, undefined)
  assert.equal((await afterRestart('state')).phase, 'preview')
  const plan = await step('start')
  assert.equal(plan.error, undefined)
  assert.equal((await afterRestart('state')).phase, 'approval')
  assert.equal(calls.length, 9)
  assert.equal(calls[8], 'alternative')
  const approve = await step('approve')
  assert.equal(approve.error, undefined)
  assert.equal((await afterRestart('state')).status, '已交接')
  for (let i = 0; i < 150 && !readBack; i++) await wait(100)
  assert.equal(receivedHandoff, 'sample')
  assert.ok(readBack, 'DSH read tool should return the fixture file')
  const summary = join(workspaceDir, 'summary.md')
  for (let i = 0; i < 100 && !existsSync(summary); i++) await wait(100)
  assert.equal(readFileSync(summary, 'utf8'), '已核对 entry.py')
  console.log('native composer and sidebar passed')
} catch (e) {
  if (browser)
    console.log(
      (
        await browser
          .contexts()[0]
          ?.pages()[0]
          ?.locator('section[popover]:visible')
          .first()
          .innerText({ timeout: 500 })
          .catch(() => '')
      )?.slice(-320)
    )
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: '.local-archive/composer-error.png' })
  console.log(safe(e.message).slice(0, 900), safe(logs.slice(-1200)))
  process.exitCode = 1
} finally {
  mock.close()
  await browser?.close()
  if (child.exitCode === null) {
    const done = once(child, 'exit')
    child.kill()
    await done
  }
  for (const dir of [home, root]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
