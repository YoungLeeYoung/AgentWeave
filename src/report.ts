import type { Run } from './core.ts'
import { usageReport } from './model-usage.ts'

function cell(value: unknown) {
  const raw = String(value ?? '')
  const safe = /^[\s]*[=+@-]/.test(raw) ? "'" + raw : raw
  return '"' + safe.replaceAll('"', '""') + '"'
}

// Allowlist only. Never serialize the entire run or request payload.
export function exportCsv(runs: Run[]) {
  const headers = [
    'run_id',
    'source',
    'rule',
    'run_status',
    'started_utc',
    'stage',
    'stage_status',
    'platform',
    'provider',
    'target',
    'confirmed',
    'observed',
    'requests',
    'gateway_requests',
    'input_tokens',
    'output_tokens',
    'evidence',
    'duration_ms',
    'checks',
    'failures',
    'version',
    'estimate_virtual',
    'actual',
    'price_status',
    'estimated_currency',
    'estimated_amount',
    'planned_input',
    'planned_output',
    'planned_amount',
    'usage_minus_plan'
  ]
  const rows = runs.flatMap((run) => {
    const estimates = new Map(
      (run.project ? usageReport(run).stages : []).map((row) => [row.index, row])
    )
    return (run.events.length ? run.events : [{}]).map((e, i) => {
      const comparison = estimates.get(i)
      const estimate = comparison?.estimate
      return [
        run.id,
        run.project
          ? run.spec.routes?.plan?.platform === 'dsh-api'
            ? 'dsh_api'
            : 'local_inference'
          : run.spec.lab
            ? 'real_cli_simulated_provider'
            : 'simulation',
        run.project ? 'project' : (run.spec.rule ?? 'classic'),
        run.status,
        new Date(run.started).toISOString(),
        e.stage,
        e.state,
        e.target?.platform,
        e.target?.provider,
        e.target?.model,
        e.confirmed,
        e.observed,
        e.requests,
        e.agentRequests,
        e.usage?.input,
        e.usage?.output,
        e.evidence,
        e.ms,
        e.report?.count,
        e.report?.failures?.join(' / '),
        e.version ?? e.report?.version,
        e.estimate ?? 'unknown',
        'unknown',
        estimate?.status,
        estimate?.status === 'estimated' ? estimate.currency : '',
        estimate?.status === 'estimated' ? estimate.amount : '',
        comparison?.forecast?.input,
        comparison?.forecast?.output,
        comparison?.forecast?.amount,
        comparison?.difference
      ]
    })
  })
  return '\uFEFF' + [headers, ...rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n'
}
