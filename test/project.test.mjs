import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  existsSync,
  symlinkSync,
  readdirSync,
  rmSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { loadProject, projectWorkspace, safePath } from '../src/project.ts'
import { develop, projectSnapshot, verifiedPatch } from '../src/development.ts'
import { inferenceAdapter } from '../src/inference.ts'
import { chat } from '../src/local.ts'
import { deliver, recoverPatch } from '../src/delivery.ts'
import { exportCsv } from '../src/report.ts'
import { createServer } from 'node:http'
import { once } from 'node:events'

const src = 'export const rate=3'
const old = 'export function calculate(n){return n}'
const main = "import {rate} from './rate.js'; export function calculate(n){return n*rate}"
const lib = "export {calculate} from './calculate.js'"
const catalog = ['planner', 'developer', 'fixer', 'reviewer'].map((binding) => ({
  platform: 'fixture',
  binding,
  provider: 'local',
  model: binding
}))
function setup(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'agentweave-project-')))
  t.after(() => rmSync(temp, { force: true, recursive: true }))
  const root = join(temp, 'original')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'src/rate.js'), src)
  writeFileSync(join(root, 'src/calculate.js'), old)
  writeFileSync(join(root, '.env'), 'private-secret')
  const config = {
    root: 'original',
    read: ['src/rate.js'],
    write: ['src/calculate.js', 'src/index.js'],
    spec: {
      task: 'implement multiplication',
      maxRepairs: 1,
      routes: Object.fromEntries(
        ['plan', 'build', 'repair', 'review'].map((stage, i) => [
          stage,
          { platform: 'fixture', binding: catalog[i].binding }
        ])
      )
    },
    checks: [
      {
        name: 'multiply positive values',
        file: 'src/index.js',
        fn: 'calculate',
        args: [4],
        expected: 12
      }
    ]
  }
  const file = join(temp, 'trusted.json')
  writeFileSync(file, JSON.stringify(config))
  return { temp, root, project: loadProject(file), file, config }
}
function edits(code) {
  return { 'src/calculate.js': code, 'src/index.js': lib }
}
function generator(log = [], override = {}) {
  return async (target, prompt) => {
    log.push({ target, prompt })
    const responses = {
      planner: { steps: ['share-rate-identifier'] },
      developer: edits(old),
      fixer: { defect: 'wrong rate', correctedFiles: edits(main) },
      reviewer: { accepted: true, reason: 'correct' },
      ...override
    }
    return {
      model: target.model,
      content: JSON.stringify(responses[target.model]),
      inputTokens: 12,
      outputTokens: 8
    }
  }
}
test('delivery recovery rechecks an approved snapshot without model calls and rejects conflicts', async (t) => {
  const { temp, project, root } = setup(t)
  const log = []
  const { done, folder } = develop(
    temp,
    project,
    'demo',
    { save() {} },
    new AbortController(),
    inferenceAdapter(project, catalog, generator(log))
  )
  const run = await done
  assert.equal(run.status, 'passed')
  const lost = { ...run, status: 'reconcile', patchSha256: undefined }
  const patch = join(folder, 'changes.patch')
  rmSync(patch)
  await assert.rejects(
    recoverPatch(temp, { ...lost, events: lost.events.slice(0, -1) }, project),
    /not_recoverable/
  )
  await assert.rejects(
    recoverPatch(temp, lost, { ...project, checks: [{ ...project.checks[0], expected: 0 }] }),
    /checks_failed/
  )
  const restored = await recoverPatch(temp, lost, project)
  assert.equal(restored.patchSha256, run.patchSha256)
  assert.equal(restored.status, 'passed')
  assert.equal(log.length, 4)
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), old)
  writeFileSync(patch, 'tampered')
  await assert.rejects(recoverPatch(temp, lost, project), /patch_mismatch/)
})
test('multi-file planning, failed test, repair, review, portable patch', async (t) => {
  const { temp, project, root } = setup(t)
  const log = []
  const adapter = inferenceAdapter(project, catalog, generator(log))
  const { done, folder, run } = develop(
    temp,
    project,
    'demo',
    { save() {} },
    new AbortController(),
    adapter
  )
  await done
  assert.equal(run.status, 'passed')
  assert.deepEqual(
    log.map((r) => r.target.binding),
    ['planner', 'developer', 'fixer', 'reviewer']
  )
  assert.ok(log[1].prompt.includes('share-rate-identifier'))
  assert.ok(log[2].prompt.includes('multiply positive values'))
  assert.ok(!JSON.stringify(log).includes('private-secret'))
  assert.deepEqual(run.events[2].report.failures, ['multiply positive values'])
  assert.deepEqual(run.events[2].report.reasons, ['mismatch'])
  assert.equal(run.events[4].report.passed, true)
  assert.equal(run.events[5].usage.input, 12)
  const csv = exportCsv([run])
  assert.ok(csv.includes('local_inference'))
  assert.ok(!csv.includes('share-rate-identifier'))
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), old)
  assert.ok(!existsSync(join(root, 'src/index.js')))
  const patch = join(folder, 'changes.patch')
  const result = spawnSync('git', ['apply', '--check', '-p2', patch], { cwd: root, windowsHide: true })
  assert.equal(result.status, 0, String(result.stderr))
  assert.match(readFileSync(patch, 'utf8'), /new file mode/)
  assert.deepEqual(verifiedPatch(temp, run), readFileSync(patch))
  assert.equal((await deliver(temp, run, project)).applied, false)
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), old)
  await assert.rejects(
    deliver(temp, run, { ...project, checks: [{ ...project.checks[0], expected: 15 }] }, true),
    /checks_failed/
  )
  assert.equal((await deliver(temp, run, project, true)).applied, true)
  assert.equal(readFileSync(join(root, 'src/calculate.js'), 'utf8'), main)
  assert.equal(readFileSync(join(root, 'src/index.js'), 'utf8'), lib)
  await assert.rejects(deliver(temp, run, project, true), /source_changed/)
  assert.throws(() => verifiedPatch(temp, { ...run, status: 'needs_review' }), /unavailable/)
  writeFileSync(patch, 'tampered')
  assert.throws(() => verifiedPatch(temp, run), /conflict/)
  assert.equal(projectSnapshot(temp, run.id, run.events[3].version)['src/calculate.js'], main)
  writeFileSync(join(folder, run.events[3].version + '.json'), '{}')
  assert.throws(() => projectSnapshot(temp, run.id, run.events[3].version), /conflict/)
})
test('deny traversal, Windows devices, dot files and duplicate aliases', (t) => {
  for (const file of [
    '.env',
    '../x.js',
    'a/../../x.js',
    '/x.js',
    'C:/x.js',
    'x\\foo.js',
    'x:ads.js',
    'node_modules/lib.js',
    'CoN.js',
    'LPT2.js',
    'src/.git/x.js',
    'src/CON.audit.js',
    'src/.hidden.test.ts',
    'src/foo..bar.js',
    'src/types.d.ts',
    'src/index.tsx'
  ])
    assert.throws(() => safePath(file))
  const { config, file } = setup(t)
  config.write.push('src/RATE.js')
  writeFileSync(file, JSON.stringify(config))
  assert.throws(() => loadProject(file), /policy/)
})
test('directory links are refused', (t) => {
  const { temp, project, root } = setup(t)
  symlinkSync(join(root, 'src'), join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  project.read = ['linked/rate.js']
  assert.throws(() => projectWorkspace(project, join(temp, 'run'), randomUUID()), /policy/)
})
test('conflicting edit while model is working stops candidate creation', (t) => {
  const { temp, project, root } = setup(t)
  const id = randomUUID()
  const ws = projectWorkspace(project, join(temp, id), id)
  writeFileSync(join(root, 'src/rate.js'), 'user changed')
  assert.throws(
    () => ws.write('build', { token: id, edits: [{ path: 'src/calculate.js', code: main }] }, id),
    /conflict/
  )
  assert.equal(readFileSync(join(root, 'src/rate.js'), 'utf8'), 'user changed')
  assert.deepEqual(readdirSync(join(temp, id)), ['base'])
})
test('write attempts to read-only files fail before any changes', (t) => {
  const { temp, project } = setup(t)
  const id = randomUUID()
  const ws = projectWorkspace(project, join(temp, id), id)
  assert.throws(
    () =>
      ws.write(
        'build',
        {
          token: id,
          edits: [
            { path: 'src/calculate.js', code: main },
            { path: 'src/rate.js', code: 'bad' }
          ]
        },
        id
      ),
    /invalid_edit/
  )
  assert.deepEqual(readdirSync(join(temp, id)), ['base'])
})
for (const [title, code] of [
  ['loop interrupted', 'export function calculate(){while(true){}}'],
  ['no process bridge', 'export function calculate(){return process.pid}'],
  ['no filesystem access', "import fs from 'node:fs';export function calculate(){return 12}"],
  ['no network bridge', 'export function calculate(){return fetch("http://127.0.0.1/")}'],
  ['syntax failure', 'export function (']
])
  test(title, async (t) => {
    const { temp, project } = setup(t)
    const id = randomUUID()
    const ws = projectWorkspace(project, join(temp, id), id)
    const version = ws.write(
      'build',
      {
        token: id,
        edits: [
          { path: 'src/index.js', code: lib },
          { path: 'src/calculate.js', code }
        ]
      },
      id
    )
    const report = await ws.check(version, new AbortController().signal)
    assert.equal(report.passed, false)
    assert.equal(
      report.reasons[0],
      title === 'loop interrupted'
        ? 'timeout'
        : ['syntax failure', 'no filesystem access'].includes(title)
          ? 'module'
          : 'threw'
    )
  })
for (const [title, body, expected] of [
  ['argument mutation', 'n.pop();return 12', 12],
  ['non-finite result', 'return NaN', null],
  ['promise as empty object', 'return Promise.resolve(1)', {}],
  ['nested undefined', 'return {x:undefined}', {}]
])
  test('reject ' + title, async (t) => {
    const { temp, project } = setup(t)
    Object.assign(project.checks[0], { args: [[1, 2]], expected })
    const id = randomUUID()
    const ws = projectWorkspace(project, join(temp, id), id)
    const version = ws.write(
      'build',
      {
        token: id,
        edits: [
          { path: 'src/index.js', code: lib },
          { path: 'src/calculate.js', code: 'export function calculate(n){' + body + '}' }
        ]
      },
      id
    )
    assert.equal((await ws.check(version, new AbortController().signal)).passed, false)
  })
test('strict TS modules, virtual imports and type errors', async (t) => {
  const { temp, project } = setup(t)
  project.read = []
  project.write = ['src/index.ts', 'src/calculate.ts']
  project.checks[0].file = 'src/index.ts'
  const id = randomUUID()
  const ws = projectWorkspace(project, join(temp, id), id)
  const signal = new AbortController().signal
  const version = ws.write(
    'build',
    {
      token: id,
      edits: [
        { path: 'src/index.ts', code: "export {calculate} from './calculate.ts'" },
        { path: 'src/calculate.ts', code: 'export function calculate(n:number):string{return n*3}' }
      ]
    },
    id
  )
  const failed = await ws.check(version, signal)
  assert.equal(failed.passed, false)
  assert.match(failed.diagnostics.join(' '), /TS2322/)
  const fixed = ws.write(
    'repair',
    {
      token: id,
      edits: [
        {
          path: 'src/calculate.ts',
          code: 'export function calculate(n:number):number{return Math.floor(n*3)}'
        }
      ]
    },
    id
  )
  const report = await ws.check(fixed, signal)
  assert.equal(report.passed, true, JSON.stringify(report))
})
test('review rejection blocks patch release', async (t) => {
  const { temp, project } = setup(t)
  const adapter = inferenceAdapter(
    project,
    catalog,
    generator([], { developer: edits(main), reviewer: { accepted: false, reason: 'missing docs' } })
  )
  const { folder, done } = develop(temp, project, 'demo', { save() {} }, new AbortController(), adapter)
  const run = await done
  assert.equal(run.status, 'needs_review')
  assert.ok(!existsSync(join(folder, 'changes.patch')))
})
test('missing endpoint model prevents completion request', async () => {
  const urls = []
  const server = createServer((req, res) => {
    urls.push(req.url)
    res.end(JSON.stringify({ data: [{ id: 'different' }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await assert.rejects(
      chat(
        'http://127.0.0.1:' + server.address().port + '/v1',
        'fake',
        catalog[0],
        '',
        {},
        new AbortController().signal
      ),
      /catalog/
    )
    assert.deepEqual(urls, ['/v1/models'])
  } finally {
    server.close()
  }
})
test('response from wrong model stops project without writes', async (t) => {
  const { temp, project } = setup(t)
  const adapter = inferenceAdapter(project, catalog, async () => ({ model: 'wrong', content: '{}' }))
  const { done, folder } = develop(temp, project, 'demo', { save() {} }, new AbortController(), adapter)
  assert.equal((await done).status, 'blocked')
  assert.ok(!existsSync(join(folder, 'revision-1')))
})
