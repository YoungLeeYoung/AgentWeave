import test from 'node:test'
import assert from 'node:assert/strict'
import { usageReport } from '../src/model-usage.ts'
import { exportCsv } from '../src/report.ts'
import { executionBudget } from '../src/execution-budget.ts'
import { modelCatalog } from '../src/model-catalog.ts'
import { planModels } from '../src/model-planner.ts'

const source = { kind: 'manual', updatedAtMs: 1 }
const price = {
  currency: 'USD',
  source,
  inputPerMillion: '1',
  outputPerMillion: '2',
  validUntilMs: 1000
}
const profiles = ['a', 'b', 'c'].map((model) => ({
  target: { model, provider: 'p', binding: model, platform: 'test' },
  price,
  source,
  available: true,
  configured: true,
  contextWindow: 2000,
  maxOutputTokens: 500,
  capabilities: ['plan', 'code']
}))
const catalog = modelCatalog(profiles)
const targets = profiles.map((p) => p.target)
const demands = ['plan', 'build'].map((stage) => ({
  stage,
  required: [stage === 'plan' ? 'plan' : 'code'],
  preferred: [],
  input: 500,
  output: 250
}))
const policy = { currency: 'USD', budget: '0.002', mode: 'auto', preference: 'cost' }
const allocation = planModels(policy, demands, targets, catalog, 10)
test('a second failure at the same stage and insufficient call quota stop before another approval', async () => {
  const plan = planModels({ ...policy, budget: '1' }, demands, targets, catalog, 10)
  const dispatch = executionBudget(
    plan,
    catalog,
    () => targets,
    () => 10
  )
  const run = { events: [], spec: { maxCalls: 2 } }
  let asked = 0
  const confirm = async () => {
    asked++
    return true
  }
  const selected = await dispatch(run, 'plan', () => {}, confirm, 'model_unavailable')
  assert.equal(selected.target.model, 'b')
  await assert.rejects(
    dispatch(run, 'plan', () => {}, confirm, 'model_unavailable'),
    /no_alternative/
  )
  const limited = executionBudget(
    plan,
    catalog,
    () => targets,
    () => 10
  )
  await assert.rejects(
    limited({ ...run, spec: { maxCalls: 1 } }, 'plan', () => {}, confirm, 'model_unavailable'),
    /budget/
  )
  assert.equal(asked, 1)
})

test('progress compares known receipts with each forecast and retains exact signed variance', () => {
  const event = {
    stage: 'plan',
    state: 'completed',
    target: targets[0],
    at: 10,
    evidence: 'model_response',
    confirmed: 'a',
    observed: 'a',
    requests: 1,
    forecast: allocation.choices[0],
    price,
    usage: { input: 100, output: 250 }
  }
  const run = {
    id: 'example',
    project: 'fixture',
    spec: {},
    started: 10,
    ended: 20,
    allocation,
    events: [event]
  }
  const report = usageReport(run)
  assert.equal(report.stages[0].difference, '-0.0004')
  assert.equal(report.budget.finalDifference, '-0.0014')
  assert.equal(report.budget.remaining, '0.0014')
  assert.equal(report.stages[0].billed, null)
  assert.match(exportCsv([run]), /usage_minus_plan/)
  for (const [input, status] of [
    [1099, 'within'],
    [1100, 'near'],
    [1500, 'exhausted'],
    [1501, 'over'],
    [undefined, 'unknown']
  ]) {
    event.usage.input = input
    const budget = usageReport(run).budget
    assert.equal(budget.status, status)
    if (input === undefined) assert.equal(budget.remaining, null)
  }
  event.requests = undefined
  event.state = 'running'
  assert.equal(usageReport(run).budget.status, 'pending')
  assert.equal(usageReport({ ...run, allocation: undefined }).budget, undefined)
})
test('replan approval pins catalog and expiry and never overrides single-model policy', async () => {
  for (const trigger of ['expired', 'catalog', 'single', 'unknown']) {
    const live = targets.slice(1)
    let clock = 10,
      asked = 0
    const plan =
      trigger === 'single'
        ? planModels({ ...policy, mode: 'single' }, demands, targets, catalog, clock)
        : allocation
    const dispatch = executionBudget(
      plan,
      catalog,
      () => live,
      () => clock
    )
    const run = { events: trigger === 'unknown' ? [{ stage: 'plan', target: targets[0] }] : [] }
    await assert.rejects(
      dispatch(
        run,
        'build',
        () => {},
        async (req) => {
          asked++
          assert.equal(req.proposal.choices[0].target.model, 'b')
          if (trigger === 'expired') clock = req.expires
          else live.shift()
          return true
        }
      ),
      /stale_plan|unknown_usage/
    )
    assert.equal(asked, ['single', 'unknown'].includes(trigger) ? 0 : 1)
    if (asked) assert.equal(run.replans[0].status, 'invalidated')
  }
})
