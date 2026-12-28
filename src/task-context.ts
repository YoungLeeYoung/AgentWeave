import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'

// JSON-only domain contract. Parsers copy the accepted fields and reject unknown ones.
type Parser<T> = (value: unknown) => T
function requireValue(ok: unknown, code = 'invalid_context'): asserts ok {
  if (!ok) throw Error(code)
}
function text(value: unknown) {
  requireValue(typeof value === 'string' && value.trim() && !value.includes('\0'))
  return value
}
function integer(value: unknown) {
  requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  return value
}
function oneOf<const T extends readonly (string | number)[]>(...choices: T) {
  return (value: unknown): T[number] => {
    requireValue(choices.some((c) => c === value))
    return value as T[number]
  }
}
function list<T>(parse: Parser<T>, min = 0) {
  return (value: unknown) => {
    requireValue(Array.isArray(value) && value.length >= min)
    return Array.from(value, parse)
  }
}
function object(value: unknown): asserts value is Record<string, unknown> {
  requireValue(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
}
type Shape = Record<string, Parser<unknown>>
type Parsed<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> }
function fields<S extends Shape, O extends Shape = {}>(schema: S, optional?: O) {
  return (value: unknown) => {
    object(value)
    const keys = [
      ...Object.keys(schema),
      ...Object.keys(optional ?? {}).filter((k) => Object.hasOwn(value, k))
    ]
    requireValue(Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k)))
    return Object.fromEntries(keys.map((k) => [k, (schema[k] ?? optional![k])(value[k])])) as Parsed<S> &
      Partial<Parsed<O>>
  }
}
function nullable<T>(parse: Parser<T>) {
  return (value: unknown) => (value === null ? null : parse(value))
}
const version = oneOf(1)
const identity = { schemaVersion: version, taskId: text, runId: text }
const constraints = fields({
  budget: nullable(fields({ currency: text, amountMinor: integer })),
  deadlineMs: nullable(integer),
  preference: nullable(oneOf('quality', 'balanced', 'cost', 'speed')),
  requirements: list(text)
})
const origin = fields({ userId: text, atMs: integer })
const goal = { ...identity, originalRequest: text, acceptance: list(text), constraints, origin }
const modelFields = { provider: text, model: text, binding: text }
export type ModelRef = Parsed<typeof modelFields>
const target = fields({ platform: text, ...modelFields })
const agent = fields({ platformId: text, agentId: text, instanceId: text })
export type AgentRef = ReturnType<typeof agent>
const execution = fields({ executionId: text, agent: nullable(agent) })
export type ExecutionRef = ReturnType<typeof execution>
const stage = oneOf('plan', 'build', 'check', 'review', 'repair')
const source = fields(
  {
    kind: oneOf('user', 'model', 'host', 'verifier'),
    actorId: text,
    atMs: integer,
    stage,
    attemptId: text,
    target: nullable(target)
  },
  { execution }
)
const status = oneOf('pending', 'active', 'blocked', 'completed')
const attemptStatus = oneOf('running', 'succeeded', 'failed', 'cancelled', 'unknown', 'reconciling')
export type AttemptStatus = ReturnType<typeof attemptStatus>
function digest(value: unknown) {
  const hash = text(value)
  requireValue(/^[0-9a-f]{64}$/.test(hash))
  return hash
}
const artifact = fields({ id: text, sha256: digest })
export { artifact as parseArtifactRef }
const changes = {
  plan: fields({ kind: oneOf('plan'), steps: list(text, 1), checks: list(text, 1) }),
  contract: fields(
    {
      kind: oneOf('contract'),
      mode: oneOf('fixed', 'review-only'),
      planRevision: nullable(integer),
      checks: list(text, 1),
      requiredInputs: list(text, 1)
    },
    { checksDigest: digest }
  ),
  approval: fields(
    {
      kind: oneOf('approval'),
      planRevision: integer,
      instructions: text,
      checks: list(text, 1),
      requiredInputs: list(text)
    },
    { checksDigest: digest }
  ),
  decision: fields({ kind: oneOf('decision'), decision: text, rationale: text }),
  progress: fields({ kind: oneOf('progress'), status, detail: text }),
  attempt: fields({ kind: oneOf('attempt'), status: attemptStatus }),
  writeIntent: fields({ kind: oneOf('writeIntent'), base: artifact }),
  work: fields({ kind: oneOf('work'), id: text, description: text, status }),
  artifact: fields({ kind: oneOf('artifact'), ref: artifact, summary: text }, { parentSha256: digest }),
  test: fields({
    kind: oneOf('test'),
    checkId: text,
    refs: list(artifact, 1),
    command: nullable(text),
    outcome: oneOf('passed', 'failed', 'error'),
    details: text
  }),
  review: fields({
    kind: oneOf('review'),
    refs: list(artifact, 1),
    verdict: oneOf('accepted', 'changes_requested'),
    feedback: text
  }),
  resolve: fields({ kind: oneOf('resolve'), reviewRevision: integer, reason: text }),
  suggestion: fields({ kind: oneOf('suggestion'), description: text })
}
function change(value: unknown) {
  object(value)
  const kind = text(value.kind)
  requireValue(Object.hasOwn(changes, kind))
  return changes[kind as keyof typeof changes](value)
}
const event = fields({ revision: integer, source, change }, { commandId: text, eventId: digest })
const delta = fields(
  { ...identity, baseRevision: integer, change },
  { commandId: text, baseHash: digest }
)
const snapshot = fields({ ...goal, revision: integer, events: list(event) }, { headHash: digest })
export type TaskContextV1 = ReturnType<typeof snapshot>
export type ContextDelta = ReturnType<typeof delta>
export type Provenance = ReturnType<typeof source>
export type ArtifactRef = ReturnType<typeof artifact>
type Entry = ReturnType<typeof event>
type Kind = Entry['change']['kind']
type EntryOf<K extends Kind> = Entry & { change: Extract<Entry['change'], { kind: K }> }

