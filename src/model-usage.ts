import { routeEvidence } from './route-evidence.ts'
import type { Run, Target } from './core.ts'
import {
  modelKey,
  validTarget,
  tokenCount,
  priceUsage,
  amountString,
  amountUnits
} from './model-catalog.ts'

type Totals = {
  attempts: number
  observedRequests: number
  preparedRequests: number
  gatewayRequests: number
  knownInput: number | null
  knownOutput: number | null
  missingInput: number
  missingOutput: number
  unpriced: number
  estimatedByCurrency: Record<string, string>
}
function empty(): Totals {
  return {
    attempts: 0,
    observedRequests: 0,
    preparedRequests: 0,
    gatewayRequests: 0,
    knownInput: null,
    knownOutput: null,
    missingInput: 0,
    missingOutput: 0,
    unpriced: 0,
    estimatedByCurrency: {}
  }
}
function add(a: number, b: number) {
  if (!Number.isSafeInteger(a + b)) throw Error('usage_overflow')
  return a + b
}
function signed(n: bigint) {
  return n < 0n ? '-' + amountString(-n) : amountString(n)
}
function budgetProgress(run: Run, totals: Totals) {
  if (!run.allocation) return
  const { currency, budget } = run.allocation.policy
  const limit = amountUnits(budget)
  const known = amountUnits(totals.estimatedByCurrency[currency] ?? '0')
  const complete =
    totals.unpriced === 0 && Object.keys(totals.estimatedByCurrency).every((k) => k === currency)
  const pending = run.events.some((e) => e.target && e.state === 'running' && !e.requests)
  const status =
    known > limit
      ? 'over'
      : !complete
        ? pending
          ? 'pending'
          : 'unknown'
        : known === limit && limit > 0n
          ? 'exhausted'
          : limit > 0n && known * 5n >= limit * 4n
            ? 'near'
            : 'within'
  return {
    currency,
    budget,
    status,
    complete,
    known: amountString(known),
    remaining: complete ? signed(limit - known) : null,
    original: run.allocation.amount,
    finalDifference: complete && run.ended ? signed(known - amountUnits(run.allocation.amount)) : null
  }
}

// Derive one row per attempt, not per callback, database save or ACP gateway request.
export function usageReport(run: Run) {
  const totals = empty()
  const models = new Map<string, { target: Target; totals: Totals }>()
  const stages = run.events.flatMap((e, index) => {
    if (
      !e.target ||
      e.notDispatched === true ||
      (['context_budget_exceeded', 'invalid_token_estimate', 'invalid_context_budget'].includes(
        e.errorCode
      ) &&
        !e.requests)
    )
      return []
    // Older records may lack a provider or binding. Do not attribute them to a modern profile.
    const { platform, provider, model, binding } = e.target
    const target = { platform, provider, model, binding }
    const complete = validTarget(target)
    const key = complete ? modelKey(target) : 'legacy:' + index
    if (!models.has(key)) models.set(key, { target, totals: empty() })
    const route = routeEvidence(target, e)
    const prepared = route === 'prepared'
    const requests = tokenCount(e.requests)
    const verified =
      complete && requests !== undefined && requests > 0 && (prepared || route === 'observed')
    const input = verified ? tokenCount(e.usage?.input) : undefined
    const output = verified ? tokenCount(e.usage?.output) : undefined
    const evidence = verified ? (prepared ? 'prepared' : 'observed') : 'unverified'
    const estimate = verified
      ? priceUsage(e.price, { input, output }, e.at)
      : { status: 'unverified' as const }
    for (const group of [totals, models.get(key)!.totals]) {
      group.attempts++
      if (verified) {
        if (prepared) group.preparedRequests = add(group.preparedRequests, requests)
        else group.observedRequests = add(group.observedRequests, requests)
        group.gatewayRequests = add(group.gatewayRequests, tokenCount(e.agentRequests) ?? 0)
      }
      if (input === undefined) group.missingInput++
      else group.knownInput = add(group.knownInput ?? 0, input)
      if (output === undefined) group.missingOutput++
      else group.knownOutput = add(group.knownOutput ?? 0, output)
      if (estimate.status !== 'estimated') group.unpriced++
      else {
        const sums = group.estimatedByCurrency
        sums[estimate.currency] = amountString(
          amountUnits(sums[estimate.currency] ?? '0') + amountUnits(estimate.amount)
        )
      }
    }
    const forecast = e.forecast as NonNullable<Run['allocation']>['choices'][number] | undefined
    const difference =
      forecast &&
      estimate.status === 'estimated' &&
      estimate.currency === run.allocation?.policy.currency
        ? signed(amountUnits(estimate.amount) - amountUnits(forecast.amount))
        : null
    return [
      {
        index,
        stage: e.stage,
        target,
        state: e.state,
        evidence,
        input: input ?? null,
        output: output ?? null,
        estimate,
        ...(forecast
          ? {
              forecast: { input: forecast.input, output: forecast.output, amount: forecast.amount },
              difference
            }
          : {}),
        billed: null
      }
    ]
  })
  return {
    runId: run.id,
    totals,
    models: [...models.values()],
    stages,
    ...(run.allocation ? { budget: budgetProgress(run, totals) } : {})
  }
}
