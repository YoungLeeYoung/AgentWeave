import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { rules } from '../src/rules.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { example, runtime } from '../src/runtime.ts'
import { simulation, choices } from '../src/adapter.ts'
import { runFlow, resolve } from '../src/core.ts'
import { createWorkspace } from '../src/workspace.ts'
import { serve } from '../server.ts'
function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'agentweave-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
test('dead run owners are reconciled without restarting interrupted writes', (t) => {
  const root = temp(t)
  runtime(root).close()
  const owner = spawnSync(process.execPath, ['--version'], { windowsHide: true }).pid
  const db = new DatabaseSync(join(root, 'runs.db'))
  for (const stage of ['build', 'repair', 'check', 'active']) {
    const record = {
      id: stage,
      owner: stage === 'active' ? process.pid : owner,
      status: 'running',
      events: [{ stage, state: 'running' }]
    }
    db.prepare("INSERT INTO records VALUES('run',?,?)").run(stage, JSON.stringify(record))
  }
  db.close()
  const app = runtime(root)
  assert.deepEqual(Object.fromEntries(app.list().map((r) => [r.id, r.status])), {
    build: 'reconcile',
    repair: 'reconcile',
    check: 'verification_error',
    active: 'running'
  })
  assert.throws(() => app.resume('repair'))
  app.close()
})
test('dead owner invalidates an outstanding replan without resuming the task', (t) => {
  const root = temp(t)
  runtime(root).close()
  const owner = spawnSync(process.execPath, ['--version'], { windowsHide: true }).pid
  const db = new DatabaseSync(join(root, 'runs.db'))
  const run = {
    id: randomUUID(),
    owner,
    status: 'awaiting_approval',
    events: [{ stage: 'build', state: 'failed' }],
    replans: [{ status: 'pending', id: randomUUID() }]
  }
  try {
    db.prepare("INSERT INTO records VALUES('run',?,?)").run(run.id, JSON.stringify(run))
  } finally {
    db.close()
  }
  const app = runtime(root)
  try {
    assert.equal(app.list()[0].replans[0].status, 'invalidated')
    assert.equal(app.list()[0].status, 'reconcile')
    assert.throws(() => app.decide(run.replans[0].id, true), /no_pending_plan/)
  } finally {
    app.close()
  }
})
test('unknown rules and arbitrary CLI tasks are refused before dispatch', (t) => {
  const app = runtime(temp(t))
  assert.throws(() => app.launch({ ...example, rule: 'unknown' }))
  assert.throws(() => app.launch({ ...example, task: 'other', lab: true }))
  assert.equal(app.list().length, 0)
  app.close()
})
for (const rule of rules)
  test('external checks for ' + rule.name, async (t) => {
    const id = randomUUID()
    const workspace = createWorkspace(temp(t), id, rule.name)
    const version = workspace.write('build', { file: 'score.mjs', token: id, pauseGuard: true }, id)
    const { passed } = await workspace.check(version, new AbortController().signal)
    assert.ok(passed)
  })