function ofKind<K extends Kind>(entries: Entry[], kind: K) {
  return entries.filter((e): e is EntryOf<K> => e.change.kind === kind)
}
function latestBy<T>(rows: T[], key: (row: T) => string) {
  return new Map(rows.map((row) => [key(row), row]))
}
function currentArtifacts(events: Entry[]) {
  return latestBy(ofKind(events, 'artifact'), (e) => e.change.ref.id)
}
function transition(from: ReturnType<typeof status> | undefined, to: ReturnType<typeof status>) {
  if (!from) return
  requireValue(from !== 'completed' && (to !== 'pending' || from === 'pending'), 'invalid_transition')
}
export function hasPendingWrite(history: Entry[]) {
  const intent = ofKind(history, 'writeIntent').at(-1)
  if (!intent) return false
  return !ofKind(history, 'artifact').some(
    (e) =>
      e.revision > intent.revision &&
      e.source.execution?.executionId === intent.source.execution?.executionId &&
      e.change.ref.id === intent.change.base.id &&
      e.change.parentSha256 === intent.change.base.sha256
  )
}
function checkEntry(history: Entry[], entry: Entry) {
  const { source: s, change: c } = entry
  requireValue(entry.revision === history.length + 1, 'revision_conflict')
  requireValue(s.kind !== 'model' || s.target !== null, 'missing_target')
  requireValue(ofKind(history, 'progress').at(-1)?.change.status !== 'completed', 'invalid_transition')
  const latestAttempt = ofKind(history, 'attempt').findLast((e) => e.source.attemptId === s.attemptId)
  if (latestAttempt && (s.execution || s.kind === 'model')) {
    requireValue(
      latestAttempt.source.execution?.executionId === s.execution?.executionId,
      'execution_conflict'
    )
    if (c.kind !== 'attempt')
      requireValue(latestAttempt.change.status === 'running', 'invalid_transition')
  }
  if (s.execution) {
    const previous = history.find(
      (e) => e.source.execution?.executionId === s.execution!.executionId
    )?.source
    requireValue(
      !previous ||
        (previous.stage === s.stage &&
          previous.attemptId === s.attemptId &&
          isDeepStrictEqual(previous.execution, s.execution) &&
          isDeepStrictEqual(previous.target, s.target)),
      'execution_conflict'
    )
  }
  const allowed: Record<Kind, string[]> = {
    plan: ['model', 'user', 'host'],
    contract: ['host'],
    approval: ['user'],
    decision: ['user', 'host'],
    progress: ['host'],
    attempt: ['host'],
    writeIntent: ['host'],
    work: ['host', 'user'],
    artifact: ['host'],
    test: ['verifier'],
    review: ['model', 'user'],
    resolve: ['user', 'host'],
    suggestion: ['model', 'user']
  }
  requireValue(allowed[c.kind].includes(s.kind), 'untrusted_change')
  if (c.kind === 'writeIntent') {
    requireValue(
      c.base.id === 'workspace' &&
        s.execution &&
        latestAttempt?.change.status === 'running' &&
        (s.stage === 'build' || s.stage === 'repair') &&
        currentArtifacts(history).get(c.base.id)?.change.ref.sha256 === c.base.sha256 &&
        !ofKind(history, 'writeIntent').some((e) => e.source.attemptId === s.attemptId),
      'write_conflict'
    )
  }
  if (
    (c.kind === 'attempt' && c.status === 'running' && !latestAttempt) ||
    (c.kind === 'progress' && c.status === 'completed')
  ) {
    requireValue(!hasPendingWrite(history), 'reconciliation_required')
    for (const prior of latestBy(ofKind(history, 'attempt'), (e) => e.source.attemptId).values()) {
      requireValue(prior.change.status !== 'running', 'attempt_busy')
      requireValue(!['unknown', 'reconciling'].includes(prior.change.status), 'reconciliation_required')
    }
  }
  if (c.kind === 'attempt') {
    requireValue(s.execution, 'missing_execution')
    const prev = latestAttempt
    if (!prev) requireValue(c.status === 'running', 'invalid_transition')
    else {
      requireValue(prev.source.execution?.executionId === s.execution.executionId, 'execution_conflict')
      const from = prev.change.status
      requireValue(
        from === 'unknown'
          ? c.status === 'reconciling'
          : (from === 'running' || from === 'reconciling') &&
              ['succeeded', 'failed', 'cancelled', 'unknown'].includes(c.status),
        'invalid_transition'
      )
    }
  }
  if (c.kind === 'progress') transition(ofKind(history, 'progress').at(-1)?.change.status, c.status)
  if (c.kind === 'artifact' && c.parentSha256 !== undefined) {
    const prior = currentArtifacts(history).get(c.ref.id)
    requireValue(
      prior?.change.ref.sha256 === c.parentSha256 &&
        ['build', 'repair'].includes(s.stage) &&
        s.execution &&
        latestAttempt?.change.status === 'running',
      'baseline_conflict'
    )
  }
  if (c.kind === 'plan') requireValue(s.stage === 'plan', 'wrong_stage')
  if (c.kind === 'approval' || c.kind === 'contract') {
    const latest = ofKind(history, 'plan').at(-1)?.revision ?? null
    requireValue(latest === c.planRevision, 'plan_conflict')
    if (c.kind === 'contract') {
      requireValue(
        (c.mode === 'review-only') === (latest === null) && !ofKind(history, 'approval').length,
        'plan_conflict'
      )
    }
    const known = currentArtifacts(history)
    requireValue(new Set(c.requiredInputs).size === c.requiredInputs.length, 'duplicate_artifact')
    requireValue(
      c.requiredInputs.every((id) => known.has(id)),
      'missing_artifact'
    )
  }
  if (c.kind === 'work') {
    const prior = ofKind(history, 'work').findLast((e) => e.change.id === c.id)
    transition(prior?.change.status, c.status)
    requireValue(
      !prior || (prior.change.description === c.description && prior.change.status !== 'completed'),
      'work_conflict'
    )
  }
  if (c.kind === 'test' || c.kind === 'review') {
    requireValue(s.stage === (c.kind === 'test' ? 'check' : 'review'), 'wrong_stage')
    const available = currentArtifacts(history)
    requireValue(new Set(c.refs.map((r) => r.id)).size === c.refs.length, 'duplicate_artifact')
    for (const ref of c.refs)
      requireValue(available.get(ref.id)?.change.ref.sha256 === ref.sha256, 'artifact_conflict')
  }
  if (c.kind === 'resolve') {
    const prior = history[c.reviewRevision - 1]?.change
    requireValue(
      prior?.kind === 'review' &&
        prior.verdict === 'changes_requested' &&
        !ofKind(history, 'resolve').some((e) => e.change.reviewRevision === c.reviewRevision),
      'review_conflict'
    )
  }
}

