import test from 'node:test'
import assert from 'node:assert/strict'
import * as protocol from '../src/task-context.ts'
import { composeContext, validateContextBudget } from '../src/context-window.ts'
import { createTask, parseTask, applyDelta, buildHandoff, verifyHandoff } from '../src/task-context.ts'

const identity = { schemaVersion: 1, taskId: 'multiply', runId: 'run-1' }
const original = {
  ...identity,
  origin: { userId: 'user-1', atMs: 1000 },
  originalRequest: '实现乘法，保留旧导出。',
  acceptance: ['calculate(4) === 12'],
  constraints: {
    budget: { amountMinor: 100, currency: 'CNY' },
    deadlineMs: 6000,
    preference: 'balanced',
    requirements: ['不能修改 rate.js']
  }
}
const seed = { id: 'rate', sha256: 'a'.repeat(64) }
const output = { id: 'calculate', sha256: 'b'.repeat(64) }
const revised = { ...output, sha256: 'c'.repeat(64) }
const refs = [seed, output]
const target = (stage) => ({
  platform: 'fixture',
  provider: stage === 'plan' ? 'team-a' : 'team-b',
  model: stage,
  binding: 'slot-' + stage
})
const request = (stage, required = []) => ({
  stage,
  attemptId: 'attempt-' + stage,
  target: target(stage),
  required,
  nextAction: 'perform ' + stage
})
const plan = { kind: 'plan', steps: ['复用 rate'], checks: ['验证乘积'] }
const approval = {
  kind: 'approval',
  planRevision: 2,
  instructions: '仅修改 calculate 模块',
  checks: ['检查原导出', '验证乘积'],
  requiredInputs: ['rate']
}
const feedback = { kind: 'review', refs, verdict: 'changes_requested', feedback: '负数结果不正确' }
const failed = {
  kind: 'test',
  checkId: 'negative',
  refs,
  command: 'fixed-suite',
  outcome: 'failed',
  details: '负数用例失败'
}
function update(task, change, kind = 'host', stage = 'build', overrides = {}) {
  const delta = { ...identity, baseRevision: task.revision, change, ...overrides }
  const actor = {
    kind,
    stage,
    actorId: kind,
    atMs: 2000 + task.revision,
    attemptId: request(stage).attemptId,
    target: kind === 'model' ? target(stage) : null
  }
  return applyDelta(task, delta, actor)
}
function prepared() {
  let task = update(createTask(original), { kind: 'artifact', ref: seed, summary: '只读倍率' })
  task = update(task, plan, 'model', 'plan')
  return update(task, approval, 'user', 'plan')
}
function built() {
  return update(prepared(), { kind: 'artifact', ref: output, summary: '新增乘法导出' })
}
const roundTrip = (value) => JSON.parse(JSON.stringify(value))

