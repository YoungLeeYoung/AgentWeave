import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Run, Stage, Target } from './core.ts'
import { collect, contractHash, hashFiles, type Project } from './project.ts'
import { amountUnits, modelKey, type Catalog } from './model-catalog.ts'
import { planModels, type Allocation, type Demand, type Policy } from './model-planner.ts'
import { usageReport } from './model-usage.ts'
import { validateContextBudget } from './context-window.ts'
import type { TaskContextV1 } from './task-context.ts'

// The local transport reserves room for the system message and JSON wrappers.
const overhead = 256
// V1 stores integer minor units. Never round a small approved budget up or down.
export function allocationConstraints({ policy }: Allocation): TaskContextV1['constraints'] {
  const amount = amountUnits(policy.budget)
  const cents = Number(amount / 10000000000n)
  const exact =
    ['CNY', 'USD', 'EUR'].includes(policy.currency) &&
    amount % 10000000000n === 0n &&
    Number.isSafeInteger(cents)
  return {
    budget: exact ? { currency: policy.currency, amountMinor: cents } : null,
    deadlineMs: null,
    preference: policy.preference === 'cost' ? 'cost' : null,
    requirements: ['Approved run budget: ' + policy.currency + ' ' + policy.budget]
  }
}
export type ApprovedProject = {
  allocation: Allocation
  baseline: string
  check: (stage: Stage, target: Target, run: Run, executionCatalog?: Catalog) => void
}

export function projectPlanner(
  catalog: Catalog,
  live: () => Target[],
  limits: { window: number; output: number },
  clock = Date.now
) {
  function compute(p: Project, policy: Policy) {
    validateContextBudget(p.spec.contextBudget)
    if (
      p.interactive ||
      p.spec.quick ||
      p.spec.lab ||
      p.spec.review === false ||
      ![0, 1].includes(p.spec.maxRepairs)
    )
      throw Error('unsupported_project')
    const files = collect(p)
    const stages: Stage[] = p.spec.maxRepairs
      ? ['plan', 'build', 'repair', 'review']
      : ['plan', 'build', 'review']
    if ((p.spec.maxCalls ?? 4) < stages.length) throw Error('invalid_spec')
    const language = p.write[0].endsWith('.ts') ? 'typescript' : 'javascript'
    const signals = [language]
    if (p.write.length > 1) signals.push('multi-file')
    if (p.checks.some((c) => c.async)) signals.push('async')
    if (/\b(refactor|migrate)\b|重构|迁移/i.test(p.spec.task)) signals.push('refactor')
    const base = Buffer.byteLength(
      JSON.stringify([p.spec.task, files, p.write, p.read, p.checks.map((c) => c.name)])
    )
    const demands = stages.map((stage): Demand => {
      const extra = { plan: 2100, build: 3100, repair: 4500, review: 4200 }[stage]
      const input = base + extra + overhead
      const cap = p.spec.contextBudget?.[stage] ?? p.spec.contextBudget?.default
      if (input + limits.output > limits.window || (cap !== undefined && input - overhead > cap))
        throw Error('project_window')
      return {
        stage,
        input,
        output: limits.output,
        required: [stage === 'build' ? 'code' : stage],
        preferred: signals
      }
    })
    const result = planModels(policy, demands, live(), catalog, clock())
    return {
      result,
      baseline: hashFiles(files),
      contract: contractHash(p),
      spec: structuredClone(p.spec),
      signals
    }
  }
  const pending = new Map<string, { snapshot: ReturnType<typeof compute>; expires: number }>()
  function preview(p: Project, policy: Policy) {
    const snapshot = compute(p, policy)
    const { result, signals } = snapshot
    if (!result.ok) return { ...result, signals }
    const now = clock()
    for (const [key, v] of pending) if (v.expires <= now) pending.delete(key)
    if (pending.size >= 32) throw Error('busy')
    const id = randomUUID()
    const expires = Math.min(now + 300000, ...result.choices.map((c) => c.validUntilMs))
    pending.set(id, { snapshot, expires })
    return structuredClone({ ...result, signals, id, expires })
  }
  function approve(p: Project, id: string, accepted: boolean) {
    const saved = pending.get(id)
    pending.delete(id)
    if (accepted !== true || !saved || saved.expires <= clock() || !saved.snapshot.result.ok)
      throw Error('approval_required')
    const allocation = saved.snapshot.result
    const fresh = compute(p, allocation.policy)
    if (!isDeepStrictEqual(saved.snapshot, fresh)) throw Error('stale_plan')
    const config = structuredClone(p)
    config.spec.requireApproval = true
    config.spec.routes = {}
    config.spec.contextBudget = {}
    for (const c of allocation.choices) {
      config.spec.routes[c.stage] = { platform: c.target.platform, binding: c.target.binding }
      config.spec.contextBudget[c.stage] = c.input - overhead
    }
    const approvedSpec = structuredClone(config.spec)
    let owner: string | undefined
    const approved: ApprovedProject = {
      allocation: structuredClone(allocation),
      baseline: fresh.baseline,
      check(stage, target, run, executionCatalog) {
        owner ??= run.id
        if (owner !== run.id || !isDeepStrictEqual(run.allocation, allocation)) throw Error('stale_plan')
        const index = allocation.choices.findIndex((c) => c.stage === stage)
        const c = allocation.choices[index]
        if (
          !c ||
          modelKey(target) !== modelKey(c.target) ||
          !isDeepStrictEqual(run.spec, approvedSpec) ||
          run.events.some((e) => e.target && e.stage === stage)
        )
          throw Error('stale_plan')
        const current = live()
        const remaining = allocation.choices.slice(index)
        for (const row of remaining) {
          const matches = current.filter(
            (t) => t.platform === row.target.platform && t.binding === row.target.binding
          )
          if (
            matches.length !== 1 ||
            modelKey(matches[0]) !== modelKey(row.target) ||
            clock() >= row.validUntilMs ||
            !isDeepStrictEqual(catalog.lookup(row.target), executionCatalog?.lookup(row.target))
          )
            throw Error('stale_plan')
        }
        if (hashFiles(collect(config)) !== fresh.baseline || contractHash(config) !== fresh.contract)
          throw Error('stale_plan')
        const totals = usageReport(run).totals
        if (totals.unpriced) throw Error('unknown_usage')
        const spent = amountUnits(totals.estimatedByCurrency[allocation.policy.currency] ?? '0')
        const reserve = remaining.reduce((n, row) => n + amountUnits(row.amount), 0n)
        if (spent + reserve > amountUnits(allocation.policy.budget)) throw Error('budget')
      }
    }
    return { config, approved }
  }
  return { preview, approve, discard: (id: string) => pending.delete(id) }
}