// Hash only canonical parser output, whose field order is defined above.
function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function eventHash(parent: string, entry: Entry) {
  return hash([parent, entry.revision, entry.commandId, entry.source, entry.change])
}
export function createTask(input: Parsed<typeof goal>): TaskContextV1 {
  const initial = fields(goal)(input)
  return { ...initial, revision: 0, events: [], headHash: hash(initial) }
}
export function parseTask(value: unknown, expectedHead?: string): TaskContextV1 {
  const task = snapshot(value)
  requireValue(task.revision === task.events.length, 'revision_conflict')
  const { events, revision, headHash, ...initial } = task
  let parent = hash(initial)
  const commands = new Set<string>()
  const history: Entry[] = []
  for (const e of events) {
    checkEntry(history, e)
    // Only a fully legacy record may be upgraded. Never accept a partially stripped chain.
    if (headHash === undefined) {
      requireValue(e.commandId === undefined && e.eventId === undefined, 'integrity_conflict')
      e.commandId = 'legacy:' + e.revision
    }
    requireValue(e.commandId && !commands.has(e.commandId), 'command_conflict')
    commands.add(e.commandId)
    parent = eventHash(parent, e)
    if (headHash !== undefined) requireValue(e.eventId === parent, 'integrity_conflict')
    e.eventId = parent
    history.push(e)
  }
  requireValue(
    (headHash === undefined || headHash === parent) &&
      (expectedHead === undefined || expectedHead === parent),
    'integrity_conflict'
  )
  task.headHash = parent
  return task
}
// Provenance must come from the caller's authenticated boundary, never from model output.
export function applyDelta(
  input: TaskContextV1,
  update: ContextDelta,
  producer: Provenance
): TaskContextV1 {
  const task = parseTask(input)
  const d = delta(update)
  requireValue(task.taskId === d.taskId && task.runId === d.runId, 'identity_conflict')
  requireValue(task.revision === d.baseRevision, 'revision_conflict')
  requireValue(d.baseHash === undefined || d.baseHash === task.headHash, 'revision_conflict')
  const commandId = d.commandId ?? 'local:' + (task.revision + 1)
  requireValue(!task.events.some((e) => e.commandId === commandId), 'command_conflict')
  const next: Entry = {
    revision: task.revision + 1,
    source: source(producer),
    change: d.change,
    commandId
  }
  checkEntry(task.events, next)
  next.eventId = eventHash(task.headHash!, next)
  task.headHash = next.eventId
  task.events.push(next)
  task.revision = next.revision
  return task
}

