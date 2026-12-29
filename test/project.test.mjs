import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  existsSync,
  symlinkSync,
  readdirSync,
  rmSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { loadProject, projectWorkspace, safePath, hashFiles } from '../src/project.ts'
import { runFlow } from '../src/core.ts'
import { develop, projectSnapshot, verifiedPatch } from '../src/development.ts'
import { inferenceAdapter } from '../src/inference.ts'
import { chat } from '../src/local.ts'
import { deliver, recoverPatch } from '../src/delivery.ts'
import { exportCsv } from '../src/report.ts'
import { runtime } from '../src/runtime.ts'
import { projectPlanner } from '../src/project-planner.ts'
import { modelCatalog } from '../src/model-catalog.ts'
import { localLimits } from '../src/local.ts'
import { BeforeInferenceError } from '../src/execution-budget.ts'
import { createServer } from 'node:http'
import { once } from 'node:events'

const src = 'export const rate=3'
const old = 'export function calculate(n){return n}'
const main = "import {rate} from './rate.js'; export function calculate(n){return n*rate}"
const lib = "export {calculate} from './calculate.js'"
const catalog = ['planner', 'developer', 'fixer', 'reviewer'].map((binding) => ({
  platform: 'fixture',
  binding,
  provider: 'local',
  model: binding
}))
function setup(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'agentweave-project-')))
  t.after(() => rmSync(temp, { force: true, recursive: true }))
  const root = join(temp, 'original')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src/rate.js'), src)
  writeFileSync(join(root, 'src/calculate.js'), old)
  writeFileSync(join(root, '.env'), 'private-secret')
  const config = {
    root: 'original',
    read: ['src/rate.js'],
    write: ['src/calculate.js', 'src/index.js'],
    spec: {
      task: 'implement multiplication',
      maxRepairs: 1,
      routes: Object.fromEntries(
        ['plan', 'build', 'repair', 'review'].map((stage, i) => [
          stage,
          { platform: 'fixture', binding: catalog[i].binding }
        ])
      )
    },
    checks: [
      {
        name: 'multiply positive values',
        file: 'src/index.js',
        fn: 'calculate',
        args: [4],
        expected: 12
      }
    ]
  }
  const file = join(temp, 'trusted.json')
  writeFileSync(file, JSON.stringify(config))
  return { temp, root, project: loadProject(file), file, config }
}
function edits(code) {
  return { 'src/calculate.js': code, 'src/index.js': lib }
}
const policy = { mode: 'auto', preference: 'cost', currency: 'USD', budget: '1' }
function planningFixture(t) {
  const setupData = setup(t)
  const source = { kind: 'manual', updatedAtMs: 1 }
  const profiles = catalog.map((target, i) => ({
    target,
    source,
    available: true,
    configured: true,
    contextWindow: 8192,
    maxOutputTokens: 1536,
    capabilities: [['plan', 'code', 'repair', 'review'][i]],
    price: {
      currency: 'USD',
      inputPerMillion: '1',
      outputPerMillion: '2',
      source,
      validUntilMs: Number.MAX_SAFE_INTEGER
    }
  }))
  const live = [...catalog]
  const planner = projectPlanner(modelCatalog(profiles), () => live, localLimits)
  return { ...setupData, planner, profiles, live }
}
async function dynamicRun(t, cause, decision) {
  const { temp, project, profiles, live } = planningFixture(t)
  const spare = { ...catalog[1], binding: 'spare', model: 'spare' }
  live.push(spare)
  profiles.push({
    ...profiles[1],
    capabilities: ['code'],
    target: spare,
    price: { ...profiles[1].price, inputPerMillion: '2' }
  })
  if (cause === 'budget') {
    profiles[1].capabilities.push('javascript')
    profiles[1].price.inputPerMillion = '3'
  }
  const planner = projectPlanner(modelCatalog(profiles), () => live, localLimits)
  const preferences = { ...policy, preference: 'coverage' }
  const amount = planner.preview(project, preferences).amount
  const preview = planner.preview(project, { ...preferences, budget: cause === 'budget' ? amount : '1' })
  const { config, approved } = planner.approve(project, preview.id, true)
  const app = runtime(temp, profiles)
  const calls = []
  const adapter = inferenceAdapter(config, [...live], async (target, prompt, schema, signal, stage) => {
    calls.push(target.model)
    if (stage === 'plan' && cause === 'stale_plan') live.splice(1, 1)
    if (target.model === 'developer' && cause === 'model_unavailable')
      throw new BeforeInferenceError('model_unavailable')
    if (target.model === 'developer' && cause === 'transport') throw Error('transport')
    const bad =
      (cause === 'malformed_output' || cause === 'unknown_usage') && target.model === 'developer'
    const content = bad
      ? 'bad json'
      : JSON.stringify(
          {
            plan: { steps: ['use the agreed plan'] },
            build: edits(main),
            review: { accepted: true, reason: 'ok' }
          }[stage]
        )
    const excess = stage === 'plan' && cause === 'budget'
    if (target.model === 'spare') assert.ok(prompt.includes('use the agreed plan'))
    return {
      model: target.model,
      content,
      inputTokens:
        bad && cause === 'unknown_usage' ? undefined : excess ? preview.choices[0].input + 100 : 10,
      outputTokens: excess ? preview.choices[0].output : 10
    }
  })
  const { run, done } = app.project(config, 'demo', undefined, async () => true, adapter, approved)
  try {
    for (let n = 0; n < 300 && !run.ended && !run.replans?.length; n++)
      await new Promise((r) => setTimeout(r, 10))
    if (decision) {
      const pending = run.replans?.[0]
      assert.equal(
        pending?.status,
        'pending',
        JSON.stringify(run.events.map((e) => [e.stage, e.state, e.errorCode]))
      )
      assert.equal(pending.reason, cause)
      assert.equal(pending.proposal.choices[0].target.model, 'spare')
      assert.ok(!calls.includes('spare'))
      assert.throws(() => app.decide(run.id, true), /no_pending_plan/)
      if (decision === 'cancel') app.cancel(run.id)
      else app.decide(pending.id, decision === 'approve')
      assert.throws(() => app.decide(pending.id, true), /no_pending_plan/)
    } else assert.ok(run.ended)
    await done
    assert.equal(calls.filter((m) => m === 'planner').length, 1)
    const usage = app.usage(run.id)
    if (decision === 'approve') {
      assert.equal(
        run.status,
        'passed',
        JSON.stringify(run.events.map((e) => [e.stage, e.state, e.errorCode]))
      )
      assert.equal(run.replans[0].status, 'approved')
      assert.deepEqual(calls.slice(-2), ['spare', 'reviewer'])
      assert.equal(usage.totals.observedRequests, cause === 'malformed_output' ? 4 : 3)
      assert.equal(app.context(run.id).events.filter((e) => e.change.kind === 'writeIntent').length, 1)
      assert.equal(run.allocation.choices[1].target.model, 'developer')
      assert.equal(usage.budget.complete, true)
      assert.equal(app.list()[0].replans[0].status, 'approved')
    } else {
      assert.ok(!calls.includes('spare'))
      assert.equal(
        run.status,
        decision === 'reject'
          ? 'rejected'
          : decision === 'cancel'
            ? 'cancelled'
            : cause === 'transport'
              ? 'reconcile'
              : 'blocked'
      )
      if (!decision) assert.equal(run.replans, undefined)
    }
  } finally {
    app.close()
    await done
  }
}
for (const cause of ['stale_plan', 'model_unavailable', 'malformed_output', 'budget']) {
  test('approved suffix only resumes unfinished stages after ' + cause, (t) =>
    dynamicRun(t, cause, 'approve')
  )
}
test('rejecting a new allocation stops execution', (t) => dynamicRun(t, 'stale_plan', 'reject'))
test('cancellation invalidates a pending replacement', (t) => dynamicRun(t, 'stale_plan', 'cancel'))
test('uncertain write cannot trigger failover', (t) => dynamicRun(t, 'transport'))
test('invalid model output without usage cannot trigger failover', (t) => dynamicRun(t, 'unknown_usage'))
test('one-use allocation approval binds source and live routes, without dispatch on preview', (t) => {
  const { project, planner, root, live } = planningFixture(t)
  const preview = () => planner.preview(project, policy)
  const denied = preview()
  assert.throws(() => planner.approve(project, denied.id, false), /approval_required/)
  assert.throws(() => planner.approve(project, denied.id, true), /approval_required/)
  const changed = preview()
  writeFileSync(join(root, 'src/rate.js'), 'export const rate=4')
  assert.throws(() => planner.approve(project, changed.id, true), /stale_plan/)
  const absent = preview()
  live.pop()
  assert.throws(() => planner.approve(project, absent.id, true), /stale_plan/)
})
test('single-model approval covers all stages and expires before dispatch', async (t) => {
  const { temp, project, profiles } = planningFixture(t)
  const profile = { ...profiles[0], capabilities: ['plan', 'code', 'repair', 'review'] }
  let now = 100
  const planner = projectPlanner(
    modelCatalog([profile]),
    () => [profile.target],
    localLimits,
    () => now
  )
  const preview = () => planner.preview(project, { ...policy, mode: 'single' })
  const expired = preview()
  now = expired.expires
  assert.throws(() => planner.approve(project, expired.id, true), /approval_required/)
  const { config, approved } = planner.approve(project, preview().id, true)
  const app = runtime(temp, [profile])
  const log = []
  try {
    const adapter = inferenceAdapter(
      config,
      [profile.target],
      async (target, prompt, schema, signal, stage) => {
        log.push([stage, target.model])
        return {
          model: target.model,
          content: JSON.stringify(
            {
              plan: { steps: ['implement'] },
              build: edits(main),
              review: { accepted: true, reason: 'ok' }
            }[stage]
          ),
          inputTokens: 12,
          outputTokens: 8
        }
      }
    )
    const run = await app.project(config, 'demo', undefined, async () => true, adapter, approved).done
    assert.equal(run.status, 'passed')
    assert.deepEqual(log, [
      ['plan', 'planner'],
      ['build', 'planner'],
      ['review', 'planner']
    ])
    assert.equal(app.usage(run.id).totals.observedRequests, 3)
  } finally {
    app.close()
  }
})
test('approved allocation executes through plan approval, build, conditional repair and review', async (t) => {
  const { temp, project, planner, profiles } = planningFixture(t)
  const preview = planner.preview(project, policy)
  assert.equal(preview.ok, true)
  assert.equal(preview.choices.length, 4)
  preview.choices[0].target.model = 'tamper'
  const { config, approved } = planner.approve(project, preview.id, true)
  assert.throws(() => planner.approve(project, preview.id, true), /approval_required/)
  const app = runtime(temp, profiles)
  const log = []
  try {
    let approvals = 0
    const run = await app.project(
      config,
      'demo',
      undefined,
      async () => {
        approvals++
        return true
      },
      inferenceAdapter(config, catalog, generator(log)),
      approved
    ).done
    assert.equal(
      run.status,
      'passed',
      JSON.stringify(run.events.map((e) => [e.stage, e.errorCode, e.state]))
    )
    assert.equal(approvals, 1)
    assert.deepEqual(
      log.map((e) => e.target.model),
      catalog.map((c) => c.model)
    )
    assert.equal(run.allocation.amount, preview.amount)
    assert.deepEqual(app.context(run.id).constraints.budget, { currency: 'USD', amountMinor: 100 })
    assert.ok(log.every((item) => item.prompt.includes('Approved run budget: USD 1')))
    assert.equal(app.usage(run.id).totals.estimatedByCurrency.USD, '0.000112')
  } finally {
    app.close()
  }
})
test('automatic execution stops after rejected plan, unknown usage, overspend or lost binding', async (t) => {
  for (const reason of ['rejected', 'unknown_usage', 'budget', 'stale_plan']) {
    const { temp, project, planner, profiles, live } = planningFixture(t)
    const { config, approved } = planner.approve(project, planner.preview(project, policy).id, true)
    const app = runtime(temp, profiles)
    const log = [],
      generate = generator(log)
    try {
      const adapter = inferenceAdapter(config, catalog, async (...args) => {
        const reply = await generate(...args)
        if (reason === 'unknown_usage') delete reply.inputTokens
        if (reason === 'budget') reply.inputTokens = 1000000
        if (reason === 'stale_plan') live.pop()
        return reply
      })
      const run = await app.project(
        config,
        'demo',
        undefined,
        async () => reason !== 'rejected',
        adapter,
        approved
      ).done
      assert.equal(reason === 'rejected' ? run.status : run.allocationError, reason)
      assert.equal(log.length, 1)
    } finally {
      app.close()
    }
  }
})
function generator(log = [], override = {}) {
  return async (target, prompt) => {
    log.push({ target, prompt })
    const responses = {
      planner: { steps: ['share-rate-identifier'] },
      developer: edits(old),
      fixer: { defect: 'wrong rate', correctedFiles: edits(main) },
      reviewer: { accepted: true, reason: 'correct' },
      ...override
    }
    return {
      model: target.model,
      content: JSON.stringify(responses[target.model]),
      inputTokens: 12,
      outputTokens: 8
    }
  }
}
test('delivery recovery rechecks an approved snapshot without model calls and rejects conflicts', async (t) => {
  const { temp, project, root } = setup(t)
  const log = []
  const { done, folder } = develop(
    temp,
    project,
    'demo',
    { save() {} },
    new AbortController(),
    inferenceAdapter(project, catalog, generator(log))
  )
  const run = await done
  assert.equal(run.status, 'passed')
  const lost = { ...run, status: 'reconcile', patchSha256: undefined }
  const patch = join(folder, 'changes.patch')
  rmSync(patch)
  await assert.rejects(
    recoverPatch(temp, { ...lost, events: lost.events.slice(0, -1) }, project),
    /not_recoverable/
  )
  await assert.rejects(
    recoverPatch(temp, lost, { ...project, checks: [{ ...project.checks[0], expected: 0 }] }),
    /checks_failed/
  )
  const restored = await recoverPatch(temp, lost, project)
  assert.equal(restored.patchSha256, run.patchSha256)
  assert.equal(restored.status, 'passed')
  assert.equal(log.length, 4)
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), old)
  writeFileSync(patch, 'tampered')
  await assert.rejects(recoverPatch(temp, lost, project), /patch_mismatch/)
})
test('runtime pins price at dispatch, counts malformed response once and survives catalog changes', async (t) => {
  const { temp, project } = setup(t)
  const source = { kind: 'manual', updatedAtMs: 1 }
  const price = {
    source,
    currency: 'USD',
    inputPerMillion: '1',
    outputPerMillion: '2',
    validUntilMs: Number.MAX_SAFE_INTEGER
  }
  const profiles = catalog.map((target) => ({ target, source, price }))
  const app = runtime(temp, profiles)
  let id
  try {
    const adapter = inferenceAdapter(project, catalog, async (target, prompt) => {
      assert.ok(!prompt.includes('inputPerMillion'))
      return { model: target.model, content: 'not json', inputTokens: 10, outputTokens: 5 }
    })
    const run = await app.project(project, 'demo', new AbortController(), undefined, adapter).done
    id = run.id
    assert.equal(run.status, 'blocked')
    assert.equal(app.usage(id).totals.observedRequests, 1)
    assert.deepEqual(app.usage(id).totals.estimatedByCurrency, { USD: '0.00002' })
  } finally {
    app.close()
  }
  price.inputPerMillion = '100'
  const next = runtime(temp, profiles)
  try {
    assert.equal(next.describeModels(catalog)[0].profile.price.inputPerMillion, '100')
    assert.deepEqual(next.usage(id).totals.estimatedByCurrency, { USD: '0.00002' })
  } finally {
    next.close()
  }
})
test('runtime reopens both candidate revisions and the confirmed delivery receipt', async (t) => {
  const { temp, project } = setup(t)
  const app = runtime(temp)
  const adapter = inferenceAdapter(project, catalog, generator())
  let run, context
  try {
    run = await app.project(project, 'demo', new AbortController(), undefined, adapter).done
    assert.equal(run.status, 'passed')
    context = app.context(run.id)
    assert.deepEqual(
      context.events.filter((e) => e.change.kind === 'writeIntent').map((e) => e.source.stage),
      ['build', 'repair']
    )
    assert.equal(app.checkpoint(run.id).requiresReconciliation, false)
    await deliver(temp, run, project, true)
  } finally {
    app.close()
  }
  const reopened = runtime(temp)
  try {
    assert.deepEqual(reopened.context(run.id), context)
    const receipt = reopened.deliveryStatus(run.id)
    assert.equal(receipt.status, 'confirmed')
    assert.equal(receipt.version, reopened.checkpoint(run.id).version)
    const refs = context.events.filter((e) => e.change.kind === 'artifact').map((e) => e.change.ref)
    const current = refs.at(-1)
    const read = () => reopened.resolveArtifact(run.id, context.headHash, current)
    assert.equal(read()['src/calculate.js'], main)
    assert.throws(() => reopened.resolveArtifact(run.id, context.headHash, refs[1]), /artifact_conflict/)
    assert.equal(projectSnapshot(temp, run.id, refs[1].sha256)['src/calculate.js'], old)
    writeFileSync(join(temp, run.id, current.sha256 + '.json'), '{}')
    assert.throws(read, /artifact_conflict/)
  } finally {
    reopened.close()
  }
})
test('changed disk input after planning stops the next model dispatch', async (t) => {
  const { temp, project } = setup(t)
  const log = []
  const generate = generator(log)
  const adapter = inferenceAdapter(project, catalog, async (...args) => {
    const answer = await generate(...args)
    const run = app.list()[0]
    writeFileSync(join(temp, run.id, run.base + '.json'), '{}')
    return answer
  })
  const app = runtime(temp)
  try {
    const run = await app.project(project, 'demo', new AbortController(), undefined, adapter).done
    assert.equal(run.status, 'blocked')
    assert.deepEqual(
      log.map((e) => e.target.model),
      ['planner']
    )
    assert.equal(
      app.context(run.id).events.some((e) => e.change.kind === 'writeIntent'),
      false
    )
  } finally {
    app.close()
  }
})
test('stage input cap blocks before generation with no uncertain write or fallback', async (t) => {
  const { temp, project } = setup(t)
  const log = []
  project.spec.contextBudget = { default: 50000, build: 1 }
  const app = runtime(temp)
  try {
    const run = await app.project(
      project,
      'demo',
      new AbortController(),
      undefined,
      inferenceAdapter(project, catalog, generator(log))
    ).done
    assert.equal(run.status, 'blocked')
    assert.deepEqual(
      log.map((e) => e.target.model),
      ['planner']
    )
    const last = run.events.at(-1)
    assert.equal(last.errorCode, 'context_budget_exceeded')
    assert.equal(last.contextUsage.limit, 1)
    assert.ok(last.contextUsage.inputEstimate > 1)
    assert.equal(app.checkpoint(run.id).requiresReconciliation, false)
    assert.equal(
      app.context(run.id).events.some((e) => e.change.kind === 'writeIntent'),
      false
    )
  } finally {
    app.close()
  }
})
test('multi-file planning, failed test, repair, review, portable patch', async (t) => {
  const { temp, project, root } = setup(t)
  const log = []
  const adapter = inferenceAdapter(project, catalog, generator(log))
  const { done, folder, run } = develop(
    temp,
    project,
    'demo',
    { save() {} },
    new AbortController(),
    adapter
  )
  await done
  assert.equal(run.status, 'passed')
  assert.deepEqual(
    log.map((r) => r.target.binding),
    ['planner', 'developer', 'fixer', 'reviewer']
  )
  assert.ok(log[1].prompt.includes('share-rate-identifier'))
  assert.ok(log[2].prompt.includes('multiply positive values'))
  for (const { prompt } of log.slice(1)) {
    const packet = JSON.parse(prompt.split('\n').at(-1))
    assert.equal(packet.authorization, 'fixed')
    assert.deepEqual(packet.checks, ['multiply positive values'])
  }
  assert.ok(!JSON.stringify(log).includes('private-secret'))
  assert.deepEqual(run.events[2].report.failures, ['multiply positive values'])
  assert.deepEqual(run.events[2].report.reasons, ['mismatch'])
  assert.equal(run.events[4].report.passed, true)
  assert.equal(run.events[5].usage.input, 12)
  const csv = exportCsv([run])
  assert.ok(csv.includes('local_inference'))
  assert.ok(!csv.includes('share-rate-identifier'))
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), old)
  assert.ok(!existsSync(join(root, 'src/index.js')))
  const patch = join(folder, 'changes.patch')
  const result = spawnSync('git', ['apply', '--check', '-p2', patch], { cwd: root, windowsHide: true })
  assert.equal(result.status, 0, String(result.stderr))
  assert.match(readFileSync(patch, 'utf8'), /new file mode/)
  assert.deepEqual(verifiedPatch(temp, run), readFileSync(patch))
  assert.equal((await deliver(temp, run, project)).applied, false)
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), old)
  await assert.rejects(
    deliver(temp, run, { ...project, checks: [{ ...project.checks[0], expected: 15 }] }, true),
    /checks_failed/
  )
  assert.equal((await deliver(temp, run, project, true)).applied, true)
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), main)
  assert.equal(readFileSync(join(root, 'src/index.js'), 'utf8'), lib)
  await assert.rejects(deliver(temp, run, project, true), /source_changed/)
  assert.throws(() => verifiedPatch(temp, { ...run, status: 'needs_review' }), /unavailable/)
  writeFileSync(patch, 'tampered')
  assert.throws(() => verifiedPatch(temp, run), /conflict/)
  assert.equal(projectSnapshot(temp, run.id, run.events[3].version)['src/calculate.js'], main)
  writeFileSync(join(folder, run.events[3].version + '.json'), '{}')
  assert.throws(() => projectSnapshot(temp, run.id, run.events[3].version), /conflict/)
})
test('HTTP recipients get scoped goal, approved checks, current evidence and review feedback', async (t) => {
  const { temp, project } = setup(t)
  const requests = []
  const planMarker = 'plan-' + randomUUID()
  const feedback = 'Preserve the export and add a comment ' + 'x'.repeat(2000) + randomUUID()
  const final = main + ' // reviewed'
  const answers = [
    { steps: [planMarker] },
    edits(old),
    { correctedFiles: edits(main), defect: 'multiply' },
    { accepted: false, reason: feedback },
    { correctedFiles: edits(final), defect: 'comment' },
    { accepted: true, reason: 'resolved' }
  ]
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models')
      return res.end(JSON.stringify({ data: catalog.map((t) => ({ id: t.model })) }))
    let body = ''
    for await (const chunk of req) body += chunk
    const payload = JSON.parse(body)
    requests.push(payload)
    res.end(
      JSON.stringify({
        model: payload.model,
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answers.shift()) } }]
      })
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port + '/v1'
  const adapter = inferenceAdapter(project, catalog, (...args) => chat(url, 'fixture-key', ...args))
  const run = {
    id: randomUUID(),
    started: Date.now(),
    events: [],
    spec: { ...project.spec, maxRepairs: 2, maxCalls: 6, requireApproval: true }
  }
  const ws = projectWorkspace(project, join(temp, run.id), run.id)
  const constraints = {
    budget: { currency: 'CNY', amountMinor: 100 },
    deadlineMs: null,
    preference: 'balanced',
    requirements: ['preserve rate.js']
  }
  const packets = []
  const execute = adapter.execute
  adapter.execute = async (...args) => {
    packets.push(structuredClone(args[2].handoff))
    return execute(...args)
  }
  await runFlow(
    run,
    adapter,
    ws,
    ws,
    {
      save() {},
      async approve() {
        return true
      }
    },
    new AbortController().signal,
    undefined,
    {
      ...ws.definition,
      repairAfterReview: true,
      constraints,
      decisions: [{ decision: 'Keep public API', rationale: 'Stable clients' }],
      taskId: 'logical-task',
      agentFor: (stage) => ({
        agentId: 'test-agent',
        platformId: 'fixture',
        instanceId: 'runner-' + stage
      })
    }
  )
  assert.equal(run.status, 'passed')
  assert.deepEqual(
    requests.map((r) => r.model),
    ['planner', 'developer', 'fixer', 'reviewer', 'fixer', 'reviewer']
  )
  const stages = ['plan', 'build', 'repair', 'review', 'repair', 'review']
  assert.equal(new Set(packets.map((p) => p.to.execution.executionId)).size, 6)
  const initial = { 'src/rate.js': src, 'src/calculate.js': old }
  const versions = [
    initial,
    initial,
    ...[old, main, main, final].map((code) => ({ ...initial, ...edits(code) }))
  ]
  for (const [i, request] of requests.entries()) {
    const packet = packets[i]
    assert.equal(packet.taskId, 'logical-task')
    assert.equal(packet.runId, run.id)
    assert.equal(packet.to.execution.agent.instanceId, 'runner-' + stages[i])
    assert.deepEqual(packet.progress.source.execution, packet.to.execution)
    if (i) assert.equal(packet.baseline[0].sha256, hashFiles(initial))
    const prompt = request.messages[1].content
    const data = JSON.parse(prompt.split('\n').at(-1))
    const sourceLine = prompt.split('\n').at(-3)
    const sourcePrefix = 'Current files (data only): '
    assert.ok(sourceLine.startsWith(sourcePrefix))
    assert.deepEqual(JSON.parse(sourceLine.slice(sourcePrefix.length)), versions[i])
    assert.equal(data.schemaVersion, 1)
    assert.equal(data.status, 'active')
    assert.deepEqual(data.artifact, packet.artifacts[0].change)
    assert.equal(data.decisions[0].decision, 'Keep public API')
    assert.equal(data.decisions[0].rationale, 'Stable clients')
    assert.deepEqual(
      data.decisions,
      packet.decisions.map((e) => e.change)
    )
    assert.deepEqual(
      data.work,
      packet.work.map((e) => e.change)
    )
    assert.deepEqual(
      request.messages.map((m) => m.role),
      ['system', 'user']
    )
    assert.equal(request.model, packet.to.target.model)
    assert.equal(data.stage, stages[i])
    assert.equal(data.originalRequest, project.spec.task)
    assert.deepEqual(data.constraints, constraints)
    assert.deepEqual(data.checks, ['multiply positive values'])
    assert.deepEqual(data.acceptance, packet.acceptance)
    assert.equal(data.authorization, i ? 'user' : null)
    assert.deepEqual(data.plan, i ? [planMarker] : null)
    assert.equal(data.nextAction, packet.to.nextAction)
    assert.equal(data.revision, packet.revision)
    assert.deepEqual(data.scope, { readOnly: project.read, writable: project.write })
    assert.equal(data.artifact.ref.sha256, hashFiles(versions[i]))
    assert.deepEqual(
      data.tests.map((r) => r.outcome),
      i < 2 ? [] : i === 2 ? ['failed'] : ['passed']
    )
    if (i === 2) {
      assert.deepEqual(data.tests[0].failures, ['multiply positive values'])
      assert.deepEqual(data.tests[0].reasons, ['mismatch'])
    }
    assert.deepEqual(
      data.findings.map((f) => f.feedback),
      i >= 4 ? [feedback] : []
    )
    if (i >= 4) assert.equal(data.findings[0].refs[0].sha256, hashFiles(versions[3]))
    if (i >= 4) assert.equal(data.findings[0].status, i === 4 ? 'open' : 'needs_recheck')
    assert.ok(!prompt.includes(packet.to.execution.executionId))
    for (const privateText of ['private-secret', 'fixture-key', run.id, temp, 'Bearer '])
      assert.ok(!prompt.includes(privateText))
  }
  assert.ok(!JSON.stringify(run).includes('AgentWeave handoff'))
})