for (const action of ['reject', 'approve', 'cancel']) {
  test('explicit plan decision: ' + action, async (t) => {
    const root = temp(t),
      app = runtime(root)
    const { run, done } = app.launch({ ...example, requireApproval: true })
    try {
      const deadline = Date.now() + 5000
      while (run.status !== 'awaiting_approval' && Date.now() < deadline) await delay(20)
      assert.equal(run.status, 'awaiting_approval')
      assert.deepEqual(readdirSync(join(root, run.id)), [])
      assert.throws(() => app.decide(run.id, 'true'))
      if (action === 'cancel') app.cancel(run.id)
      else app.decide(run.id, action === 'approve')
      assert.throws(() => app.decide(run.id, true))
      const result = await done
      assert.equal(result.status, { approve: 'passed', reject: 'rejected', cancel: 'cancelled' }[action])
      if (action !== 'approve') assert.deepEqual(readdirSync(join(root, run.id)), [])
    } finally {
      app.cancel(run.id)
      await done
      app.close()
    }
  })
}
test('preflight and explicit repair fallback', () => {
  for (const maxRepairs of [-1, 2, null])
    assert.throws(() => resolve({ ...example, maxRepairs }, { catalog: choices }))
  const spec = structuredClone(example)
  delete spec.routes.repair
  assert.deepEqual(
    resolve(spec, { catalog: choices }).get('repair'),
    resolve(spec, { catalog: choices }).get('build')
  )
  spec.routes.review.platform = 'unknown'
  assert.throws(() => resolve(spec, { catalog: choices }), /missing_review/)
})
test('separate sessions, actual file, cross-platform review and SQLite history', async (t) => {
  const root = temp(t),
    app = runtime(root),
    spec = structuredClone(example)
  spec.routes.review.platform = 'opencode'
  app.template('test', spec)
  const { done } = app.launch(spec)
  spec.task = 'changed'
  const run = await done
  app.close()
  assert.equal(run.status, 'passed')
  assert.deepEqual(
    run.events.map((e) => e.stage),
    ['plan', 'build', 'check', 'repair', 'check', 'review']
  )
  assert.deepEqual(run.events[2].report.failures, ['暂停不加分'])
  assert.equal(run.events.at(-1).observed, 'opencode/reviewer-v1')
  assert.equal(new Set(run.events.filter((e) => e.target).map((e) => e.session)).size, 4)
  assert.ok(readFileSync(join(root, run.id, 'score.mjs'), 'utf8').includes(run.id))
  const reopened = runtime(root)
  assert.deepEqual(
    reopened.list()[0].receipts.map((r) => r.provider),
    ['A', 'B', 'B', 'A']
  )
  assert.ok(reopened.artifact(run.id, run.events[3].version).includes('!paused'))
  assert.ok(!reopened.artifact(run.id, run.events[1].version).includes('!paused'))
  assert.throws(() => reopened.artifact('../invalid', run.events[1].version))
  if (spawnSync('git', ['--version'], { windowsHide: true }).status === 0) {
    assert.match(await reopened.audit(run.id, run.events[1].version), /new file mode/)
    const patch = await reopened.audit(run.id, run.events[3].version)
    assert.match(patch, /^\+.*!paused/m)
    assert.match(patch, /^-.*points \+ 10/m)
    await assert.rejects(reopened.audit(run.id, '0'.repeat(64)), /unknown reference/)
  }
  assert.equal(reopened.list()[0].spec.task, example.task)
  assert.equal(reopened.list('template')[0].name, 'test')
  reopened.close()
})
test('zero repairs never enters review', async (t) => {
  const root = temp(t),
    app = runtime(root)
  const run = await app.launch({ ...example, maxRepairs: 0 }).done
  const resumed = await app.resume(run.id).done
  assert.deepEqual(
    resumed.events.map((e) => e.stage),
    ['restore', 'check']
  )
  assert.notEqual(resumed.id, run.id)
  writeFileSync(join(root, run.id, 'score.mjs'), 'changed')
  assert.throws(() => app.resume(run.id), /conflict/)
  app.close()
  assert.equal(run.status, 'needs_review')
  assert.equal(run.events.at(-1).stage, 'check')
})
test('call cap prevents repair and stops before a new request', async (t) => {
  const app = runtime(temp(t))
  const run = await app.launch({ ...example, maxCalls: 2 }).done
  app.close()
  assert.equal(run.status, 'budget_reached')
  assert.deepEqual(
    run.events.map((e) => e.stage),
    ['plan', 'build', 'check']
  )
})
test('cancel before dispatch', async (t) => {
  const app = runtime(temp(t))
  const { run, done } = app.launch(example)
  app.cancel(run.id)
  assert.equal((await done).status, 'cancelled')
  app.close()
})
test('read-only stages, single writer, version conflict', (t) => {
  const root = temp(t),
    id = randomUUID(),
    ws = createWorkspace(root, id)
  const change = { file: 'score.mjs', token: id, pauseGuard: false }
  for (const stage of ['plan', 'review']) assert.throws(() => ws.write(stage, change, id))
  assert.deepEqual(readdirSync(join(root, id)), [])
  assert.throws(() => createWorkspace(root, id))
  ws.write('build', change, id)
  writeFileSync(join(root, id, 'score.mjs'), 'user')
  assert.throws(() => ws.write('repair', change, id), /conflict/)
  assert.equal(ws.snapshot().code, 'user')
})
for (const fault of ['mismatch', 'removed', 'disconnect', 'limit', 'badplan', 'verifier']) {
  test(fault, async (t) => {
    const service = await simulation(fault)
    const root = temp(t),
      id = randomUUID(),
      ws = createWorkspace(root, id)
    const run = { id, spec: { ...example, quick: fault === 'disconnect' }, events: [] }
    const agent =
      fault === 'badplan'
        ? {
            catalog: choices,
            execute: async (_, target) => ({
              confirmed: target.model,
              observed: target.model,
              output: {}
            })
          }
        : service.adapter
    try {
      await runFlow(
        run,
        agent,
        ws,
        fault === 'verifier'
          ? {
              check() {
                throw Error()
              }
            }
          : ws,
        { save() {} },
        new AbortController().signal
      )
      assert.equal(
        run.status,
        fault === 'disconnect' ? 'reconcile' : fault === 'verifier' ? 'verification_error' : 'blocked'
      )
      if (fault !== 'verifier') assert.deepEqual(readdirSync(join(root, id)), [])
      if (['removed', 'mismatch'].includes(fault)) assert.equal(service.receipts.length, 0)
      if (fault === 'disconnect') assert.equal(service.receipts.length, 1)
    } finally {
      service.close()
    }
  })
}
test('dashboard reports partial usage without activating metadata-only models or repricing old runs', async (t) => {
  const root = temp(t)
  runtime(root).close()
  const profiles = JSON.parse(readFileSync('examples/model-catalog.json', 'utf8'))
  const { target } = profiles[0]
  const event = {
    stage: 'build',
    state: 'completed',
    at: 1704067201000,
    target,
    confirmed: target.model,
    observed: target.model,
    requests: 1,
    evidence: 'model_response',
    usage: { input: 9 }
  }
  const run = {
    id: randomUUID(),
    started: event.at,
    status: 'blocked',
    spec: {},
    project: 'fixture',
    events: [event]
  }
  const db = new DatabaseSync(join(root, 'runs.db'))
  try {
    db.prepare("INSERT INTO records VALUES('run',?,?)").run(run.id, JSON.stringify(run))
  } finally {
    db.close()
  }
  const server = serve(root, 0, [], profiles)
  await once(server, 'listening')
  try {
    const url = 'http://127.0.0.1:' + server.address().port
    const response = await fetch(url + '/events', { signal: AbortSignal.timeout(8000) })
    let text = ''
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      text += chunk
      if (text.includes('\n\n')) break
    }
    const state = JSON.parse(text.split('\n')[0].slice(6))
    assert.deepEqual(
      state.models,
      state.modelCatalog.map((m) => m.target)
    )
    assert.ok(!state.models.some((m) => m.model === target.model))
    const report = state.runs[0].usageTotals
    assert.equal(report.knownInput, 9)
    assert.equal(report.knownOutput, null)
    assert.equal(report.missingOutput, 1)
    assert.equal(report.unpriced, 1)
    assert.deepEqual(report.estimatedByCurrency, {})
    const csv = await (await fetch(url + '/runs.csv')).text()
    assert.match(csv, /unknown_price/)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})
