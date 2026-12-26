import { readFileSync } from 'node:fs'
import { runtime, example } from './src/runtime.ts'
const app = runtime()
try {
  const spec = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : example
  if (spec.requireApproval) throw Error('需要计划确认的模板请在网页中启动')
  const result = await app.launch(spec).done
  console.table(
    result.events.map((e) => ({
      stage: e.stage,
      target: e.target?.model,
      observed: e.observed,
      state: e.state,
      ms: e.ms
    }))
  )
  console.log(spec.lab ? '真实 CLI + 模拟供应商' : '模拟', result.id, result.status)
  if (result.status !== 'passed') process.exitCode = 1
} finally {
  app.close()
}
