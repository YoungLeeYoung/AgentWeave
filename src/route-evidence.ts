import type { ResponseReceipt, Target } from './core.ts'

// Normalize host protocol evidence once. A prepared DSH selection is not an upstream observation.
export function routeEvidence(target: Target, receipt: Partial<ResponseReceipt>) {
  if (receipt.confirmed !== target.model) return 'unverified'
  if (
    target.platform === 'dsh-api' &&
    receipt.evidence === 'dsh_prepared_call' &&
    receipt.observed === undefined &&
    receipt.selection === JSON.stringify([target.provider, target.model])
  )
    return 'prepared'
  if (receipt.observed !== target.model) return 'unverified'
  if (
    target.platform !== 'dsh-api' &&
    ['model_response', 'acp_local_gateway'].includes(receipt.evidence ?? '')
  )
    return 'observed'
  // Legacy and simulated adapters can confirm the route without supplying metered inference evidence.
  return 'confirmed'
}
