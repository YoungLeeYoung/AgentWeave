import test from 'node:test'
import assert from 'node:assert/strict'
import { modelCatalog, priceUsage, tokenCount } from '../src/model-catalog.ts'
import { usageReport } from '../src/model-usage.ts'
import { exportCsv } from '../src/report.ts'

const target = { platform: 'fixture', binding: 'a', model: 'same', provider: 'one' }
const source = { kind: 'manual', updatedAtMs: 100 }
const price = {
  currency: 'USD',
  inputPerMillion: '0.1',
  outputPerMillion: '0.25',
  validUntilMs: 200,
  source
}
const profile = {
  target,
  source,
  price,
  configured: true,
  available: false,
  toolCalling: false,
  capabilities: ['code'],
  contextWindow: 4096,
  maxOutputTokens: 1000
}

test('catalog preserves exact binding identity, unknowns, provenance and isolation from routing', () => {
  const profiles = structuredClone([profile])
  const catalog = modelCatalog(profiles)
  profiles[0].price.currency = 'EUR'
  const entries = catalog.describe([
    target,
    ...Object.keys(target).map((k) => ({ ...target, [k]: 'other' }))
  ])
  assert.deepEqual(entries[0].profile, profile)
  assert.ok(entries.slice(1).every((e) => e.profile === null))
  entries[0].profile.capabilities.push('other')
  assert.deepEqual(catalog.lookup(target), profile)
  assert.deepEqual(catalog.describe([]), [])
  assert.equal(modelCatalog([{ target, source }]).lookup(target).toolCalling, undefined)
  assert.throws(() => modelCatalog([profile, profile]), /duplicate_model_profile/)
  const measured = { kind: 'measured', method: 'offline-fixture', updatedAtMs: 150, confidence: 0.7 }
  assert.deepEqual(modelCatalog([{ target, source: measured }]).lookup(target).source, measured)
})
test('invalid metadata, ambiguous rates and unlabelled claims are refused', () => {
  for (const patch of [
    { secret: 'never persist' },
    { source: { ...source, kind: 'measured' } },
    { source: { ...source, kind: 'inferred', method: 'demo', confidence: 2 } },
    { contextWindow: -1 },
    { maxOutputTokens: 5000 },
    { toolCalling: 'yes' },
    { target: { ...target, model: '' } },
    { capabilities: ['a', 'a'] },
    ...[
      { currency: 'usd' },
      { validUntilMs: 100 },
      { inputPerMillion: 1 },
      { inputPerMillion: '1e-3' },
      { outputPerMillion: '-3' },
      { outputPerMillion: '0.0000001' }
    ].map((p) => ({ price: { ...price, ...p } }))
  ]) {
    assert.throws(() => modelCatalog([{ ...profile, ...patch }]), /invalid_model_catalog/)
  }
})
test('decimal rates have exact boundaries and missing tokens do not mean free', () => {
  const usage = { input: 1000000, output: 400000 }
  assert.deepEqual(priceUsage(price, usage, 100), {
    status: 'estimated',
    currency: 'USD',
    amount: '0.2'
  })
  assert.equal(
    priceUsage({ ...price, inputPerMillion: '0.000001' }, { input: 1, output: 0 }, 101).amount,
    '0.000000000001'
  )
  assert.equal(priceUsage(price, { input: 0, output: 0 }, 199).amount, '0')
  assert.equal(priceUsage(price, { input: 100000000, output: 0 }, 199).amount, '10')
  for (const at of [99, 200, 201]) assert.equal(priceUsage(price, usage, at).status, 'inactive_price')
  assert.equal(priceUsage(undefined, usage, 101).status, 'unknown_price')
  for (const input of [undefined, null, '4', -1, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(tokenCount(input), undefined)
    assert.equal(priceUsage(price, { input, output: 0 }, 110).status, 'incomplete_usage')
  }
})
test('usage accounts for rejected outputs, not gateway traffic or unverified billing', () => {
  const event = {
    stage: 'build',
    at: 120,
    state: 'blocked',
    target,
    price,
    requests: 1,
    confirmed: 'same',
    observed: 'same',
    usage: { input: 11, output: 2 },
    evidence: 'acp_local_gateway',
    agentRequests: 4,
    session: 'secret'
  }
  const dsh = {
    ...event,
    target: { ...target, platform: 'dsh-api' },
    observed: undefined,
    selection: JSON.stringify(['one', 'same']),
    evidence: 'dsh_prepared_call',
    agentRequests: undefined,
    price: { ...price, currency: 'CNY' }
  }
  const run = {
    id: 'demo',
    events: [
      event,
      dsh,
      { ...event, stage: 'repair' },
      { stage: 'check' },
      { ...event, observed: 'wrong' },
      { ...dsh, selection: 'wrong' },
      { ...event, requests: undefined, errorCode: 'context_budget_exceeded' }
    ]
  }
  const report = usageReport(run)
  assert.deepEqual(report, usageReport(JSON.parse(JSON.stringify(run))))
  assert.equal(report.models.length, 2)
  assert.equal(report.totals.observedRequests, 2)
  assert.equal(report.totals.preparedRequests, 1)
  assert.equal(report.totals.gatewayRequests, 8)
  assert.equal(report.totals.knownInput, 33)
  assert.equal(report.totals.missingOutput, 2)
  assert.equal(report.totals.unpriced, 2)
  assert.deepEqual(report.totals.estimatedByCurrency, { USD: '0.0000032', CNY: '0.0000016' })
  assert.ok(report.stages.every((e) => e.billed === null))
  assert.ok(!JSON.stringify(report).includes('secret'))
  const csv = exportCsv([{ ...run, project: 'fixture', spec: {}, started: 100 }])
  assert.match(csv, /"estimated","USD","0.0000016"/)
  assert.ok(!csv.includes('secret'))
  assert.equal(
    usageReport({ id: 'legacy', events: [{ ...event, target: { model: 'same' } }] }).stages[0].estimate
      .status,
    'unverified'
  )
  const old = usageReport({ id: 'old', events: [{ ...event, price: undefined, usage: { input: 0 } }] })
  assert.equal(old.totals.knownOutput, null)
  assert.equal(old.totals.knownInput, 0)
  assert.deepEqual(old.totals.estimatedByCurrency, {})
})
