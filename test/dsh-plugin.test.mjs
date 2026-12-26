import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { apply, query } from '../dsh/weave.mjs'
import { setup } from '../dsh/setup.mjs'

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'weave-dsh-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}
test('desktop profile registration is idempotent and removable without disturbing other settings', (t) => {
  const dir = temp(t)
  const file = join(dir, 'cordis.patch.yml')
  const original = '- id: ui-chat\r\n  disabled: false'
  writeFileSync(file, original)
  setup(dir, 'install')
  assert.equal(setup(dir, 'check'), 'installed')
  assert.equal(setup(dir, 'install'), 'already installed')
  writeFileSync(file, '- id: later\n', { flag: 'a' })
  setup(dir, 'remove')
  assert.equal(readFileSync(file, 'utf8'), original + '\n- id: later\n')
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