test('local API rejects other origins, streams results', async (t) => {
  const server = serve(temp(t), 0)
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const post = (source) =>
    fetch(origin + '/run', {
      method: 'POST',
      headers: { origin: source, 'content-type': 'application/json' },
      body: JSON.stringify({ spec: example })
    })
  try {
    for (const [route, payload] of [
      ['/develop', { name: '../unregistered.json', spec: example }],
      [
        '/develop',
        {
          name: 'inventory.json',
          spec: { routes: { plan: { platform: 'remote', binding: 'anything' } } }
        }
      ],
      ['/routing', { name: 'unknown', label: 'unknown', spec: example }]
    ]) {
      const denied = await fetch(origin + route, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(payload)
      })
      assert.equal(denied.status, 400)
    }
    assert.equal((await fetch(origin + '/patch/' + randomUUID())).status, 400)
    const allocation = async (path, data) =>
      fetch(origin + path, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'invoice.json', ...data })
      })
    const preview = await (
      await allocation('/allocation', {
        policy: { mode: 'auto', preference: 'cost', budget: '1', currency: 'USD' }
      })
    ).json()
    assert.equal(preview.reason, 'no_candidate')
    assert.equal(
      (await allocation('/allocation/approve', { accepted: true, id: 'missing' })).status,
      400
    )
    const ui = await fetch(origin + '/app.js')
    assert.equal(ui.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(ui.headers.get('x-content-type-options'), 'nosniff')
    assert.equal((await post('https://example.org')).status, 400)
    const { id } = await (await post(origin)).json()
    const res = await fetch(origin + '/events', { signal: AbortSignal.timeout(8000) })
    let text = ''
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      text += chunk
      if (text.includes('"status":"passed"')) break
    }
    assert.ok(text.includes(id))
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})
