import { loadProject, collect } from './src/project.ts'
import { resolve } from './src/core.ts'
import { verified } from './src/local.ts'
import { projectModels } from './src/gateway.ts'
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'
import { getQuickJS } from 'quickjs-emscripten'
const path = process.argv[2] ?? 'examples/checkout.json'
const project = loadProject(path)
const files = collect(project)
const models = projectModels()
const targets = resolve(project.spec, { catalog: () => models })
const git = execFileSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).trim()
await getQuickJS()
if (project.write.some((f) => f.endsWith('.ts'))) await import('typescript')
for (const binding of new Set([...targets.values()].map((t) => t.binding)))
  await verified(binding, AbortSignal.timeout(120000))
console.log(
  JSON.stringify(
    {
      project: basename(path),
      node: process.version,
      git,
      filesRead: Object.keys(files),
      write: project.write,
      checks: project.checks.length,
      stages: Object.fromEntries(targets),
      weightsVerified: true
    },
    null,
    2
  )
)
