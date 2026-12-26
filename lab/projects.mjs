import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { loadProject, hashFiles, materialize } from '../src/project.ts'
import { verifiedPatch } from '../src/development.ts'
import { runtime } from '../src/runtime.ts'

for (const name of ['invoice', 'budget', 'checkout', 'inventory', 'cross-platform']) {
  test('live engineering ' + name, async (t) => {
    const config = loadProject('examples/' + name + '.json')
    const app = runtime()
    t.after(() => app.close())
    const { done, folder } = app.project(config, name + '.json', new AbortController())
    const run = await done
    t.diagnostic(run.id + ' ' + run.events.map((e) => e.stage + '=' + e.state).join(' '))
    assert.equal(run.status, 'passed')
    const stored = app.list().find((r) => r.id === run.id)
    assert.ok(verifiedPatch('.agentweave', stored).length)
    const stages = run.events.filter((e) => e.target)
    assert.deepEqual(
      stages.map((e) => e.stage),
      run.events.some((e) => e.stage === 'repair')
        ? ['plan', 'build', 'repair', 'review']
        : ['plan', 'build', 'review']
    )
    assert.ok(new Set(stages.map((e) => e.observed)).size >= 2)
    for (const e of stages) {
      assert.equal(e.observed, e.target.model)
      assert.equal(e.target.platform, config.spec.routes[e.stage].platform)
      assert.equal(e.target.binding, config.spec.routes[e.stage].binding)
      assert.ok(e.usage.input > 0 && e.usage.output > 0)
      assert.equal(e.requests, 1)
      if (name === 'cross-platform') {
        assert.equal(e.evidence, 'acp_local_gateway')
        assert.ok(e.agentRequests >= 1)
      }
    }
    const report = run.events.findLast((e) => e.report).report
    assert.equal(report.count, config.checks.length)
    assert.equal(report.passed, true)
    const copy = mkdtempSync(join(tmpdir(), 'apply-'))
    t.after(() => rmSync(copy, { recursive: true, force: true }))
    materialize(copy, JSON.parse(readFileSync(join(folder, stored.base + '.json'), 'utf8')))
    for (const args of [['--check'], []]) {
      execFileSync(
        'git',
        ['-c', 'core.autocrlf=false', 'apply', ...args, '-p2', resolve(folder, 'changes.patch')],
        { cwd: copy, windowsHide: true }
      )
    }
    const files = Object.fromEntries(
      [...config.read, ...config.write].map((f) => [f, readFileSync(join(copy, f), 'utf8')])
    )
    assert.equal(hashFiles(files), report.version)
  })
}
