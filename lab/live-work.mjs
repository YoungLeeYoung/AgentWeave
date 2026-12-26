// Optional local experiment. No DSH account, paid API, or user directory is involved.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { startWork, continueWork, retryImplementation } from '../src/feedback.ts'
import { develop, verifiedPatch, projectSnapshot } from '../src/development.ts'
import { localGenerate, localModels } from '../src/local.ts'
import { inferenceAdapter } from '../src/inference.ts'
import { projectWorkspace } from '../src/project.ts'
const root = mkdtempSync(join(tmpdir(), 'weave-live-'))
const dir = join(root, 'project')
mkdirSync(dir)
const original = 'export function sum(a,b){return a+b}\n'
writeFileSync(join(dir, 'math.js'), original)
const task =
  "In math.js preserve sum(a,b). Add named export double(n) returning twice n. In index.js import and re-export both sum and double from './math.js'. Test both using index.js."
async function execute(p, retry = false) {
  p.spec.editMode = process.argv.includes('--edits') && !retry ? 'edits' : 'full'
  const catalog = localModels()
  p.spec.routes = Object.fromEntries(
    ['plan', 'build', 'repair', 'review'].map((stage) => [
      stage,
      { platform: 'llama.cpp', binding: '3' }
    ])
  )
  const adapter = inferenceAdapter(p, catalog, async (...args) => {
    const response = await localGenerate(...args)
    if (p.spec.editMode === 'edits' && ['build', 'repair'].includes(args[4])) {
      const edits = JSON.parse(response.content).edits
      console.log(
        'fixture edit sizes',
        edits?.map((e) => [
          p.write.indexOf(e.path),
          e.find?.length,
          e.replace?.length,
          e.find === e.replace
        ])
      )
    }
    return response
  })
  const { done } = develop(
    root,
    p,
    'work-test.json',
    {
      save() {},
      async approve() {
        console.log('proposed test count', p.checks.length)
        return true
      }
    },
    new AbortController(),
    adapter
  )
  const run = await done
  console.log(
    run.status,
    run.events.map((e) => [e.stage, e.state, e.errorCode, e.report?.reasons])
  )
  console.log(
    'model usage',
    run.events.filter((e) => e.target).map((e) => [e.stage, e.usage?.input, e.usage?.output])
  )
  if (run.status === 'blocked' && p.spec.editMode === 'edits' && process.argv.includes('--retry-full')) {
    console.log('local fixture: reuse approval cases and retry in full mode')
    return execute(retryImplementation(root, run, p), true)
  }
  assert.equal(run.status, 'passed')
  assert.ok(verifiedPatch(root, run).length)
  return run
}
try {
  const p = startWork({ root: dir, task, write: ['math.js'], create: ['index.js'], read: [] })
  const first = await execute(p)
  const follow = continueWork(
    root,
    first,
    p,
    'Add named export triple(n) in math.js returning three times n, and re-export it in index.js too. Keep double and sum.'
  )
  const last = await execute(follow)
  const result = projectSnapshot(root, last.id, last.events.at(-2).report.version)
  const checks = [
    ['sum', [4, -7], -3],
    ['double', [-4], -8],
    ['triple', [11], 33]
  ].map(([fn, args, expected]) => ({ fn, args, expected, name: fn, file: 'index.js' }))
  const ws = projectWorkspace(
    { ...p, interactive: undefined, checks },
    join(root, 'independent'),
    'proof'
  )
  const version = ws.write(
    'build',
    { token: 'proof', edits: Object.entries(result).map(([path, code]) => ({ path, code })) },
    'proof'
  )
  assert.ok((await ws.check(version, new AbortController().signal)).passed)
  assert.equal(readFileSync(join(dir, 'math.js'), 'utf8'), original)
  console.log('All three independent checks passed')
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