// One trusted owner per run. Never expose commit or producer selection to model output.
export function createContextHead(initial: TaskContextV1) {
  let head = parseTask(initial)
  const { events, revision, headHash, ...root } = head
  const initialHash = hash(root)
  const read = () => structuredClone(head)
  return {
    read,
    commit(update: ContextDelta & { commandId: string; baseHash: string }, producer: Provenance) {
      const d = delta(update)
      const actor = source(producer)
      requireValue(d.commandId, 'command_required')
      requireValue(d.baseHash, 'revision_conflict')
      requireValue(d.taskId === head.taskId && d.runId === head.runId, 'identity_conflict')
      const existing = head.events.find((e) => e.commandId === d.commandId)
      if (existing) {
        requireValue(
          existing.revision === d.baseRevision + 1 &&
            d.baseHash ===
              (d.baseRevision === 0 ? initialHash : head.events[d.baseRevision - 1].eventId) &&
            isDeepStrictEqual(existing.change, d.change) &&
            isDeepStrictEqual(existing.source, actor),
          'command_conflict'
        )
        return read()
      }
      // No await between checking the current revision and publishing its successor.
      head = applyDelta(head, d, actor)
      return read()
    }
  }
}

const destination = fields(
  {
    stage: oneOf('plan', 'build', 'review', 'repair'),
    attemptId: text,
    target,
    nextAction: text,
    required: list(artifact)
  },
  { execution }
)
export type HandoffRequest = ReturnType<typeof destination>