test('modified packets and swapped input snapshots never reach the generator', async (t) => {
  for (const tamper of ['packet', 'source']) {
    const { temp, project } = setup(t)
    const calls = []
    const adapter = inferenceAdapter(project, catalog, generator(calls))
    const execute = adapter.execute
    adapter.execute = async (...args) => {
      if (args[0] === 'build') {
        if (tamper === 'packet') args[2].handoff.acceptance = []
        else args[2].plan.context.sources['src/rate.js'] = 'swapped'
      }
      return execute(...args)
    }
    const { done } = develop(temp, project, 'demo', { save() {} }, new AbortController(), adapter)
    const result = await done
    assert.equal(calls.length, 1)
    assert.equal(
      result.events.at(-1).errorCode,
      tamper === 'packet' ? 'handoff_mismatch' : 'artifact_conflict'
    )
    assert.equal(
      result.events.some((e) => e.version),
      false
    )
  }
})

test('a changed expectation with unchanged check names is rejected before generation', async (t) => {
  const { temp, project } = setup(t)
  const calls = []
  const adapter = inferenceAdapter(project, catalog, generator(calls))
  const execute = adapter.execute
  adapter.execute = async (...args) => {
    if (args[0] === 'build') project.checks[0].expected = 42
    return execute(...args)
  }
  const result = await develop(temp, project, 'demo', { save() {} }, new AbortController(), adapter).done
  assert.equal(calls.length, 1)
  assert.equal(result.events.at(-1).errorCode, 'checks_conflict')
})

