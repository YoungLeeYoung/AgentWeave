import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { loadProject, projectWorkspace, hashFiles } from '../src/project.ts'
import { diffFiles } from '../src/audit.ts'
for (const name of ['invoice', 'self', 'budget', 'checkout', 'inventory', 'cross-platform']) {
  test('offline replay of local model output ' + name, async (t) => {
    const run = JSON.parse(readFileSync('docs/evidence/' + name + '.json', 'utf8'))
    const root = mkdtempSync(join(tmpdir(), 'replay-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const project = loadProject('examples/' + name + '.json')
    if (name === 'self') {
      assert.equal(readFileSync('src/usage.mjs', 'utf8'), run.files['src/usage.mjs'])
      project.root = root
    }
    const ws = projectWorkspace(project, join(root, 'workspace'), run.id)
    assert.equal(hashFiles(ws.original), run.base)
    const edits = Object.entries(run.files).map(([path, code]) => ({ path, code }))
    const version = ws.write('build', { token: run.id, edits }, run.id)
    const report = await ws.check(version, new AbortController().signal)
    assert.equal(report.passed, true)
    assert.deepEqual(report, run.events.findLast((e) => e.report).report)
    const patch = readFileSync('docs/evidence/' + name + '.patch', 'utf8')
    assert.equal(createHash('sha256').update(patch).digest('hex'), run.patchSha256)
    assert.equal(await diffFiles(ws.original, ws.result()), patch)
    for (const e of run.events.filter((e) => e.target)) {
      assert.equal(e.observed, e.target.model)
      assert.equal(e.target.binding, project.spec.routes[e.stage].binding)
      assert.equal(e.target.platform, project.spec.routes[e.stage].platform)
    }
  })
}
