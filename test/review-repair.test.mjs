import test from 'node:test'
import assert from 'node:assert/strict'
import { runFlow } from '../src/core.ts'

async function simulate(checks, decisions, rounds = 2) {
  const routes = Object.fromEntries(
    ['build', 'review', 'repair'].map((stage) => [
      stage,
      { platform: 'test', binding: stage, model: stage, provider: 'fixture' }
    ])
  )
  const run = {
    id: 'fixture',
    spec: { quick: true, task: 'task', routes, maxRepairs: rounds, maxCalls: 3 + 2 * rounds },
    events: []
  }
  const seen = []
  let version = 0
  const adapter = {
    catalog: () => Object.values(routes),
    async execute(stage, target, input) {
      seen.push([stage, input])
      assert.equal(stage, target.model)
      const output =
        stage === 'review'
          ? { accepted: decisions.shift(), reason: 'correct ' + version }
          : { code: 'version ' + (version + 1) }
      return { confirmed: target.model, observed: target.model, output }
    }
  }
  const workspace = {
    write() {
      return String(++version)
    },
    snapshot() {
      return { version: String(version), code: 'version ' + version }
    }
  }
  const verifier = {
    check: async (version) => {
      const passed = checks.shift()
      return { passed, count: 1, version, failures: passed ? [] : ['test'] }
    }
  }
  await runFlow(
    run,
    adapter,
    workspace,
    verifier,
    { save() {} },
    new AbortController().signal,
    undefined,
    { repairAfterReview: true, criteria: ['test'], files: ['index.html'] }
  )
  return { run, seen }
}
test('review changes reach repair and every revision is checked before review', async () => {
  const { run, seen } = await simulate([true, true, true], [false, false, true])
  assert.equal(run.status, 'passed')
  assert.deepEqual(
    run.events.map((e) => e.stage),
    ['build', 'check', 'review', 'repair', 'check', 'review', 'repair', 'check', 'review']
  )
  assert.equal(seen[2][1].reviewFeedback, 'correct 1')
  assert.equal(seen[4][1].reviewFeedback, 'correct 2')
  assert.equal(seen[4][1].code, 'version 2')
  assert.equal(seen[5][1].snapshot.version, '3')
})
test('broken revision skips review, both types of repair share one budget', async () => {
  const { run, seen } = await simulate([true, false, true], [false, false])
  assert.equal(run.status, 'needs_review')
  assert.deepEqual(
    seen.map(([stage]) => stage),
    ['build', 'review', 'repair', 'repair', 'review']
  )
  assert.deepEqual(seen[3][1].failures, ['test'])
  assert.equal(seen[3][1].reviewFeedback, undefined)
})
test('no repair when turned off; malformed review cannot trigger repair', async () => {
  assert.equal((await simulate([true], [false], 0)).run.status, 'needs_review')
  const { run, seen } = await simulate([true], ['yes'])
  assert.equal(run.status, 'blocked')
  assert.equal(seen.length, 2)
})
