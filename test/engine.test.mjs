import test from 'node:test'
import assert from 'node:assert/strict'
import { runFlow, criteria } from '../src/core.ts'
import { example } from '../src/runtime.ts'
import { exportCsv } from '../src/report.ts'
test('CSV excludes task, session and code, quotes formula-like values', () => {
  const run = {
    id: 'test',
    started: 0,
    spec: { task: 'secret task' },
    events: [
      {
        stage: 'review',
        session: 'private session',
        code: 'private code',
        target: { model: '=formula', platform: 'a,b' },
        estimate: 0.02
      }
    ]
  }
  const csv = exportCsv([run])
  assert.doesNotMatch(csv, /secret|private/)
  assert.ok(csv.includes('"a,b"'))
  assert.ok(csv.includes("'=formula"))
  assert.match(csv, /0.02/)
  assert.match(csv, /unknown/)
})

function fixture(options = {}) {
  const calls = [],
    writes = [],
    control = new AbortController()
  const run = { id: 'fixture', spec: { ...structuredClone(example), ...options.spec }, events: [] }
  const fake = {
    catalog: () =>
      Object.values(example.routes)
        .filter((r, i) => i !== 2)
        .map((r) => ({ ...r, provider: 'fake', model: r.binding })),
    async execute(stage, target, input) {
      calls.push({ stage, input })
      if (stage === options.cancel) control.abort()
      const output = {
        plan: {
          token: run.id,
          criteria: [...criteria],
          goal: run.spec.task,
          questions: [],
          files: ['score.mjs'],
          ...options.plan
        },
        build: { revision: 'v1' },
        repair: { revision: 'v2' },
        review: { accepted: true, ...options.review }
      }[stage]
      return {
        output,
        session: stage,
        confirmed: target.model,
        observed: options.mismatch === stage ? 'other' : target.model
      }
    }
  }
  const workspace = {
    write(stage, change) {
      writes.push(stage)
      return change.revision
    },
    snapshot() {
      return { code: 'limited excerpt', version: 'v' + writes.length }
    }
  }
  const verifier = {
    async check(version) {
      const passed = options.first || (!options.fail && writes.length === 2)
      return { version, passed, count: 3, failures: passed ? [] : [criteria[1]], ...options.report }
    }
  }
  return {
    calls,
    writes,
    run: () => runFlow(run, fake, workspace, verifier, { save() {} }, control.signal)
  }
}

for (const plan of [
  { criteria: [] },
  { questions: ['block'] },
  { files: ['../escape'] },
  { token: 'wrong' },
  { goal: '' }
]) {
  test('reject invalid handoff ' + JSON.stringify(plan), async () => {
    const f = fixture({ plan })
    assert.equal((await f.run()).status, 'blocked')
    assert.deepEqual(f.writes, [])
    assert.equal(f.calls.length, 1)
  })
}
test('mandatory retest and minimal repair input', async () => {
  const f = fixture({ fail: true })
  const run = await f.run()
  assert.equal(run.status, 'needs_review')
  assert.deepEqual(f.writes, ['build', 'repair'])
  assert.deepEqual(f.calls.at(-1).input, { criteria, failures: [criteria[1]], code: 'limited excerpt' })
  assert.deepEqual(
    run.events.map((e) => e.stage),
    ['plan', 'build', 'check', 'repair', 'check']
  )
})
test('successful first pass skips repair', async () => {
  const f = fixture({ first: true })
  assert.equal((await f.run()).status, 'passed')
  assert.deepEqual(
    f.calls.map((e) => e.stage),
    ['plan', 'build', 'review']
  )
})
test('review can block delivery', async () => {
  assert.equal((await fixture({ review: { accepted: false } }).run()).status, 'needs_review')
  assert.equal((await fixture({ review: { accepted: 'yes' } }).run()).status, 'blocked')
})
test('cancel after planning stops before mutation', async () => {
  const f = fixture({ cancel: 'plan' })
  assert.equal((await f.run()).status, 'cancelled')
  assert.deepEqual(f.writes, [])
})
test('observed model must match independently of confirmation', async () => {
  const f = fixture({ mismatch: 'build' })
  assert.equal((await f.run()).status, 'reconcile')
  assert.deepEqual(f.writes, [])
})
for (const report of [
  { count: 0 },
  { version: 'stale' },
  { passed: true },
  { failures: ['arbitrary command'] }
]) {
  test('malformed report ' + JSON.stringify(report), async () => {
    const f = fixture({ report })
    assert.equal((await f.run()).status, 'verification_error')
    assert.deepEqual(f.writes, ['build'])
  })
}
