import type { Target } from './core.ts'

export type Source = {
  kind: 'manual' | 'provider' | 'measured' | 'inferred'
  updatedAtMs: number
  method?: string
  confidence?: number
}
export type Price = {
  currency: string
  inputPerMillion: string
  outputPerMillion: string
  validUntilMs: number
  source: Source
}
export type ModelProfile = {
  target: Target
  source: Source
  capabilities?: string[]
  contextWindow?: number
  maxOutputTokens?: number
  toolCalling?: boolean
  configured?: boolean
  available?: boolean
  price?: Price
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('invalid_model_catalog')
}
function fields(value: unknown, names: string[]) {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).every((k) => names.includes(k))
  )
}
function text(v: unknown) {
  return typeof v === 'string' && v.trim() && !/[\x00-\x1f]/.test(v)
}
function time(n: number) {
  return Number.isSafeInteger(n) && n >= 0
}
function source(s: Source) {
  fields(s, ['kind', 'updatedAtMs', 'method', 'confidence'])
  check(['manual', 'provider', 'measured', 'inferred'].includes(s.kind) && time(s.updatedAtMs))
  if (s.method !== undefined) check(text(s.method))
  if (s.confidence !== undefined)
    check(Number.isFinite(s.confidence) && s.confidence >= 0 && s.confidence <= 1)
  if (s.kind === 'measured' || s.kind === 'inferred') check(s.method && s.confidence !== undefined)
}
function validatePrice(p: Price) {
  fields(p, ['currency', 'inputPerMillion', 'outputPerMillion', 'validUntilMs', 'source'])
  source(p.source)
  check(
    typeof p.currency === 'string' &&
      /^[A-Z]{3}$/.test(p.currency) &&
      time(p.validUntilMs) &&
      p.validUntilMs > p.source.updatedAtMs
  )
  for (const rate of [p.inputPerMillion, p.outputPerMillion])
    check(typeof rate === 'string' && /^(0|[1-9]\d{0,11})(\.\d{1,6})?$/.test(rate))
}
export function validTarget(t: Target) {
  return [t.platform, t.provider, t.model, t.binding].every(text)
}
export function modelKey(t: Target) {
  const parts = [t.platform, t.provider, t.model, t.binding]
  check(validTarget(t))
  return JSON.stringify(parts)
}

// Metadata annotates exact host bindings. It never adds a dispatch target.
export function modelCatalog(profiles: readonly ModelProfile[] = []) {
  check(Array.isArray(profiles))
  const byKey = new Map<string, ModelProfile>()
  for (const p of structuredClone(profiles)) {
    fields(p, [
      'target',
      'source',
      'capabilities',
      'contextWindow',
      'maxOutputTokens',
      'toolCalling',
      'configured',
      'available',
      'price'
    ])
    fields(p.target, ['platform', 'provider', 'model', 'binding'])
    const key = modelKey(p.target)
    if (byKey.has(key)) throw Error('duplicate_model_profile')
    source(p.source)
    if (p.capabilities !== undefined)
      check(
        Array.isArray(p.capabilities) &&
          p.capabilities.every(text) &&
          new Set(p.capabilities).size === p.capabilities.length
      )
    for (const n of [p.contextWindow, p.maxOutputTokens]) if (n !== undefined) check(time(n) && n > 0)
    if (p.contextWindow && p.maxOutputTokens) check(p.maxOutputTokens <= p.contextWindow)
    for (const v of [p.toolCalling, p.configured, p.available])
      if (v !== undefined) check(typeof v === 'boolean')
    if (p.price !== undefined) validatePrice(p.price)
    byKey.set(key, p)
  }
  function lookup(t: Target) {
    return structuredClone(byKey.get(modelKey(t)))
  }
  return {
    lookup,
    describe(targets: readonly Target[]) {
      return targets.map(({ platform, provider, model, binding }) => {
        const target = { platform, provider, model, binding }
        return { target, profile: lookup(target) ?? null }
      })
    }
  }
}
export type Catalog = ReturnType<typeof modelCatalog>

// Rates are decimal currency per million tokens. Accumulate trillionths without binary rounding.
function units(rate: string) {
  const [whole, part = ''] = rate.split('.')
  return BigInt(whole + part.padEnd(6, '0'))
}
export function amountUnits(s: string) {
  if (typeof s !== 'string' || !/^(0|[1-9]\d*)(\.\d{1,12})?$/.test(s)) throw Error('invalid_amount')
  const [whole, part = ''] = s.split('.')
  return BigInt(whole + part.padEnd(12, '0'))
}
export function amountString(value: bigint) {
  const raw = value.toString().padStart(13, '0')
  return (raw.slice(0, -12) + '.' + raw.slice(-12)).replace(/\.?0+$/, '')
}
export function tokenCount(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
}
export function priceUsage(
  price: Price | undefined,
  usage: { input?: number; output?: number },
  atMs: number
) {
  if (!price) return { status: 'unknown_price' } as const
  validatePrice(price)
  if (!time(atMs) || atMs < price.source.updatedAtMs || atMs >= price.validUntilMs)
    return { status: 'inactive_price' } as const
  const input = tokenCount(usage.input),
    output = tokenCount(usage.output)
  if (input === undefined || output === undefined) return { status: 'incomplete_usage' } as const
  const total =
    units(price.inputPerMillion) * BigInt(input) + units(price.outputPerMillion) * BigInt(output)
  return { status: 'estimated', currency: price.currency, amount: amountString(total) } as const
}
