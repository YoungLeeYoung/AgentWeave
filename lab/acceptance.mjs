import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runtime, example } from '../src/runtime.ts'
import { discover } from './discovery.mjs'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync } from 'node:fs'

mkdirSync('.agentweave', { recursive: true })
for (const mode of ['dsh', 'mixed', 'opencode']) {
  test('real ACP with isolated HTTP fixtures: ' + mode, async () => {
    const spec = structuredClone(example)
    spec.lab = true
    if (mode === 'mixed') spec.routes.review.platform = 'opencode'
    if (mode === 'opencode') {
      spec.quick = true
      spec.review = false
      spec.routes.build.platform = spec.routes.repair.platform = 'opencode'
    }
    const root = mkdtempSync(join('.agentweave', 'acceptance-'))
    const app = runtime(root)
    try {
      const run = await app.launch(spec).done
      assert.equal(run.status, 'passed')
      const agents = run.events.filter((e) => e.target)
      assert.equal(
        run.receipts.length,
        agents.reduce((total, e) => total + e.requests, 0)
      )
      assert.equal(agents.length, mode === 'opencode' ? 2 : 4)
      assert.equal(new Set(agents.map((e) => e.session)).size, agents.length)
      for (const e of agents) {
        assert.equal(e.target.platform, spec.routes[e.stage].platform)
        assert.equal(e.confirmed, e.target.model)
        assert.equal(e.observed, e.target.model)
        assert.ok(e.requests >= 1)
        assert.equal(e.estimate, undefined)
      }
      const checks = run.events.filter((e) => e.stage === 'check')
      assert.equal(checks.length, 2)
      assert.deepEqual(checks[0].report.failures, ['暂停不加分'])
      assert.ok(checks[1].report.passed)
      const code = app.artifact(run.id, checks[1].report.version)
      assert.ok(code.includes(run.id) && code.includes('!paused'))
    } finally {
      app.close()
    }
  })
}
test('both real catalogs confirm two separate provider selections', async () => {
  for (const platform of ['dsh', 'opencode']) {
    const { models } = await discover(platform)
    assert.deepEqual(
      models.map((m) => m.provider),
      ['alpha', 'beta']
    )
    assert.ok(models.every((m) => m.options.includes('model')))
  }
})