test('stage views preserve the original goal, decisions and failure evidence at the exact input boundary', () => {
  const decision = { kind: 'decision', decision: '保留旧接口', rationale: '兼容现有调用方' }
  const done = { kind: 'work', id: 'done', description: 'old note', status: 'completed' }
  const diagnostic = '详细诊断'.repeat(300)
  const details = JSON.stringify({
    outcome: 'passed',
    failures: ['negative'],
    reasons: ['mismatch'],
    diagnostics: [diagnostic],
    secret: 'do-not-export'
  })
  let task = update(built(), decision)
  task = update(task, done)
  task = update(task, { ...failed, details }, 'verifier', 'check')
  const packet = buildHandoff(task, request('repair', refs), refs)
  const saved = roundTrip(packet)
  const schema = { type: 'object' }
  const prefix = 'immutable source 😀'
  const render = (p, budget, count) =>
    composeContext(p, { readOnly: [], writable: ['x.js'] }, prefix, schema, budget, count)
  const parse = (r) => JSON.parse(r.prompt.split('\n').at(-1))
  const full = render(packet)
  assert.equal(
    full.usage.inputEstimate,
    Buffer.byteLength(full.prompt) + Buffer.byteLength(JSON.stringify(schema))
  )
  assert.equal(parse(full).tests[0].diagnostics[0], diagnostic)
  const small = render(packet, { default: 1, repair: full.usage.inputEstimate - 1 })
  assert.equal(small.usage.omittedDiagnostics, 1)
  assert.equal(small.usage.summarizedWork, 1)
  assert.equal(parse(small).tests[0].outcome, 'failed')
  assert.deepEqual(parse(small).tests[0].failures, ['negative'])
  assert.deepEqual(parse(small).tests[0].reasons, ['mismatch'])
  assert.equal(parse(small).instructions, approval.instructions)
  assert.equal(render(packet, { repair: small.usage.inputEstimate }).prompt, small.prompt)
  assert.throws(
    () => render(packet, { repair: small.usage.inputEstimate - 1 }),
    /context_budget_exceeded/
  )
  assert.deepEqual(packet, saved)
  const review = render(buildHandoff(task, request('review', refs), refs))
  const planView = render(buildHandoff(task, request('plan', refs), refs))
  assert.equal(parse(review).tests[0].diagnostics, undefined)
  assert.deepEqual(parse(planView).tests, [])
  for (const r of [full, small, review, planView]) {
    const data = parse(r)
    assert.deepEqual(data.decisions, [decision])
    assert.equal(data.originalRequest, original.originalRequest)
    assert.deepEqual(data.constraints, original.constraints)
    assert.deepEqual(data.plan, plan.steps)
    assert.ok(!r.prompt.includes('do-not-export'))
  }
  assert.equal(
    render(packet, { repair: 42 }, (text, schema, stage, model) => {
      assert.equal(stage, 'repair')
      assert.deepEqual(model, packet.to.target)
      assert.ok(text.includes(prefix))
      assert.deepEqual(JSON.parse(schema), { type: 'object' })
      return 42
    }).usage.inputEstimate,
    42
  )
  const multiple = update(
    built(),
    { ...failed, details: JSON.stringify({ diagnostics: ['first', diagnostic] }) },
    'verifier',
    'check'
  )
  const partial = render(buildHandoff(multiple, request('repair', refs), refs), {
    repair: small.usage.inputEstimate + 100
  })
  assert.deepEqual(parse(partial).tests[0].diagnostics, ['first'])
  assert.equal(partial.usage.omittedDiagnostics, 1)
  assert.throws(() => render(packet, undefined, () => NaN), /invalid_token_estimate/)
})
test('input budgets reject unknown stages and invalid limits', () => {
  for (const bad of [
    null,
    {},
    [],
    { plan: 0 },
    { default: 1.5 },
    { build: -2 },
    { review: '200' },
    { other: 100 }
  ]) {
    assert.throws(() => validateContextBudget(bad), /invalid_context_budget/)
  }
})

test('one shared head serializes competing commits and deduplicates command retries', async () => {
  const head = protocol.createContextHead(createTask(original))
  const actor = {
    kind: 'host',
    actorId: 'coordinator',
    stage: 'build',
    attemptId: 'build-1',
    target: null,
    atMs: 123
  }
  const commands = ['one', 'two'].map((commandId) => ({
    ...identity,
    commandId,
    baseRevision: 0,
    baseHash: head.read().headHash,
    change: { kind: 'progress', status: 'active', detail: commandId }
  }))
  const results = await Promise.allSettled(commands.map(async (d) => head.commit(d, actor)))
  assert.deepEqual(
    results.map((r) => r.status),
    ['fulfilled', 'rejected']
  )
  assert.match(results[1].reason.message, /revision_conflict/)
  assert.equal(head.commit(commands[0], actor).revision, 1)
  const fork = applyDelta(createTask(original), commands[1], actor)
  assert.throws(
    () => head.commit({ ...commands[1], baseRevision: 1, baseHash: fork.headHash }, actor),
    /revision_conflict/
  )
  assert.throws(() => head.commit({ ...commands[1], commandId: 'one' }, actor), /command_conflict/)
  const copy = head.read()
  copy.originalRequest = 'edited'
  assert.equal(head.read().originalRequest, original.originalRequest)
})

test('changing the initial goal, constraints or event history invalidates a sealed snapshot', () => {
  const task = prepared()
  for (const mutate of [
    (t) => (t.originalRequest = 'edited'),
    (t) => (t.constraints.requirements = []),
    (t) => (t.events[0].change.summary = 'changed'),
    (t) => (t.events[0].source.actorId = 'someone else')
  ]) {
    const copy = roundTrip(task)
    mutate(copy)
    assert.throws(() => parseTask(copy), /integrity_conflict/)
  }
})

test('completed progress is terminal even with a different attempt', () => {
  const task = update(createTask(original), {
    kind: 'progress',
    status: 'completed',
    detail: 'finished'
  })
  assert.throws(
    () => update(task, { kind: 'progress', status: 'active', detail: 'again' }, 'host', 'repair'),
    /invalid_transition/
  )
})

