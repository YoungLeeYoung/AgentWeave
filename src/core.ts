import { routeEvidence } from './route-evidence.ts'
import { createFlowContext } from './flow-context.ts'
import { BeforeInferenceError, type Dispatch, type Replan } from './execution-budget.ts'
import { modelKey, type Catalog } from './model-catalog.ts'
import {
  ContextBudgetError,
  validateContextBudget,
  type ContextBudget,
  type ContextUsage
} from './context-window.ts'
import type { ContextHead } from './context-store.ts'
import type { TaskContextV1, HandoffV1, AgentRef } from './task-context.ts'

export type Stage = 'plan' | 'build' | 'repair' | 'review'
export type Route = { platform: string; binding: string }
export type Target = Route & { provider: string; model: string }
export type Spec = {
  task: string
  routes: Partial<Record<Stage, Route>>
  maxRepairs: number
  quick?: boolean
  review?: boolean
  maxCalls?: number
  lab?: boolean
  rule?: string
  requireApproval?: boolean
  outputLimits?: Partial<Record<Stage, number | 'auto'>>
  editMode?: 'edits' | 'full'
  contextBudget?: ContextBudget
}
export type Report = {
  passed: boolean
  failures: string[]
  count: number
  version: string
  diagnostics?: string[]
  reasons?: string[]
}
export type ResponseReceipt = {
  contextUsage?: ContextUsage
  confirmed: string
  observed?: string
  session: string
  estimate?: number
  requests?: number
  evidence?: string
  agentRequests?: number
  selection?: string
  usage?: { input?: number; output?: number }
}
export interface Adapter {
  supportsContextBudget?: boolean
  handoffVersion?: 1
  catalog(): Target[]
  execute(
    stage: Stage,
    target: Target,
    input: unknown,
    signal: AbortSignal,
    receive?: (receipt: ResponseReceipt) => void,
    verify?: (received: unknown) => HandoffV1,
    contextBudget?: ContextBudget
  ): Promise<ResponseReceipt & { output: any }>
}
export interface Workspace {
  write(stage: Stage, change: any, token: string): string
  snapshot(): { version: string; code: string }
  changedFiles?(): string[]
}
export interface TaskDefinition {
  taskId?: string
  agentFor?: (stage: Stage, target: Target) => AgentRef | null
  checksDigest?: () => string
  verifyArtifact?: (ref: import('./task-context.ts').ArtifactRef, current?: TaskContextV1) => void
  constraints?: TaskContextV1['constraints']
  decisions?: { decision: string; rationale: string }[]
  repairAfterReview?: boolean
  initialReview?: string
  proposalOnly?: boolean
  proposeChecks?: boolean
  criteria: string[]
  files: string[]
  context?: unknown
  validatePlan?(output: unknown): void
  syncApproval?(): void
  restoredSteps?: string[]
}
export interface Verifier {
  check(version: string, signal: AbortSignal): Promise<Report>
}
export interface Store {
  beforeDispatch?: (stage: Stage, target: Target, run: Run) => void
  authorizeDispatch?: (stage: Stage, target: Target, run: Run, retry?: string) => Promise<Dispatch>
  approveReplan?: (request: Replan, signal: AbortSignal) => Promise<boolean>
  catalog?: Catalog
  createContext?(initial: TaskContextV1): ContextHead
  save(run: Run): void
  approve?(run: Run, signal: AbortSignal): Promise<boolean>
}
export type Run = {
  allocation?: import('./model-planner.ts').Allocation
  allocationError?: string
  replans?: Replan[]
  id: string
  spec: Spec
  status: string
  events: any[]
  started: number
  ended?: number
  owner?: number
  project?: string
  patchSha256?: string
  feedbackSha256?: string
  deliveryError?: string
  recoveredAt?: number
  parent?: string
  contractSha256?: string
  inputVersion?: string
  base?: string
  receipts?: { stage: string; model: string; provider: string; at: number }[]
}

