import { routeEvidence } from './route-evidence.ts'
import type { Run, Target } from './core.ts'
import { modelKey, validTarget, tokenCount, priceUsage, amountString } from './model-catalog.ts'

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
function decimal(s: string) {
  const [whole, part = ''] = s.split('.')
  return BigInt(whole + part.padEnd(12, '0'))
}

// Derive one row per attempt, not per callback, database save or ACP gateway request.
export function usageReport(run: Run) {
  const totals = empty()
  const models = new Map<string, { target: Target; totals: Totals }>()
  const stages = run.events.flatMap((e, index) => {
    if (
      !e.target ||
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
          decimal(sums[estimate.currency] ?? '0') + decimal(estimate.amount)
        )
      }
    }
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
        billed: null
      }
    ]
  })
  return { runId: run.id, totals, models: [...models.values()], stages }
}