test('legacy v1 is imported by value and a trusted head detects rollback', () => {
  const task = prepared()
  const old = roundTrip(task)
  delete old.headHash
  for (const e of old.events) {
    delete e.eventId
    delete e.commandId
  }
  const imported = parseTask(old)
  assert.deepEqual(
    imported.events.map((e) => e.change),
    task.events.map((e) => e.change)
  )
  assert.equal(old.headHash, undefined)
  assert.deepEqual(parseTask(roundTrip(imported), imported.headHash), imported)
  assert.throws(() => parseTask(task, imported.headHash), /integrity_conflict/)
  const stripped = roundTrip(task)
  delete stripped.headHash
  assert.throws(() => parseTask(stripped), /integrity_conflict/)
  assert.throws(() => parseTask(createTask(original), task.headHash), /integrity_conflict/)
})

test('attempt owner and model are bound independently, unknown requires reconciliation', () => {
  const execution = {
    executionId: 'e',
    agent: { platformId: 'fixture', agentId: 'agent', instanceId: 'a' }
  }
  const actor = {
    kind: 'host',
    stage: 'build',
    actorId: 'coordinator',
    atMs: 1,
    target: target('build'),
    attemptId: 'attempt-build',
    execution
  }
  const step = (task, status, source = actor) =>
    applyDelta(
      task,
      { ...identity, baseRevision: task.revision, change: { kind: 'attempt', status } },
      source
    )
  const started = step(prepared(), 'running')
  const req = { ...request('build', [seed]), execution }
  assert.deepEqual(buildHandoff(started, req, [seed]).to.execution, execution)
  assert.throws(
    () => step(started, 'succeeded', { ...actor, target: target('repair') }),
    /execution_conflict/
  )
  assert.throws(
    () =>
      step(started, 'succeeded', {
        ...actor,
        execution: { ...execution, agent: { ...execution.agent, instanceId: 'b' } }
      }),
    /execution_conflict/
  )
  assert.throws(
    () => step(started, 'succeeded', { ...actor, execution: { ...execution, executionId: 'other' } }),
    /execution_conflict/
  )
  const unknown = step(started, 'unknown')
  assert.throws(
    () =>
      step(unknown, 'running', {
        ...actor,
        attemptId: 'retry',
        execution: { ...execution, executionId: 'retry' }
      }),
    /reconciliation_required/
  )
  assert.throws(
    () => update(unknown, { kind: 'progress', status: 'completed', detail: 'done' }),
    /reconciliation_required/
  )
  assert.throws(() => buildHandoff(unknown, req, [seed]), /reconciliation_required/)
  assert.throws(() => step(unknown, 'running'), /invalid_transition/)
  const done = step(step(unknown, 'reconciling'), 'succeeded')
  assert.throws(() => step(done, 'running'), /invalid_transition/)
  assert.throws(() => buildHandoff(done, req, [seed]), /execution_conflict/)
})

test('new approval invalidates older test evidence even when bytes are unchanged', () => {
  const t = update(built(), failed, 'verifier', 'check')
  const revised = update(t, { ...approval, checks: ['different check'] }, 'user', 'plan')
  assert.deepEqual(buildHandoff(revised, request('review', refs), refs).tests, [])
  assert.throws(() => buildHandoff(revised, request('repair', refs), refs), /missing_feedback/)
})

test('approval cannot silently move from one input snapshot to another', () => {
  const next = { ...seed, sha256: 'd'.repeat(64) }
  assert.throws(() => {
    const changed = update(prepared(), { kind: 'artifact', ref: next, summary: 'external replacement' })
    buildHandoff(changed, request('build', [next]), [next])
  }, /baseline_conflict/)
})

test('prior review stays visible for recheck but cannot authorize repair of a new version', () => {
  const reviewed = update(built(), feedback, 'model', 'review')
  const changed = update(
    reviewed,
    { kind: 'artifact', ref: revised, summary: 'updated' },
    'host',
    'repair'
  )
  const inventory = [seed, revised]
  assert.throws(() => buildHandoff(changed, request('repair', inventory), inventory), /missing_feedback/)
  assert.equal(
    buildHandoff(changed, request('review', inventory), inventory).findings[0].status,
    'needs_recheck'
  )
})

