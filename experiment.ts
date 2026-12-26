import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { runtime, example } from './src/runtime.ts'
import { rules } from './src/rules.ts'
const root = join('.agentweave', 'experiments', String(Date.now()))
mkdirSync(root, { recursive: true })
const app = runtime(root)
const rows = ['source,group,case,id,status,first_pass,repairs,ms,estimate,actual,observed,requests']
const summary = [
  'source,group,total,success,first_pass,repairs,manual,median_ms,total_estimate,estimate_per_success,actual_missing_ratio'
]
try {
  for (const group of ['A', 'B', 'C', 'D']) {
    const direct = ['A', 'B'].includes(group)
    const results = []
    for (let i = 0; i < rules.length; i++) {
      const spec = structuredClone(example)
      spec.rule = rules[i].name
      spec.task = rules[i].task + '，暂停不加分，重开清零。'
      if (group !== 'D')
        for (const route of Object.values(spec.routes))
          route.binding = group === 'B' ? 'coder' : 'planner'
      if (direct) Object.assign(spec, { quick: true, review: false, maxRepairs: 0 })
      const run = await app.launch(spec, i % 2 === 0).done
      const calls = run.events.filter((e) => e.target)
      const result = {
        first: Number(run.events.find((e) => e.stage === 'check')?.state === 'passed'),
        repairs: calls.filter((e) => e.stage === 'repair').length,
        ms: run.ended! - run.started,
        cost: calls.reduce((v, e) => v + (e.estimate ?? 0), 0),
        observed: calls.filter((e) => e.observed === e.target.model).length,
        count: calls.length
      }
      results.push({ ...result, status: run.status })
      rows.push(
        [
          'simulation',
          group,
          spec.rule,
          run.id,
          run.status,
          result.first,
          result.repairs,
          result.ms,
          result.cost.toFixed(2),
          'unknown',
          result.observed,
          result.count
        ].join(',')
      )
    }
    const success = results.filter((r) => r.status === 'passed').length
    const times = results.map((r) => r.ms).sort((a, b) => a - b)
    const cost = results.reduce((v, r) => v + r.cost, 0)
    summary.push(
      [
        'simulation',
        group,
        results.length,
        success,
        results.reduce((v, r) => v + r.first, 0),
        results.reduce((v, r) => v + r.repairs, 0),
        results.length - success,
        (times[2] + times[3]) / 2,
        cost.toFixed(2),
        success ? (cost / success).toFixed(4) : 'NA',
        1
      ].join(',')
    )
  }
  writeFileSync(join(root, 'trials.csv'), rows.join('\n') + '\n')
  writeFileSync(join(root, 'summary.csv'), summary.join('\n') + '\n')
  console.log(root, summary.join('\n'))
} finally {
  app.close()
}