export function buildHandoff(input: TaskContextV1, request: HandoffRequest, available: ArtifactRef[]) {
  const { events, ...base } = parseTask(input)
  const to = destination(request)
  const latestProgress = ofKind(events, 'progress').at(-1)
  requireValue(latestProgress?.change.status !== 'completed', 'invalid_transition')
  const attempts = latestBy(ofKind(events, 'attempt'), (e) => e.source.attemptId)
  for (const e of attempts.values()) {
    requireValue(!['unknown', 'reconciling'].includes(e.change.status), 'reconciliation_required')
    if (e.change.status === 'running') requireValue(e.source.attemptId === to.attemptId, 'attempt_busy')
    if (e.source.attemptId === to.attemptId)
      requireValue(
        e.change.status === 'running' &&
          e.source.stage === to.stage &&
          isDeepStrictEqual(e.source.execution, to.execution) &&
          isDeepStrictEqual(e.source.target, to.target),
        'execution_conflict'
      )
  }
  const inventory = list(artifact)(available)
  const ids = new Set(to.required.map((r) => r.id))
  requireValue(
    ids.size === to.required.length && new Set(inventory.map((r) => r.id)).size === inventory.length,
    'duplicate_artifact'
  )
  const plan = ofKind(events, 'plan').at(-1) ?? null
  const approval = ofKind(events, 'approval').at(-1) ?? null
  const contract = approval ? null : ofKind(events, 'contract').at(-1)
  const authorization = approval ?? contract
  const baseline: ArtifactRef[] = []
  if (to.stage !== 'plan') {
    requireValue(
      authorization && authorization.change.planRevision === (plan?.revision ?? null),
      'approval_required'
    )
    if (contract?.change.mode === 'review-only') requireValue(to.stage === 'review', 'approval_required')
    requireValue(
      authorization.change.requiredInputs.every((id) => ids.has(id)),
      'missing_artifact'
    )
    const approved = currentArtifacts(events.slice(0, authorization.revision))
    for (const id of authorization.change.requiredInputs) {
      const ref = approved.get(id)!.change.ref
      baseline.push(ref)
      let previous = ref.sha256
      for (const update of ofKind(events.slice(authorization.revision), 'artifact')) {
        const c = update.change
        if (c.ref.id !== id || c.ref.sha256 === previous) continue
        const writer = attempts.get(update.source.attemptId)
        requireValue(
          c.parentSha256 === previous && to.stage !== 'build' && writer?.change.status === 'succeeded',
          'baseline_conflict'
        )
        previous = c.ref.sha256
      }
    }
  }
  if (to.stage === 'review' || to.stage === 'repair') requireValue(ids.size, 'missing_artifact')
  const current = currentArtifacts(events)
  const artifacts = to.required.map((ref) => {
    const item = current.get(ref.id)
    const accessible = inventory.find((r) => r.id === ref.id)
    requireValue(item && accessible, 'missing_artifact')
    requireValue(
      item.change.ref.sha256 === ref.sha256 && accessible.sha256 === ref.sha256,
      'artifact_conflict'
    )
    return item
  })
  const resolved = new Set(ofKind(events, 'resolve').map((e) => e.change.reviewRevision))
  const currentEvidence = (e: EntryOf<'review' | 'test'>) =>
    e.revision > (authorization?.revision ?? 0) &&
    e.change.refs.every((ref) => to.required.some((r) => r.id === ref.id && r.sha256 === ref.sha256))
  const findings = ofKind(events, 'review')
    .filter((e) => e.change.verdict === 'changes_requested' && !resolved.has(e.revision))
    .map((e) => ({ ...e, status: currentEvidence(e) ? ('open' as const) : ('needs_recheck' as const) }))
  if (to.stage !== 'plan')
    requireValue(
      findings.every((e) => e.change.refs.every((ref) => ids.has(ref.id))),
      'missing_artifact'
    )
  // Resolve reruns before filtering by artifact version, so old failures cannot reappear.
  const latestTests = latestBy(ofKind(events, 'test'), (e) => e.change.checkId)
  const tests = [...latestTests.values()].filter(currentEvidence)
  if (to.stage === 'repair')
    requireValue(
      findings.some((f) => f.status === 'open') || tests.some((e) => e.change.outcome === 'failed'),
      'missing_feedback'
    )
  return {
    ...base,
    to,
    plan,
    approval,
    baseline,
    ...(contract ? { contract } : {}),
    artifacts,
    progress: latestProgress ?? null,
    tests,
    findings: to.stage === 'plan' ? [] : findings,
    decisions: ofKind(events, 'decision'),
    work: [...latestBy(ofKind(events, 'work'), (e) => e.change.id).values()]
  }
}
export type HandoffV1 = ReturnType<typeof buildHandoff>

// Use the trusted request and current inventory, not the destination supplied by the packet.
export function verifyHandoff(
  value: unknown,
  input: TaskContextV1,
  request: HandoffRequest,
  available: ArtifactRef[]
): HandoffV1 {
  const expected = buildHandoff(input, request, available)
  requireValue(isDeepStrictEqual(value, expected), 'handoff_mismatch')
  return expected
}