test('V1 snapshots round trip, reject malformed records and do not share mutable data', () => {
  const input = roundTrip(original)
  const initial = createTask(input)
  input.constraints.requirements.length = 0
  assert.deepEqual(initial.constraints, original.constraints)
  const task = prepared()
  assert.deepEqual(parseTask(roundTrip(task)), task)
  for (const patch of [
    { schemaVersion: 2 },
    { originalRequest: ' ' },
    { revision: 4 },
    { events: null },
    { constraints: { ...original.constraints, budget: { amountMinor: -1, currency: 'CNY' } } },
    { transcript: 'extra' }
  ])
    assert.throws(() => parseTask({ ...task, ...patch }))
  const forged = roundTrip(task)
  forged.events[2].source.kind = 'model'
  forged.events[2].source.target = target('plan')
  assert.throws(() => parseTask(forged), /untrusted_change/)
  assert.throws(() => update(task, { kind: 'work', id: 'x', description: 'fix', status: 'unknown' }))
  assert.throws(() =>
    update(task, { kind: 'artifact', ref: { ...seed, sha256: 'invalid' }, summary: 'bad' })
  )
})

test('deltas are revision-bound, cannot impersonate approval or overwrite confirmed facts', () => {
  const t = prepared()
  const before = roundTrip(t)
  const proposal = { kind: 'suggestion', description: '放宽验收' }
  for (const patch of [
    { baseRevision: 1 },
    { runId: 'other' },
    { taskId: 'other' },
    { schemaVersion: 0 },
    { source: {} },
    { originalRequest: 'replace' }
  ])
    assert.throws(() => update(t, proposal, 'model', 'plan', patch))
  for (const change of [
    approval,
    failed,
    { kind: 'decision', decision: 'x', rationale: 'y' },
    { kind: 'artifact', ref: output, summary: 'x' }
  ])
    assert.throws(() => update(t, change, 'model'), /untrusted_change/)
  const next = update(t, proposal, 'model', 'plan')
  assert.deepEqual(t, before)
  assert.equal(next.revision, 4)
  assert.equal(next.events.at(-1).source.target.model, 'plan')
  const replanned = update(next, plan, 'model', 'plan')
  assert.throws(() => buildHandoff(replanned, request('build', [seed]), [seed]), /approval_required/)
  assert.throws(() => update(replanned, approval, 'user'), /plan_conflict/)
})

test('fresh recipients can plan, build, review and repair from independent JSON packages', () => {
  const send = (ctx, to, inventory) => roundTrip(buildHandoff(parseTask(roundTrip(ctx)), to, inventory))
  const first = send(createTask(original), request('plan'), [])
  assert.equal(first.plan, null)
  let t = update(
    prepared(),
    { kind: 'decision', decision: '复用常量', rationale: '避免重复定义' },
    'user'
  )
  const item = { kind: 'work', id: 'calc', description: '实现乘法', status: 'pending' }
  t = update(t, item)
  t = update(t, { ...item, status: 'active' })
  t = update(t, {
    kind: 'artifact',
    ref: { id: 'private', sha256: 'd'.repeat(64) },
    summary: 'DO_NOT_SEND'
  })
  const build = send(t, request('build', [seed]), [seed])
  assert.equal(build.work.length, 1)
  assert.equal(build.work[0].change.status, 'active')
  assert.ok(!JSON.stringify(build).includes('DO_NOT_SEND'))
  assert.deepEqual(build.plan.change, plan)
  assert.deepEqual(build.approval.change, approval)
  assert.notEqual(first.to.target.binding, build.to.target.binding)
  t = update(t, { kind: 'artifact', ref: output, summary: '实际改动' })
  t = update(t, { ...item, status: 'completed' })
  t = update(t, { ...item, id: 'boundary', description: '核对边界', status: 'blocked' })
  t = update(t, { ...failed, outcome: 'passed', details: '乘法测试通过' }, 'verifier', 'check')
  const review = send(t, request('review', refs), refs)
  assert.equal(review.tests[0].source.kind, 'verifier')
  assert.deepEqual(
    review.work.map((e) => e.change.status),
    ['completed', 'blocked']
  )
  t = update(t, feedback, 'model', 'review')
  const repair = send(t, request('repair', refs), refs)
  for (const packet of [first, build, review, repair]) {
    assert.equal(packet.originalRequest, original.originalRequest)
    assert.deepEqual(packet.constraints, original.constraints)
    assert.deepEqual(packet.acceptance, original.acceptance)
    assert.equal(packet.to.nextAction, 'perform ' + packet.to.stage)
    assert.ok(!('events' in packet))
  }
  assert.equal(repair.findings[0].change.feedback, feedback.feedback)
  assert.equal(repair.findings[0].source.target.model, 'review')
  assert.equal(repair.decisions[0].change.rationale, '避免重复定义')
  assert.deepEqual(
    repair.artifacts.map((e) => e.change.ref),
    refs
  )
  const reviewRevision = t.revision
  t = update(t, { kind: 'artifact', ref: revised, summary: '修复负数' }, 'host', 'repair')
  const recheck = send(t, request('review', [seed, revised]), [seed, revised])
  assert.deepEqual(recheck.tests, [])
  assert.equal(recheck.findings.length, 1)
  t = update(t, { kind: 'resolve', reviewRevision, reason: '人工核对修复' }, 'user', 'review')
  assert.deepEqual(send(t, request('review', [seed, revised]), [seed, revised]).findings, [])
  assert.throws(
    () => update(t, { kind: 'resolve', reviewRevision, reason: 'again' }, 'host'),
    /review_conflict/
  )
})

