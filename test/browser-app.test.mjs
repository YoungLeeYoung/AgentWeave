import test from 'node:test'
import { plannerActions } from '../src/browser-check.mjs'
test('normalize model action spellings without accepting arbitrary browser input', () => {
  assert.deepEqual(plannerActions([' key:ArrowLeft ', 'down', '按键：上', 'click: #undo', 'W']), [
    'ArrowLeft',
    'ArrowDown',
    'ArrowUp',
    'click:#undo',
    'w'
  ])
  for (const bad of [
    [],
    ['Ctrl+S'],
    [{ type: 'press', key: 'a' }],
    ['click:body'],
    ['eval(alert())'],
    Array(6).fill('a')
  ])
    assert.throws(() => plannerActions(bad), /invalid_checks/)
})
import { writeFileSync, linkSync } from 'node:fs'
import { siteInput } from '../src/site-input.mjs'
import { userCheck } from '../src/browser-check.mjs'

test('local page import never follows paths outside the approved source set', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'weave-page-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const write = (name, v) => writeFileSync(join(dir, name), v)
  write('private.js', 'not in preview')
  write('style.css', 'p{}')
  write('index.html', '<link rel="stylesheet" href="style.css"><p>hello</p>')
  assert.deepEqual(siteInput(dir).origin.files, ['index.html', 'style.css'])
  for (const file of ['./private.js', '../../app.js', 'https://invalid.test/index.js', 'sub/main.js']) {
    write('index.html', '<script src="' + file + '"></script>')
    assert.throws(() => siteInput(dir), /web_input/)
  }
  linkSync(join(dir, 'private.js'), join(dir, 'main.js'))
  write('index.html', '<script src="main.js"></script>')
  assert.throws(() => siteInput(dir), /web_input/)
})
test('changed web input stops before the planner receives any source', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'weave-change-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const index = join(dir, 'index.html')
  writeFileSync(index, '<button>old</button>')
  const target = { platform: 'dsh-api', provider: 'a', model: 'b', binding: '["a","b"]' }
  const config = {
    root: dir,
    workspace: { task: '改按钮', importRoot: dir },
    targets: Array(4).fill(target),
    caps: [1024, 1024, 0, 1024]
  }
  const received = []
  await assert.rejects(
    webProject(
      config,
      async (msg) => {
        received.push(msg.type)
        assert.deepEqual(msg.origin.files, ['index.html'])
        assert.ok(!JSON.stringify(msg).includes('<button>'))
        writeFileSync(index, '<button>changed</button>')
        return true
      },
      () => assert.fail(),
      new AbortController().signal
    ),
    /source_changed/
  )
  assert.deepEqual(received, ['preview'])
})
test('web acceptance is a bounded user instruction with no executable expressions', () => {
  assert.deepEqual(userCheck('需求；验收：click:#start ArrowLeft => #state = 已开始').actions, [
    'click:#start',
    'ArrowLeft'
  ])
  assert.equal(userCheck('验收：a => #state = 1\n续改\n验收：b => #state = 2').text, '2')
  for (const bad of ['click:body => #x = t', 'Enter => body = 1', 'Ctrl+R => #a = 1', 'Enter => #x = '])
    assert.throws(() => userCheck('验收：' + bad), /web_assertion/)
})
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { webProject } from '../src/web-project.mjs'
import assert from 'node:assert/strict'
import { renderSite, validateActions } from '../src/browser-check.mjs'
const site = { html: '<p>hello & "world"</p>', css: 'p{color:red}', js: 'void 0' }

test('web generation requires a matched model, safe actions and explicit plan approval', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'weave-web-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = { platform: 'dsh-api', provider: 'demo', model: 'one', binding: '["demo","one"]' }
  const config = {
    root,
    workspace: { web: true, task: 'test' },
    targets: Array(4).fill(target),
    caps: [1024, 1024, 0, 1024]
  }
  for (const [selection, actions, status] of [
    ['other', ['Enter'], 'blocked'],
    [target.binding, ['Ctrl+S'], 'blocked'],
    [target.binding, ['Enter'], 'rejected']
  ]) {
    const stages = [],
      events = []
    await webProject(
      config,
      async (msg) => {
        if (msg.type === 'preview') return true
        if (msg.type === 'approval') return false
        stages.push(msg.stage)
        return { model: 'one', selection, content: JSON.stringify({ steps: ['build'], actions }) }
      },
      (msg) => events.push(msg),
      new AbortController().signal
    )
    assert.deepEqual(stages, ['plan'])
    assert.equal(events.at(-1).status, status)
    assert.deepEqual(readdirSync(join(root, events.at(-1).id)), ['report.json'])
  }
})
test('web source stays inside an opaque sandbox', () => {
  const rendered = renderSite(site)
  assert.match(rendered, /sandbox="allow-scripts"/)
  assert.doesNotMatch(rendered, /allow-same-origin|<p>|<script>/)
  assert.match(rendered, /connect-src 'none'/)
  for (const bad of [
    { html: '<iframe>' },
    { html: '<meta http-equiv="refresh">' },
    { css: '</STYLE>' },
    { js: '</script>' },
    { js: '字'.repeat(32001) },
    { js: null }
  ]) {
    assert.throws(() => renderSite({ ...site, ...bad }), /invalid_edit/)
  }
})
test('web actions only admit bounded keys and element IDs', () => {
  const valid = ['ArrowLeft', 'Space', 'a', '1', 'click:#go-next']
  assert.deepEqual(validateActions(valid), valid)
  for (const bad of [
    null,
    [],
    [...valid, 'Enter'],
    ['Control+L'],
    ['click:body'],
    ['click:#a,button'],
    ['eval()'],
    [5]
  ])
    assert.throws(() => validateActions(bad), /invalid_checks/)
})