export function resolve(spec: Spec, adapter: Pick<Adapter, 'catalog'>, repairAfterReview = false) {
  validateContextBudget(spec?.contextBudget)
  if (
    typeof spec?.task !== 'string' ||
    !spec.task.trim() ||
    spec.task.length > 4000 ||
    !(repairAfterReview ? [0, 1, 2, 3] : [0, 1]).includes(spec.maxRepairs) ||
    (spec.maxCalls !== undefined &&
      (!Number.isInteger(spec.maxCalls) ||
        spec.maxCalls < 1 ||
        spec.maxCalls > (repairAfterReview ? 9 : 4))) ||
    (spec.quick && spec.requireApproval) ||
    [spec.quick, spec.review, spec.requireApproval].some(
      (x) => x !== undefined && typeof x !== 'boolean'
    )
  )
    throw Error('invalid_spec')
  const stages: Stage[] = ['build']
  if (!spec.quick) stages.unshift('plan')
  if (spec.maxRepairs) stages.push('repair')
  if (spec.review !== false) stages.push('review')
  const targets = new Map<Stage, Target>()
  for (const stage of stages) {
    const route = spec.routes?.[stage] ?? (stage === 'repair' ? spec.routes?.build : null)
    const matches = adapter
      .catalog()
      .filter((t) => t.platform === route?.platform && t.binding === route?.binding)
    if (matches.length !== 1) throw Error('missing_' + stage)
    targets.set(stage, { ...matches[0] })
  }
  return targets
}
export const criteria = ['正常加分', '暂停不加分', '重开清零']
export async function runFlow(
  run: Run,
  agent: Adapter,
  workspace: Workspace,
  verifier: Verifier,
  store: Store,
  signal: AbortSignal,
  checkpoint?: { version: string; repairs: number },
  definition: TaskDefinition = { criteria, files: ['score.mjs'] }
) {
  const { spec } = run
  const targets = resolve(spec, agent, definition.repairAfterReview)
  if (spec.contextBudget && !agent.supportsContextBudget) throw Error('unsupported_context_budget')
  const token = run.id
  let contextFlow: ReturnType<typeof createFlowContext> | undefined
  let event: any
  function start(stage: string, target?: Target, forecast?: Dispatch['forecast']) {
    signal.throwIfAborted()
    event = { stage, target, at: Date.now(), state: 'running' }
    if (forecast) event.forecast = forecast
    const price = target && store.catalog?.lookup(target)?.price
    if (price) event.price = price
    run.events.push(event)
    store.save(run)
  }
  function end(state: string) {
    if (event.target) contextFlow?.settle(state)
    Object.assign(event, { state, ms: Date.now() - event.at })
    store.save(run)
  }
  async function ask(stage: Stage, input: object, retry?: string): Promise<any> {
    signal.throwIfAborted()
    if (run.events.filter((e) => e.target && !e.notDispatched).length >= (spec.maxCalls ?? 4))
      throw Error('budget')
    let target = targets.get(stage)!
    let dispatch: Dispatch | undefined
    if (store.beforeDispatch || store.authorizeDispatch) {
      try {
        dispatch = await store.authorizeDispatch?.(stage, target, run, retry)
        signal.throwIfAborted()
        if (dispatch) {
          target = dispatch.target
          const matches = agent
            .catalog()
            .filter((t) => t.platform === target.platform && t.binding === target.binding)
          if (matches.length !== 1 || modelKey(matches[0]) !== modelKey(target))
            throw Error('stale_plan')
        }
        store.beforeDispatch?.(stage, target, run)
      } catch (error) {
        run.allocationError =
          error instanceof Error &&
          ['budget', 'stale_plan', 'unknown_usage', 'no_alternative', 'replan_rejected'].includes(
            error.message
          )
            ? error.message
            : 'allocation_blocked'
        throw error
      }
    }
    const delivery = contextFlow?.prepare(stage, target, workspace.snapshot().version)
    if (delivery) input = { ...input, handoff: delivery.packet }
    start(stage, target, dispatch?.forecast)
    const record = (receipt: ResponseReceipt) => {
      if (receipt.contextUsage) event.contextUsage = receipt.contextUsage
      const {
        confirmed,
        observed,
        session,
        estimate,
        requests,
        usage,
        evidence,
        agentRequests,
        selection
      } = receipt
      Object.assign(event, {
        confirmed,
        observed,
        session,
        estimate,
        requests,
        usage,
        evidence,
        agentRequests,
        selection
      })
    }
    try {
      const result = await agent.execute(
        stage,
        { ...target },
        structuredClone(input),
        signal,
        (receipt) => {
          record(receipt)
          if (dispatch) store.save(run)
        },
        delivery?.verify,
        spec.contextBudget
      )
      signal.throwIfAborted()
      record(result)
      if (routeEvidence(target, result) === 'unverified') throw Error('route')
      if (dispatch && stage === 'plan') definition.validatePlan?.(result.output)
      return result.output
    } catch (error) {
      if (!dispatch || signal.aborted || !(error instanceof Error)) throw error
      const unavailable = error instanceof BeforeInferenceError && !event.requests
      const invalid =
        event.requests === 1 &&
        ['malformed_output', 'invalid_plan', 'invalid_review', 'invalid_edit'].includes(error.message)
      if (!unavailable && !invalid) throw error
      if (unavailable) event.notDispatched = true
      const reason = unavailable ? 'model_unavailable' : error.message
      event.errorCode = reason
      end('failed')
      return ask(stage, input, reason)
    }
  }
  async function work() {
    const { criteria, files, context } = definition
    if (
      (!criteria.length && !(definition.proposeChecks && spec.requireApproval && targets.has('plan'))) ||
      !files.length
    )
      throw Error('empty contract')
    if (agent.handoffVersion === 1)
      contextFlow = createFlowContext(
        run,
        definition,
        workspace.snapshot().version,
        !!checkpoint,
        store.createContext
      )
    let plan = { goal: spec.task, files, criteria, questions: [], token, context }
    if (!checkpoint && targets.has('plan')) {
      if (definition.restoredSteps) start('restore')
      const p = definition.restoredSteps
        ? { ...plan, steps: definition.restoredSteps }
        : await ask('plan', { task: spec.task, criteria, token, files, context })
      if (
        p?.token !== token ||
        p.goal !== spec.task ||
        JSON.stringify(p.files) !== JSON.stringify(files) ||
        JSON.stringify(p.criteria) !== JSON.stringify(criteria) ||
        JSON.stringify(p.questions) !== '[]'
      )
        throw Error('plan')
      if (!store.authorizeDispatch || definition.restoredSteps) definition.validatePlan?.(p)
      if (!criteria.length) throw Error('empty contract')
      contextFlow?.plan(p.steps)
      if (definition.validatePlan) plan = { ...plan, ...{ steps: p.steps } }
      event.plan = {
        files: plan.files,
        criteria: plan.criteria,
        steps: definition.validatePlan ? p.steps : undefined
      }
      end('completed')
      if (spec.requireApproval) {
        if (!store.approve) throw Error('approval unavailable')
        run.status = 'awaiting_approval'
        start('approval')
        const approved = await store.approve(run, signal)
        signal.throwIfAborted()
        if (approved) definition.syncApproval?.()
        run.status = 'running'
        end(approved ? 'completed' : 'rejected')
        if (!approved) return 'rejected'
      }
      contextFlow?.authorize()
    }
    const resumeReview = definition.initialReview !== undefined
    if (
      resumeReview &&
      (!definition.repairAfterReview ||
        !definition.restoredSteps ||
        !spec.requireApproval ||
        !spec.maxRepairs ||
        checkpoint)
    )
      throw Error('policy')
    let change = checkpoint
      ? null
      : resumeReview
        ? await ask('repair', {
            criteria,
            failures: [],
            reviewFeedback: definition.initialReview,
            code: workspace.snapshot().code
          })
        : await ask('build', { plan })
    let version = checkpoint?.version
    for (let i = checkpoint?.repairs ?? (resumeReview ? 1 : 0); ; i++) {
      if (!version) {
        contextFlow?.beforeWrite()
        version = workspace.write(i ? 'repair' : 'build', change, token)
        const previous = run.events.findLast((e) => e.version)?.version
        Object.assign(event, {
          version,
          file: files[0],
          files: workspace.changedFiles?.() ?? files,
          diff: previous === version ? 'unchanged' : i ? 'modified' : 'added'
        })
        contextFlow?.written(version, event.files)
        end('completed')
      }
      start('check')
      const report = await verifier.check(version, signal)
      signal.throwIfAborted()
      const snapshot = workspace.snapshot()
      if (
        snapshot.version !== version ||
        report.version !== version ||
        report.count !== criteria.length ||
        !Array.isArray(report.failures) ||
        report.failures.some((f) => !criteria.includes(f)) ||
        report.passed !== (report.failures.length === 0)
      )
        throw Error('report')
      event.report = report
      contextFlow?.checked(report)
      end(report.passed ? 'passed' : 'failed')
      let feedback: string | undefined
      if (report.passed) {
        if (!targets.has('review')) return 'passed'
        const v = await ask('review', { plan, snapshot, report })
        if (typeof v?.accepted !== 'boolean') throw Error('verdict')
        contextFlow?.reviewed(v.accepted, v.reason)
        if (definition.validatePlan && typeof v.reason === 'string')
          event.reason = v.reason.slice(0, 300)
        const retry = !v.accepted && definition.repairAfterReview && i < spec.maxRepairs
        end(v.accepted ? 'completed' : retry ? 'changes_requested' : 'blocked')
        if (v.accepted) return 'passed'
        if (!retry) return 'needs_review'
        feedback = typeof v.reason === 'string' ? v.reason.trim().slice(0, 2000) : ''
      }
      if (i >= spec.maxRepairs) return 'needs_review'
      change = await ask('repair', {
        criteria,
        failures: report.failures,
        ...(feedback !== undefined ? { reviewFeedback: feedback } : {}),
        ...(report.reasons ? { reasons: report.reasons } : {}),
        code: snapshot.code,
        ...(report.diagnostics ? { diagnostics: report.diagnostics } : {})
      })
      version = undefined
    }
  }
  run.status = 'running'
  try {
    run.status = await work()
  } catch (error) {
    const rejected =
      (definition.proposeChecks || definition.proposalOnly) &&
      event?.requests === 1 &&
      error instanceof Error &&
      ['invalid_edit', 'ambiguous_edit', 'overlapping_edit', 'malformed_output', 'no_change'].includes(
        error.message
      )
    if (error instanceof ContextBudgetError && event && error.usage) event.contextUsage = error.usage
    const uncertain =
      !(error instanceof ContextBudgetError) &&
      event?.state === 'running' &&
      ['build', 'repair'].includes(event.stage) &&
      !signal.aborted &&
      !rejected
    run.status = uncertain
      ? 'reconcile'
      : signal.aborted
        ? 'cancelled'
        : error instanceof Error && error.message === 'budget'
          ? 'budget_reached'
          : run.allocationError === 'replan_rejected'
            ? 'rejected'
            : !run.allocationError && event?.stage === 'check'
              ? 'verification_error'
              : 'blocked'
    if (event?.state === 'running') {
      const known = [
        'context_budget_exceeded',
        'invalid_context_budget',
        'invalid_token_estimate',
        'plan',
        'report',
        'verdict',
        'route',
        'transport',
        'output_limit',
        'incomplete',
        'stream',
        'output',
        'token_limit',
        'selection',
        'catalog',
        'stop',
        'invalid_edit',
        'ambiguous_edit',
        'overlapping_edit',
        'no_change',
        'invalid_plan',
        'invalid_checks',
        'duplicate_case',
        'invalid_check',
        'invalid_review',
        'timeout',
        'malformed_output',
        'model_unavailable',
        'policy',
        'conflict',
        'missing_artifact',
        'artifact_conflict',
        'approval_required',
        'invalid_context',
        'handoff_mismatch',
        'checks_conflict',
        'baseline_conflict',
        'execution_conflict',
        'missing_feedback'
      ]
      event.errorCode =
        error instanceof Error && known.includes(error.message) ? error.message : run.status
      end(run.status)
    }
  }
  run.ended = Date.now()
  contextFlow?.finish(run.status)
  store.save(run)
  return run
}
