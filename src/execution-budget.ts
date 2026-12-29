import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Run, Stage, Target } from './core.ts'
import { amountUnits, amountString, modelKey, type Catalog } from './model-catalog.ts'
import { planModels, type Allocation } from './model-planner.ts'
import { usageReport } from './model-usage.ts'

type Rows = Allocation['choices']
export type Replan = {
  id: string
  stage: Stage
  reason: string
  previous: Rows
  proposal: Allocation
  spent: string
  expires: number
  status: 'pending' | 'approved' | 'rejected' | 'invalidated'
}
export type Dispatch = { target: Target; forecast: Rows[number] }
export type ConfirmReplan = (request: Replan) => Promise<boolean>

// Only an adapter that knows no inference request was sent may report this.
export class BeforeInferenceError extends Error {}

function knownSpend(run: Run, currency: string) {
  const totals = usageReport(run).totals
  if (totals.unpriced || Object.keys(totals.estimatedByCurrency).some((c) => c !== currency))
    throw Error('unknown_usage')
  return amountUnits(totals.estimatedByCurrency[currency] ?? '0')
}

// The original allocation is immutable. A replacement covers only the remaining suffix.
export function executionBudget(
  allocation: Allocation,
  catalog: Catalog,
  live: () => Target[],
  clock: () => number
) {
  const { policy } = allocation
  const limit = amountUnits(policy.budget)
  let rows = allocation.choices
  const failed = new Set<string>()
  const attempted = new Set<Stage>()
  return async function dispatch(
    run: Run,
    stage: Stage,
    verify: (remaining: Rows) => void,
    confirm: ConfirmReplan,
    retry?: string
  ): Promise<Dispatch> {
    const index = rows.findIndex((r) => r.stage === stage)
    if (index < 0) throw Error('stale_plan')
    const previous = rows.slice(index)
    const next = previous[0]
    if (retry) failed.add(modelKey(next.target))
    function evaluate(rechecking = false) {
      verify(previous)
      const now = clock()
      const current = live()
      const spent = knownSpend(run, policy.currency)
      if (spent > limit) throw Error('budget')
      const remaining = limit - spent
      const unavailable = previous.some((r) => {
        const matches = current.filter(
          (t) => t.platform === r.target.platform && t.binding === r.target.binding
        )
        return (
          matches.length !== 1 || modelKey(matches[0]) !== modelKey(r.target) || r.validUntilMs <= now
        )
      })
      const reserve = previous.reduce((sum, r) => sum + amountUnits(r.amount), 0n)
      const reason = retry ?? (unavailable ? 'stale_plan' : reserve > remaining ? 'budget' : null)
      if (!reason) return
      const stop =
        reason === 'budget' ? 'budget' : reason === 'stale_plan' ? 'stale_plan' : 'no_alternative'
      if (
        (!rechecking && (attempted.has(stage) || attempted.size >= 2)) ||
        (policy.mode === 'single' && (index > 0 || run.events.some((e) => e.target && !e.notDispatched)))
      )
        throw Error(stop)
      // Preserve the original call ceiling and leave space for every mandatory stage.
      const used = run.events.filter((e) => e.target && !e.notDispatched).length
      if (
        used + previous.filter((row) => row.stage !== 'repair' || stage === 'repair').length >
        (run.spec?.maxCalls ?? 4)
      )
        throw Error('budget')
      const demands = previous.map(({ stage, input, output, required, preferred, tools }) => ({
        stage,
        input,
        output,
        required,
        preferred,
        tools
      }))
      const excludedBindings = new Set(
        current
          .filter((t) => failed.has(modelKey(t)))
          .map((t) => JSON.stringify([t.platform, t.binding]))
      )
      const candidates = current.filter(
        (t) => !excludedBindings.has(JSON.stringify([t.platform, t.binding]))
      )
      const proposal = planModels(
        { ...policy, budget: amountString(remaining) },
        demands,
        candidates,
        catalog,
        now
      )
      if (!proposal.ok) throw Error(proposal.reason === 'over_budget' ? 'budget' : stop)
      verify(proposal.choices)
      return { proposal, spent: amountString(spent), reason }
    }
    const result = evaluate()
    if (result) {
      attempted.add(stage)
      const expires = Math.min(clock() + 300000, ...result.proposal.choices.map((c) => c.validUntilMs))
      const request: Replan = structuredClone({
        id: randomUUID(),
        stage,
        previous,
        ...result,
        expires,
        status: 'pending'
      })
      ;(run.replans ??= []).push(request)
      try {
        if ((await confirm(request)) !== true) {
          request.status = 'rejected'
          throw Error('replan_rejected')
        }
        if (clock() >= expires || !isDeepStrictEqual(result, evaluate(true))) throw Error('stale_plan')
        rows = [...rows.slice(0, index), ...result.proposal.choices]
        request.status = 'approved'
      } finally {
        if (request.status === 'pending') request.status = 'invalidated'
      }
    }
    const forecast = rows[index]
    return structuredClone({ target: forecast.target, forecast })
  }
}
