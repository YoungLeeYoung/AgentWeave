import { randomUUID } from 'node:crypto'
import type { Run, Stage, Target, Report, TaskDefinition } from './core.ts'
import {
  createTask,
  createContextHead,
  type ExecutionRef,
  buildHandoff,
  verifyHandoff,
  type ContextDelta,
  type Provenance,
  type HandoffRequest
} from './task-context.ts'

const nextAction = {
  plan: 'Propose implementation steps and acceptance checks within the allowed scope.',
  build: 'Implement the plan and satisfy the effective checks.',
  repair: 'Fix the reported defects in the current candidate. Preserve unrelated behavior.',
  review: 'Check the candidate against the original request, effective checks and open findings.'
}

// The runtime supplies a durable head. Isolated callers retain the in-memory default.
export function createFlowContext(
  run: Run,
  definition: TaskDefinition,
  initialVersion: string,
  reviewOnly: boolean,
  createHead: typeof createContextHead = createContextHead
) {
  const identity = {
    schemaVersion: 1 as const,
    taskId: definition.taskId ?? 'task:' + run.id,
    runId: run.id
  }
  const head = createHead(
    createTask({
      ...identity,
      originalRequest: run.spec.task,
      acceptance: definition.criteria,
      constraints: definition.constraints ?? {
        budget: null,
        deadlineMs: null,
        preference: null,
        requirements: []
      },
      origin: { userId: 'unspecified', atMs: run.started }
    })
  )
  let state = head.read()
  let execution: ExecutionRef | undefined
  let active = false
  let checksDigest: string | undefined
  function contract() {
    checksDigest = definition.checksDigest?.()
    return checksDigest === undefined ? {} : { checksDigest }
  }
  let ref = { id: 'workspace', sha256: initialVersion }
  definition.verifyArtifact?.(ref)
  let attemptId = run.id + '/input'
  let stage: Provenance['stage'] = reviewOnly ? 'review' : 'plan'
  let target: Target | null = null
  function append(change: ContextDelta['change'], kind: Provenance['kind'] = 'host') {
    state = head.commit(
      {
        ...identity,
        commandId: randomUUID(),
        baseRevision: state.revision,
        baseHash: state.headHash!,
        change
      },
      {
        kind,
        actorId: kind === 'model' ? JSON.stringify([target!.provider, target!.model]) : kind,
        stage,
        attemptId,
        atMs: Date.now(),
        target: execution ? target : null,
        ...(execution ? { execution } : {})
      }
    )
  }
  append({ kind: 'artifact', ref, summary: reviewOnly ? 'Restored candidate' : 'Scoped input snapshot' })
  for (const { decision, rationale } of definition.decisions ?? [])
    append({ kind: 'decision', decision, rationale })
  if (reviewOnly)
    append({
      kind: 'contract',
      ...contract(),
      mode: 'review-only',
      checks: definition.criteria,
      requiredInputs: [ref.id],
      planRevision: null
    })
  let planRevision = 0
  return {
    plan(steps: string[]) {
      append(
        { kind: 'plan', steps, checks: definition.criteria },
        definition.restoredSteps ? 'host' : 'model'
      )
      planRevision = state.revision
    },
    authorize() {
      const common = {
        checks: definition.criteria,
        requiredInputs: [ref.id],
        planRevision,
        ...contract()
      }
      if (run.spec.requireApproval)
        append({ kind: 'approval', ...common, instructions: state.originalRequest }, 'user')
      else append({ kind: 'contract', ...common, mode: 'fixed' })
    },
    beforeWrite() {
      definition.verifyArtifact?.(ref, state)
      if (checksDigest !== undefined && definition.checksDigest?.() !== checksDigest)
        throw Error('checks_conflict')
      append({ kind: 'writeIntent', base: ref })
    },
    written(version: string, files: string[]) {
      const parentSha256 = ref.sha256
      ref = { id: ref.id, sha256: version }
      definition.verifyArtifact?.(ref)
      append({ kind: 'artifact', ref, parentSha256, summary: 'Changed files: ' + JSON.stringify(files) })
    },
    checked(report: Report) {
      definition.verifyArtifact?.(ref, state)
      stage = 'check'
      attemptId = run.id + '/check/' + run.events.length
      append(
        {
          kind: 'test',
          checkId: 'acceptance',
          refs: [ref],
          command: null,
          outcome: report.passed ? 'passed' : 'failed',
          details: JSON.stringify({
            count: report.count,
            failures: report.failures,
            reasons: report.reasons,
            diagnostics: report.diagnostics
          })
        },
        'verifier'
      )
    },
    reviewed(accepted: boolean, reason: string) {
      append(
        {
          kind: 'review',
          verdict: accepted ? 'accepted' : 'changes_requested',
          refs: [ref],
          feedback: reason.trim()
        },
        'model'
      )
    },
    settle(result: string) {
      if (!active) return
      append({
        kind: 'attempt',
        status: ['completed', 'changes_requested'].includes(result)
          ? 'succeeded'
          : result === 'reconcile' || result === 'cancelled'
            ? 'unknown'
            : 'failed'
      })
      execution = undefined
      active = false
    },
    finish(result: string) {
      append({ kind: 'progress', status: result === 'passed' ? 'completed' : 'blocked', detail: result })
    },
    prepare(next: Stage, route: Target, version: string) {
      if (checksDigest !== undefined && definition.checksDigest?.() !== checksDigest)
        throw Error('checks_conflict')
      stage = next
      attemptId = run.id + '/' + next + '/' + (run.events.length + 1)
      target = route
      execution = {
        executionId: randomUUID(),
        agent: structuredClone(definition.agentFor?.(stage, { ...route }) ?? null)
      }
      append({ kind: 'attempt', status: 'running' })
      active = true
      append({ kind: 'progress', status: 'active', detail: nextAction[next] })
      const request: HandoffRequest = {
        stage: next,
        attemptId,
        execution,
        target: route,
        nextAction: nextAction[next],
        required: [ref]
      }
      const inventory = [{ id: ref.id, sha256: version }]
      try {
        definition.verifyArtifact?.(ref, state)
        return {
          packet: buildHandoff(state, request, inventory),
          verify: (received: unknown) => verifyHandoff(received, state, request, inventory)
        }
      } catch (error) {
        this.settle('failed')
        throw error
      }
    }
  }
}
