import { loadProject } from './src/project.ts'
import { runtime } from './src/runtime.ts'
import { basename, join } from 'node:path'
import { summarizeUsage } from './src/usage.mjs'
import { createInterface } from 'node:readline/promises'
const path = process.argv[2] ?? 'examples/checkout.json'
const json = process.argv[3] === '--json'
if (process.argv.length > 4 || (process.argv[3] && !json))
  throw Error('Usage: node develop.ts project.json [--json]')
const project = loadProject(path)
if (json && project.spec.requireApproval) throw Error('interactive_approval_required')
const control = new AbortController()
process.once('SIGINT', () => control.abort())
const app = runtime()
try {
  const { run, done, folder } = app.project(project, basename(path), control, async (run, signal) => {
    const ui = createInterface({ input: process.stdin, output: process.stdout })
    try {
      console.log(run.events[0].plan)
      return (await ui.question('Approve this plan? [y/N] ', { signal })).toLowerCase() === 'y'
    } finally {
      ui.close()
    }
  })
  if (!json) console.log('Run', run.id, folder)
  const result = await done
  if (json)
    console.log(
      JSON.stringify({
        id: run.id,
        status: result.status,
        usage: summarizeUsage(result.events),
        patch: result.patchSha256 ? join(folder, 'changes.patch') : undefined,
        sha256: result.patchSha256,
        stages: result.events.map((e) => ({
          stage: e.stage,
          state: e.state,
          model: e.observed,
          platform: e.target?.platform,
          ms: e.ms,
          error: e.errorCode,
          failed: e.report?.failures.length
        }))
      })
    )
  else
    console.table(
      result.events.map((e) => ({
        stage: e.stage,
        model: e.observed,
        status: e.state,
        ms: e.ms,
        input: e.usage?.input,
        output: e.usage?.output,
        error: e.errorCode,
        failed: e.report?.failures.length
      }))
    )
  if (!json) console.log(result.status)
  if (result.status !== 'passed') process.exitCode = 1
} finally {
  app.close()
}