test('deny traversal, Windows devices, dot files and duplicate aliases', (t) => {
  for (const file of [
    '.env',
    '../x.js',
    'a/../../x.js',
    '/x.js',
    'C:/x.js',
    'x\\foo.js',
    'x:ads.js',
    'node_modules/lib.js',
    'CoN.js',
    'LPT2.js',
    'src/.git/x.js',
    'src/CON.audit.js',
    'src/.hidden.test.ts',
    'src/foo..bar.js',
    'src/types.d.ts',
    'src/index.tsx'
  ])
    assert.throws(() => safePath(file))
  const { config, file } = setup(t)
  config.write.push('src/RATE.js')
  writeFileSync(file, JSON.stringify(config))
  assert.throws(() => loadProject(file), /policy/)
})
test('directory links are refused', (t) => {
  const { temp, project, root } = setup(t)
  symlinkSync(join(root, 'src'), join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  project.read = ['linked/rate.js']
  assert.throws(() => projectWorkspace(project, join(temp, 'run'), randomUUID()), /policy/)
})
test('conflicting edit while model is working stops candidate creation', (t) => {
  const { temp, project, root } = setup(t)
  const id = randomUUID()
  const ws = projectWorkspace(project, join(temp, id), id)
  writeFileSync(join(root, 'src/rate.js'), 'user changed')
  assert.throws(
    () => ws.write('build', { token: id, edits: [{ path: 'src/calculate.js', code: main }] }, id),
    /conflict/
  )
  assert.equal(readFileSync(join(root, 'src/rate.js'), 'utf8'), 'user changed')
  assert.deepEqual(readdirSync(join(temp, id)), ['base'])
})
test('write attempts to read-only files fail before any changes', (t) => {
  const { temp, project } = setup(t)
  const id = randomUUID()
  const ws = projectWorkspace(project, join(temp, id), id)
  assert.throws(
    () =>
      ws.write(
        'build',
        {
          token: id,
          edits: [
            { path: 'src/calculate.js', code: main },
            { path: 'src/rate.js', code: 'bad' }
          ]
        },
        id
      ),
    /invalid_edit/
  )
  assert.deepEqual(readdirSync(join(temp, id)), ['base'])
})
for (const [title, code] of [
  ['loop interrupted', 'export function calculate(){while(true){}}'],
  ['no process bridge', 'export function calculate(){return process.pid}'],
  ['no filesystem access', "import fs from 'node:fs';export function calculate(){return 12}"],
  ['no network bridge', 'export function calculate(){return fetch("http://127.0.0.1/")}'],
  ['syntax failure', 'export function (']
])
  test(title, async (t) => {
    const { temp, project } = setup(t)
    const id = randomUUID()
    const ws = projectWorkspace(project, join(temp, id), id)
    const version = ws.write(
      'build',
      {
        token: id,
        edits: [
          { path: 'src/index.js', code: lib },
          { path: 'src/calculate.js', code }
        ]
      },
      id
    )
    const report = await ws.check(version, new AbortController().signal)
    assert.equal(report.passed, false)
    assert.equal(
      report.reasons[0],
      title === 'loop interrupted'
        ? 'timeout'
        : ['syntax failure', 'no filesystem access'].includes(title)
          ? 'module'
          : 'threw'
    )
  })
for (const [title, body, expected] of [
  ['argument mutation', 'n.pop();return 12', 12],
  ['non-finite result', 'return NaN', null],
  ['promise as empty object', 'return Promise.resolve(1)', {}],
  ['nested undefined', 'return {x:undefined}', {}]
])
  test('reject ' + title, async (t) => {
    const { temp, project } = setup(t)
    Object.assign(project.checks[0], { args: [[1, 2]], expected })
    const id = randomUUID()
    const ws = projectWorkspace(project, join(temp, id), id)
    const version = ws.write(
      'build',
      {
        token: id,
        edits: [
          { path: 'src/index.js', code: lib },
          { path: 'src/calculate.js', code: 'export function calculate(n){' + body + '}' }
        ]
      },
      id
    )
    assert.equal((await ws.check(version, new AbortController().signal)).passed, false)
  })
test('strict TS modules, virtual imports and type errors', async (t) => {
  const { temp, project } = setup(t)
  project.read = []
  project.write = ['src/index.ts', 'src/calculate.ts']
  project.checks[0].file = 'src/index.ts'
  const id = randomUUID()
  const ws = projectWorkspace(project, join(temp, id), id)
  const signal = new AbortController().signal
  const version = ws.write(
    'build',
    {
      token: id,
      edits: [
        { path: 'src/index.ts', code: "export {calculate} from './calculate.ts'" },
        { path: 'src/calculate.ts', code: 'export function calculate(n:number):string{return n*3}' }
      ]
    },
    id
  )
  const failed = await ws.check(version, signal)
  assert.equal(failed.passed, false)
  assert.match(failed.diagnostics.join(' '), /TS2322/)
  const fixed = ws.write(
    'repair',
    {
      token: id,
      edits: [
        {
          path: 'src/calculate.ts',
          code: 'export function calculate(n:number):number{return Math.floor(n*3)}'
        }
      ]
    },
    id
  )
  const report = await ws.check(fixed, signal)
  assert.equal(report.passed, true, JSON.stringify(report))
})
test('review rejection blocks patch release', async (t) => {
  const { temp, project } = setup(t)
  const adapter = inferenceAdapter(
    project,
    catalog,
    generator([], { developer: edits(main), reviewer: { accepted: false, reason: 'missing docs' } })
  )
  const { folder, done } = develop(temp, project, 'demo', { save() {} }, new AbortController(), adapter)
  const run = await done
  assert.equal(run.status, 'needs_review')
  assert.ok(!existsSync(join(folder, 'changes.patch')))
})
test('missing endpoint model prevents completion request', async () => {
  const urls = []
  const server = createServer((req, res) => {
    urls.push(req.url)
    res.end(JSON.stringify({ data: [{ id: 'different' }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await assert.rejects(
      chat(
        'http://127.0.0.1:' + server.address().port + '/v1',
        'fake',
        catalog[0],
        '',
        {},
        new AbortController().signal
      ),
      /catalog/
    )
    assert.deepEqual(urls, ['/v1/models'])
  } finally {
    server.close()
  }
})
test('response from wrong model stops project without writes', async (t) => {
  const { temp, project } = setup(t)
  const adapter = inferenceAdapter(project, catalog, async () => ({ model: 'wrong', content: '{}' }))
  const { done, folder } = develop(temp, project, 'demo', { save() {} }, new AbortController(), adapter)
  assert.equal((await done).status, 'blocked')
  assert.ok(!existsSync(join(folder, 'revision-1')))
})
