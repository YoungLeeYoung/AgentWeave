import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { apply, query } from '../dsh/weave.mjs'
import { setup } from '../dsh/setup.mjs'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'weave-dsh-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}
test('desktop profile registration is idempotent and removable without disturbing other settings', async (t) => {
  const dir = temp(t)
  const file = join(dir, 'cordis.patch.yml')
  const original = '- id: ui-chat\r\n  disabled: false'
  writeFileSync(file, original)
  setup(dir, 'install')
  const plugin = await import(pathToFileURL(join(dir, 'agentweave-readonly.mjs')).href)
  assert.equal((await plugin.openFolder(dir)).root, dir)
  assert.equal(setup(dir, 'check'), 'installed')
  assert.equal(setup(dir, 'install'), 'already installed')
  const installed = readFileSync(file, 'utf8')
  const spaced = installed.replace('# END AgentWeave', '\n# END AgentWeave')
  writeFileSync(file, spaced)
  assert.equal(setup(dir, 'check'), 'installed')
  assert.equal(setup(dir, 'install'), 'already installed')
  assert.equal(readFileSync(file, 'utf8'), spaced)
  writeFileSync(file, installed.replace(/    - id: agentweave-sidebar\n      name: [^\n]+\n/, ''))
  assert.equal(setup(dir, 'check'), 'migration required')
  setup(dir, 'install')
  assert.equal(readFileSync(file, 'utf8'), installed)
  writeFileSync(file, '- id: later\n', { flag: 'a' })
  setup(dir, 'remove')
  assert.equal(readFileSync(file, 'utf8'), original + '\n- id: later\n')
})
test('composer requires an owner and a matching live local workspace', async (t) => {
  let handler
  const root = temp(t)
  const agents = new Map([['a', { session: { id: 'a' } }]])
  apply(
    {
      commands: { register() {} },
      workingDirectory: { host: () => false, get: () => root },
      on(name, close) {
        if (name === 'dispose') t.after(close)
      },
      inject(services, start) {
        start({
          effect: (fn) => fn(),
          agents,
          webServer: {
            register(route) {
              assert.equal(route.auth, 'required')
              handler = route.handler
            }
          }
        })
      }
    },
    { root }
  )
  async function call(data, kind = 'owner', id = 'a', origin = 'http://127.0.0.1:9000') {
    let status, result
    await handler(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:9000',
          origin,
          'x-agentweave-session': id,
          'x-agentweave-composer': '1'
        },
        setEncoding() {},
        async *[Symbol.asyncIterator]() {
          yield JSON.stringify(data)
        }
      },
      {
        setHeader() {},
        writeHead(s) {
          status = s
        },
        end(body) {
          result = body && JSON.parse(body)
        }
      },
      { principal: { kind } }
    )
    return { status, result }
  }
  const state = { op: 'state' }
  assert.equal((await call(state, 'guest')).status, 403)
  assert.equal((await call(state, 'owner', 'a', 'https://external.invalid')).status, 403)
  assert.equal((await call(state, 'owner', 'missing')).status, 409)
  assert.equal((await call(state)).result.cwd, root)
  assert.match(
    (await call({ op: 'preview', mode: 'project', task: 'x', cwd: join(root, 'other') })).result.error,
    /工作区/
  )
  assert.match((await call({ op: 'confirm' })).result.error, /核对/)
  assert.match((await call({ op: 'delete' })).result.error, /不支持/)
})
test('slash command reports regressions without exposing task text or source', async (t) => {
  const root = temp(t),
    id = randomUUID()
  mkdirSync(join(root, id))
  const file = join(root, id, 'report.json')
  const report = {
    id,
    project: 'checkout.json',
    started: 1,
    ended: 3,
    status: 'needs_review',
    spec: { task: 'sensitive' },
    events: [
      { report: { count: 8, failures: ['empty cart', 'default zero discount'] } },
      { report: { count: 8, failures: ['keep existing subtotal'] } }
    ]
  }
  writeFileSync(file, JSON.stringify(report))
  let definition
  apply(
    {
      commands: {
        register(d) {
          definition = d
        }
      }
    },
    { root }
  )
  assert.equal(definition.name, 'weave')
  const { text } = await definition.handler({ rawInput: ' ' + id.slice(0, 8) })
  assert.match(text, /新增失败项.*subtotal/)
  assert.match(text, /7\/8/)
  assert.doesNotMatch(text, /sensitive/)
  assert.match(await query(root, 'failed'), /需人工检查/)
  assert.match(await query(root, '../outside'), /只读/)
  report.status = 'passed'
  report.patchSha256 = createHash('sha256').update('sample').digest('hex')
  writeFileSync(file, JSON.stringify(report))
  writeFileSync(join(root, id, 'changes.patch'), 'sample')
  assert.match(await query(root, 'latest'), /127\.0\.0\.1:4173\/patch/)
  writeFileSync(join(root, id, 'changes.patch'), 'tampered')
  assert.doesNotMatch(await query(root, 'latest'), /4173\/patch/)
})
