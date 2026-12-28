import test from 'node:test'
import assert from 'node:assert/strict'
import { planModels } from '../src/model-planner.ts'
import { modelCatalog } from '../src/model-catalog.ts'

const policy = { mode: 'auto', preference: 'coverage', currency: 'USD', budget: '0.000006' }
const demands = ['plan', 'build'].map((stage) => ({
  stage,
  input: 1,
  output: 1,
  required: [stage],
  preferred: ['typescript', 'async']
}))
const source = { kind: 'manual', updatedAtMs: 1 }
function profile(model, capabilities, rate = '1') {
  return {
    target: { model, provider: 'local', platform: 'fixture', binding: model },
    capabilities,
    source,
    available: true,
    configured: true,
    contextWindow: 32,
    maxOutputTokens: 8,
    price: { currency: 'USD', inputPerMillion: rate, outputPerMillion: rate, source, validUntilMs: 200 }
  }
}
const cheap = profile('cheap', ['plan', 'build'])
const planner = profile('planner', ['plan', 'typescript'], '2')
const coder = profile('coder', ['build', 'typescript', 'async'], '2')
const all = [cheap, planner, coder]
function solve(p = {}, profiles = all, needs = demands, at = 100) {
  return planModels(
    { ...policy, ...p },
    needs,
    profiles.map((x) => x.target),
    modelCatalog(profiles),
    at
  )
}
test('global budget reserves the more useful stage instead of spending greedily', () => {
  const plan = solve()
  assert.equal(plan.ok, true)
  assert.deepEqual(
    plan.choices.map((c) => c.target.model),
    ['cheap', 'coder']
  )
  assert.equal(plan.amount, '0.000006')
  assert.equal(plan.minimum, '0.000004')
  assert.equal(plan.remaining, '0')
  assert.equal(plan.hits, 2)
  assert.deepEqual(solve({}, [...all].reverse()), plan)
  assert.equal(solve({ preference: 'cost' }).amount, plan.minimum)
  assert.equal(solve({ mode: 'single' }).amount, plan.minimum)
  assert.equal(solve({ mode: 'single' }, [coder, planner]).reason, 'no_single_model')
  assert.equal(solve({ budget: '0.000003999999' }).reason, 'over_budget')
  assert.equal(solve({ budget: '0.000004' }).ok, true)
  assert.equal(solve({ budget: '0' }, [profile('free', ['plan', 'build'], '0')]).amount, '0')
})
test('strict filters never fall back to an unavailable, ambiguous or unpriced model', () => {
  for (const [patch, reason] of [
    [{ price: undefined }, 'unknown_price'],
    [{ configured: false }, 'unavailable'],
    [{ available: undefined }, 'unavailable'],
    [{ price: { ...cheap.price, currency: 'EUR' } }, 'currency'],
    [{ contextWindow: undefined }, 'window'],
    [{ capabilities: ['build'] }, 'capability']
  ]) {
    const result = solve({}, [{ ...cheap, ...patch }])
    assert.equal(result.ok, false)
    assert.equal(result.excluded.plan[reason], 1)
  }
  assert.equal(solve({}, [cheap], demands, 200).excluded.plan.inactive_price, 1)
  assert.equal(solve({ denyProviders: ['local'] }).reason, 'no_candidate')
  assert.equal(solve({ allowModels: ['cheap'], denyModels: ['cheap'] }).reason, 'no_candidate')
  assert.equal(
    solve(
      {},
      [cheap],
      demands.map((d) => ({ ...d, tools: true }))
    ).excluded.plan.tools,
    1
  )
  assert.equal(
    solve({}, [cheap, { ...coder, target: { ...coder.target, binding: 'cheap' } }]).excluded.build
      .ambiguous_binding,
    2
  )
  assert.equal(solve({}, [cheap], [{ ...demands[0], output: 9 }]).reason, 'no_candidate')
  assert.equal(solve({}, [cheap], [{ ...demands[0], input: 32 }]).reason, 'no_candidate')
  for (const budget of ['-1', '1e3', '0.0000000000001', null, 1]) assert.throws(() => solve({ budget }))
  assert.throws(() => solve({ unknown: true }), /invalid_policy/)
  assert.throws(() => solve({}, all, [demands[0], demands[0]]), /invalid_demand/)
})
