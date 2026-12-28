import type { Stage, Target } from './core.ts'
import { amountString, amountUnits, modelKey, priceUsage, type Catalog } from './model-catalog.ts'

export type Policy = {
  currency: string
  budget: string
  mode: 'auto' | 'single'
  preference: 'cost' | 'coverage'
  allowProviders?: string[]
  denyProviders?: string[]
  allowModels?: string[]
  denyModels?: string[]
}
export type Demand = {
  stage: Stage
  required: string[]
  preferred: string[]
  tools?: boolean
  input: number
  output: number
}
type Choice = Demand & {
  target: Target
  matched: string[]
  amount: string
  validUntilMs: number
  source: string
  inputPerMillion: string
  outputPerMillion: string
}
type Path = { choices: Choice[]; cost: bigint; hits: number }
function tags(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= 256 &&
    v.every((s) => typeof s === 'string' && s.trim()) &&
    new Set(v).size === v.length
  )
}
function validate(policy: Policy, demands: Demand[]) {
  if (
    !policy ||
    typeof policy !== 'object' ||
    Object.keys(policy).some(
      (k) =>
        ![
          'currency',
          'budget',
          'mode',
          'preference',
          'allowProviders',
          'denyProviders',
          'allowModels',
          'denyModels'
        ].includes(k)
    ) ||
    !['auto', 'single'].includes(policy.mode) ||
    !['cost', 'coverage'].includes(policy.preference) ||
    typeof policy.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(policy.currency) ||
    typeof policy.budget !== 'string' ||
    policy.budget.length > 32 ||
    [policy.allowProviders, policy.denyProviders, policy.allowModels, policy.denyModels].some(
      (v) => v !== undefined && !tags(v)
    )
  )
    throw Error('invalid_policy')
  if (
    !demands.length ||
    new Set(demands.map((d) => d.stage)).size !== demands.length ||
    demands.some(
      (d) =>
        !['plan', 'build', 'repair', 'review'].includes(d.stage) ||
        !tags(d.required) ||
        !d.required.length ||
        !tags(d.preferred) ||
        d.preferred.some((t) => d.required.includes(t)) ||
        d.preferred.length > 16 ||
        (d.tools !== undefined && typeof d.tools !== 'boolean') ||
        ![d.input, d.output, d.input + d.output].every((n) => Number.isSafeInteger(n) && n > 0)
    )
  )
    throw Error('invalid_demand')
  return amountUnits(policy.budget)
}
export function planModels(
  policy: Policy,
  demands: Demand[],
  targets: readonly Target[],
  catalog: Catalog,
  atMs = Date.now()
) {
  const limit = validate(policy, demands)
  const excluded: Partial<Record<Stage, Record<string, number>>> = {}
  const routes = new Map<string, number>()
  const routeKey = (t: Target) => JSON.stringify([t.platform, t.binding])
  for (const t of targets) routes.set(routeKey(t), (routes.get(routeKey(t)) ?? 0) + 1)
  const models = catalog
    .describe(targets)
    .sort((a, b) =>
      modelKey(a.target) < modelKey(b.target) ? -1 : modelKey(a.target) > modelKey(b.target) ? 1 : 0
    )
  const options = demands.map((d) => {
    const counts: Record<string, number> = {}
    excluded[d.stage] = counts
    function reject(reason: string): Choice[] {
      counts[reason] = (counts[reason] ?? 0) + 1
      return []
    }
    return models.flatMap(({ target, profile: p }): Choice[] => {
      if (routes.get(routeKey(target)) !== 1) return reject('ambiguous_binding')
      if (
        (policy.allowProviders && !policy.allowProviders.includes(target.provider)) ||
        policy.denyProviders?.includes(target.provider) ||
        (policy.allowModels && !policy.allowModels.includes(target.model)) ||
        policy.denyModels?.includes(target.model)
      )
        return reject('policy')
      if (!p || p.source.updatedAtMs > atMs) return reject('metadata')
      if (p.configured !== true || p.available !== true) return reject('unavailable')
      if (d.tools && p.toolCalling !== true) return reject('tools')
      if (!d.required.every((tag) => p.capabilities?.includes(tag))) return reject('capability')
      if (
        !p.contextWindow ||
        !p.maxOutputTokens ||
        p.contextWindow < d.input + d.output ||
        p.maxOutputTokens < d.output
      )
        return reject('window')
      if (!p.price) return reject('unknown_price')
      if (p.price.currency !== policy.currency) return reject('currency')
      const quote = priceUsage(p.price, d, atMs)
      if (quote.status !== 'estimated') return reject(quote.status)
      return [
        {
          ...d,
          target,
          matched: d.preferred.filter((t) => p.capabilities?.includes(t)),
          amount: quote.amount,
          validUntilMs: p.price.validUntilMs,
          source: p.source.kind,
          inputPerMillion: p.price.inputPerMillion,
          outputPerMillion: p.price.outputPerMillion
        }
      ]
    })
  })
  const unavailable = demands.filter((_, i) => !options[i].length).map((d) => d.stage)
  if (unavailable.length) return { ok: false as const, reason: 'no_candidate', unavailable, excluded }
  // For each coverage count only the cheapest prefix can improve the final solution.
  // In single mode the model is an additional state dimension.
  let paths: Path[] = [{ choices: [], cost: 0n, hits: 0 }]
  for (const choices of options) {
    const next = new Map<string, Path>()
    const byModel = new Map(choices.map((c) => [modelKey(c.target), c]))
    for (const path of paths) {
      const pinned =
        policy.mode === 'single' && path.choices.length ? modelKey(path.choices[0].target) : undefined
      const allowed = pinned ? [byModel.get(pinned)] : choices
      for (const choice of allowed) {
        if (!choice) continue
        const id = policy.mode === 'single' ? modelKey(choice.target) : ''
        const hits = path.hits + choice.matched.length
        const key = id + ':' + hits
        const cost = path.cost + amountUnits(choice.amount)
        const prior = next.get(key)
        if (!prior || cost < prior.cost)
          next.set(key, { choices: [...path.choices, choice], cost, hits })
      }
    }
    paths = [...next.values()]
  }
  if (!paths.length) return { ok: false as const, reason: 'no_single_model', excluded }
  const cheapest = (a: Path, b: Path) => (a.cost === b.cost ? b.hits - a.hits : a.cost < b.cost ? -1 : 1)
  paths.sort(cheapest)
  const minimum = amountString(paths[0].cost)
  const feasible = paths.filter((p) => p.cost <= limit)
  if (!feasible.length) return { ok: false as const, reason: 'over_budget', minimum, excluded }
  if (policy.preference === 'coverage') feasible.sort((a, b) => b.hits - a.hits || cheapest(a, b))
  const best = feasible[0]
  return structuredClone({
    ok: true as const,
    policy,
    choices: best.choices,
    amount: amountString(best.cost),
    minimum,
    remaining: amountString(limit - best.cost),
    hits: best.hits,
    excluded
  })
}
export type Allocation = Extract<ReturnType<typeof planModels>, { ok: true }>