test('artifact availability, version, approval and repair cause are mandatory', () => {
  const t = built()
  assert.throws(() => buildHandoff(createTask(original), request('build'), []), /approval_required/)
  assert.throws(() => buildHandoff(t, request('build'), refs), /missing_artifact/)
  assert.throws(() => buildHandoff(t, request('review', refs), [seed]), /missing_artifact/)
  assert.throws(() => buildHandoff(t, request('review', refs), [seed, revised]), /artifact_conflict/)
  assert.throws(() => buildHandoff(t, request('review', [seed, seed]), refs), /duplicate_artifact/)
  assert.throws(() => buildHandoff(t, request('repair', refs), refs), /missing_feedback/)
  assert.throws(
    () => update(t, { ...failed, refs: [revised] }, 'verifier', 'check'),
    /artifact_conflict/
  )
  const bad = update(t, failed, 'verifier', 'check')
  const accepted = update(bad, { ...feedback, verdict: 'accepted' }, 'model', 'review')
  const repair = buildHandoff(accepted, request('repair', refs), refs)
  assert.equal(repair.tests[0].change.outcome, 'failed')
})

test('a rerun supersedes only the same check and infrastructure errors do not request code repair', () => {
  const initial = update(built(), failed, 'verifier', 'check')
  const passed = update(
    initial,
    { ...failed, outcome: 'passed', details: '复测通过' },
    'verifier',
    'check'
  )
  const unavailable = update(
    passed,
    { ...failed, checkId: 'other', outcome: 'error', details: '环境异常' },
    'verifier',
    'check'
  )
  const t = update(
    unavailable,
    { kind: 'progress', status: 'blocked', detail: '等待复测' },
    'host',
    'check'
  )
  const packet = buildHandoff(t, request('review', refs), refs)
  assert.equal(packet.progress.source.stage, 'check')
  assert.equal(packet.progress.change.status, 'blocked')
  assert.deepEqual(
    packet.tests.map((e) => e.change.outcome),
    ['passed', 'error']
  )
  assert.throws(() => buildHandoff(t, request('repair', refs), refs), /missing_feedback/)
  assert.equal(t.events.filter((e) => e.change.kind === 'test').length, 3)
})

test('host review-only scope cannot approve edits or impersonate a user', () => {
  const initial = update(createTask(original), { kind: 'artifact', ref: seed, summary: 'restored' })
  const contract = {
    kind: 'contract',
    mode: 'review-only',
    planRevision: null,
    checks: ['retest'],
    requiredInputs: ['rate']
  }
  assert.throws(() => update(initial, contract, 'model'), /untrusted_change/)
  const t = update(initial, contract, 'host', 'review')
  assert.equal(buildHandoff(t, request('review', [seed]), [seed]).approval, null)
  for (const stage of ['build', 'repair'])
    assert.throws(() => buildHandoff(t, request(stage, [seed]), [seed]), /approval_required/)
})

test('handoff verification rejects tampering, stale packages and wrong recipients', () => {
  const t = built(),
    to = request('review', refs)
  const packet = buildHandoff(t, to, refs)
  assert.deepEqual(verifyHandoff(roundTrip(packet), t, to, refs), packet)
  for (const altered of [
    { ...packet, originalRequest: 'other' },
    { ...packet, artifacts: [] },
    { ...packet, constraints: null },
    { ...packet, schemaVersion: 9 },
    { ...packet, transcript: 'extra' }
  ])
    assert.throws(() => verifyHandoff(altered, t, to, refs), /handoff_mismatch/)
  assert.throws(
    () => verifyHandoff(packet, t, { ...to, target: target('build') }, refs),
    /handoff_mismatch/
  )
  assert.throws(
    () => verifyHandoff(packet, update(t, failed, 'verifier', 'check'), to, refs),
    /handoff_mismatch/
  )
  packet.plan.change.steps.length = 0
  assert.deepEqual(t.events[1].change, plan)
})
