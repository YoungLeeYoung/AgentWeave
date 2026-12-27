import { desktop } from '../dsh/weave.mjs'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { renderSite } from '../src/browser-check.mjs'
const root = mkdtempSync(resolve('.weave-smoke-'))
const queue = [],
  prompts = [],
  calls = []
const cmd = desktop(
  {
    listProviders: () => [{ id: 'local' }],
    listModels: () => ['one', 'two', 'three'].map((id) => ({ id })),
    prepareCall: async (config) => ({
      config,
      async *stream(options) {
        calls.push(config.model)
        prompts.push(options.messages[0].content[0].text)
        yield { type: 'text-delta', text: JSON.stringify(queue.shift()), index: 0 }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    })
  },
  { root }
)
const ask = async (text) => {
  const result = await cmd('test', text)
  console.log(result.slice(-430))
  return result
}
const plan = { steps: ['添加按钮'], actions: ['click:#go'] }
const good = {
  html: '<button id="go">Go</button>',
  css: 'button{font-size:24px}',
  js: 'document.querySelector("button").onclick=()=>document.body.textContent="OK"'
}
const review = { accepted: true, reason: 'ok' }
async function run(text) {
  const preview = await ask(text)
  const start = preview.match(/确认码 ([a-f0-9]{8})/)
  assert.ok(start, preview)
  assert.match(preview, /\/aw 开始/)
  assert.match(await ask('进度'), /\/aw 开始/)
  assert.match(await ask('批准'), /没有等待审批/)
  const approved = (await ask('启动')).match(/审批编号 ([a-f0-9]{8})/)
  assert.ok(approved)
  assert.match(await ask('开始'), /没有等待启动/)
  let result = await ask('批准')
  for (let i = 0; i < 8 && !result.includes('index.html'); i++) {
    if (/需人工检查|验收环境异常|需核对写入|已阻止/.test(result)) break
    await new Promise((r) => setTimeout(r, 800))
    result = await ask('等待')
  }
  assert.match(await ask('试玩'), /index.html/)
  assert.match(result, /index.html/)
  return result.match(/运行编号 ([a-f0-9-]{36})/)[1]
}
try {
  await ask('models')
  await ask('use 1 2 3 1')
  queue.push(plan, { ...good, js: 'void 0' }, good, review)
  const first = await run('做一个网页按钮')
  const path = (id) => join(root, id, 'site', 'index.html')
  assert.equal(readFileSync(path(first), 'utf8'), renderSite(good))
  assert.deepEqual(calls, ['one', 'two', 'three', 'one'])
  const next = { ...good, css: 'button{color:blue}' }
  await ask('mode edits')
  queue.push(plan, { edits: [{ path: 'css', find: good.css, replace: next.css }] }, review)
  const second = await run('继续 改成蓝色')
  assert.match(prompts.at(-2), /Return edits only/)
  const report = JSON.parse(readFileSync(join(root, second, 'report.json'), 'utf8'))
  assert.deepEqual(report.events.find((e) => e.stage === 'build').files, ['style.css'])
  await ask('mode full')
  assert.notEqual(first, second)
  assert.ok((await ask('作品')).includes(first.slice(0, 8)))
  assert.equal(readFileSync(path(second), 'utf8'), renderSite(next))
  assert.equal(readFileSync(path(first), 'utf8'), renderSite(good))
  const dir = mkdtempSync(join(root, 'demo space '))
  const html = '<html><body>IMPORT_FIXTURE<script src="./main.js"></script></body></html>'
  writeFileSync(join(dir, 'index.html'), html)
  writeFileSync(join(dir, 'main.js'), 'void 0')
  writeFileSync(join(dir, 'private.js'), 'NEVER_SEND')
  assert.match(await ask('打开网页 ' + dir), /尚未发送源码/)
  const change = {
    html: '<button id="go">Go</button><p id="state">ready</p>',
    css: good.css,
    js: 'document.querySelector("button").onclick=()=>document.querySelector("#state").textContent="OK"'
  }
  queue.push(
    { ...plan, actions: ['Enter'] },
    { ...change, js: change.js.replace('OK', 'WRONG') },
    change,
    review
  )
  const imported = await run('点击按钮显示 OK\n验收：click:#go => #state = OK')
  assert.match(prompts.at(-4), /IMPORT_FIXTURE/)
  assert.ok(!prompts.some((p) => p.includes('NEVER_SEND')))
  assert.match(prompts.at(-2), /操作后 #state 显示 OK/)
  assert.match(await ask('试玩'), /5\/5/)
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), html)
  await ask('退出网页')
  assert.match(await ask('打开作品 ' + imported.slice(0, 8)), /已打开作品/)
  const callsBefore = calls.length
  assert.match(await ask('复测'), /5\/5/)
  assert.match(await ask('复测 click:#go => #state = 另一个结果'), /未通过 · 操作后/)
  assert.equal(calls.length, callsBefore)
  assert.match(await ask('试玩'), /5\/5/)
  const edit = await ask('把按钮改成绿色')
  assert.match(edit, /指定验收/)
  assert.ok(edit.includes(imported.slice(0, 8)))
  await ask('取消 ' + edit.match(/确认码 ([a-f0-9]{8})/)[1])
  await new Promise((resolve) => setTimeout(resolve, 400))
  writeFileSync(path(imported), 'tampered')
  assert.match(await ask('复测'), /快照或原文件发生变化/)
  assert.equal(calls.length, callsBefore)
  console.log('Edge OK')
} finally {
  rmSync(root, { recursive: true, force: true })
}
