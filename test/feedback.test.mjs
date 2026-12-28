import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  writeFileSync,
  mkdirSync,
  realpathSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  existsSync
} from 'node:fs'
import { startWork, continueWork, reviewAgain, fixRegression } from '../src/feedback.ts'
import { planChecks } from '../src/project.ts'
import { develop, verifiedPatch } from '../src/development.ts'
import { deliver, retestCurrent } from '../src/delivery.ts'
test('current disk replay reports drift and regression without changing a reviewed artifact', async (t) => {
  const { root, p, dir } = fixture(t)
  const previous = await run(root, p, first).done
  const patch = verifiedPatch(root, previous)
  const observe = () => retestCurrent(previous, p, new AbortController().signal)
  const fix = () => fixRegression(previous, p, dir, new AbortController().signal)
  const before = await observe()
  assert.deepEqual(before.missing, ['index.js'])
  assert.equal(before.result.passed, false)
  await assert.rejects(fix(), /not_applied/)
  await deliver(root, previous, p, true)
  const applied = await observe()
  assert.ok(applied.same && applied.result.passed)
  writeFileSync(join(dir, 'index.js'), 'export const double=n=>n+n')
  const equivalent = await observe()
  assert.ok(!equivalent.same && equivalent.result.passed)
  await assert.rejects(fix(), /no_regression/)
  writeFileSync(join(dir, 'index.js'), 'export const double=n=>n')
  const regression = await observe()
  assert.deepEqual(regression.result.failures, ['example 2'])
  assert.deepEqual(regression.result.reasons, ['mismatch'])
  await assert.rejects(
    fixRegression(previous, p, root, new AbortController().signal),
    /different_project/
  )
  const repair = await fix()
  assert.equal(repair.interactive.base, regression.result.version)
  assert.equal(repair.interactive.seed, undefined)
  assert.deepEqual(verifiedPatch(root, previous), patch)
  await assert.rejects(
    retestCurrent(previous, { ...p, checks: [] }, new AbortController().signal),
    /scope_changed/
  )
})
import { includeImports } from '../src/dependencies.ts'
import { discover } from '../src/discovery.ts'
import { projectMap } from '../src/module-index.ts'
test('TS map and automatic read-only dependencies follow the same manifest', async (t) => {
  const { dir } = fixture(t)
  mkdirSync(join(dir, 'helpers'))
  writeFileSync(join(dir, 'api.ts'), "export {cost} from './helpers'")
  writeFileSync(join(dir, 'helpers/index.ts'), "export {cost} from '../base.js'")
  writeFileSync(join(dir, 'base.ts'), 'export const cost=(x:number)=>x*2')
  const { files } = await openFolder(dir)
  const p = startWork({ root: dir, write: ['api.ts'], read: [], create: [], task: '完善 cost' })
  assert.deepEqual((await includeImports(p, files)).read, ['helpers/index.ts', 'base.ts'])
  const map = await projectMap(dir, files, 'helpers', 1)
  assert.deepEqual(map.rows[0].imports, [files.indexOf('base.ts') + 1])
  assert.deepEqual(map.rows[0].usedBy, [files.indexOf('api.ts') + 1])
})
test('module map links imports, ranks Chinese comments and never sends source', async (t) => {
  const { dir } = fixture(t)
  writeFileSync(
    join(dir, 'billing.js'),
    "import {one} from './math.js'\n/** 退款金额 PRIVATE_NOTE */\nexport function refundTotal(){return one}"
  )
  writeFileSync(join(dir, 'index.js'), "export {refundTotal as alias} from './billing.js'")
  const { files } = await openFolder(dir)
  const map = await projectMap(dir, files, '', 1)
  const hit = map.rows.find((r) => r.file === 'billing.js')
  assert.deepEqual(hit.imports, [files.indexOf('math.js') + 1])
  assert.deepEqual(hit.usedBy, [files.indexOf('index.js') + 1])
  assert.deepEqual(hit.names, ['refundTotal'])
  assert.doesNotMatch(JSON.stringify(map), /PRIVATE_NOTE|return one/)
  assert.equal((await projectMap(dir, files, '退款', 1)).total, 1)
  const result = await discover({ root: dir, listed: files, limited: false, task: '修改退款金额的计算' })
  assert.deepEqual(result.options, ['billing.js'])
  assert.equal(result.write, undefined)
})
test('local entry matching prefers named files, handles collisions and skips guesses', async (t) => {
  const { dir } = fixture(t)
  mkdirSync(join(dir, 'lib'))
  writeFileSync(join(dir, 'lib/math.js'), 'export function total(){return 1}')
  writeFileSync(
    join(dir, 'calc.js'),
    "export {total} from './lib/math.js'; // export function ignored(){}"
  )
  const { files } = await openFolder(dir)
  const ask = (task) => discover({ root: dir, task, listed: files, limited: false })
  assert.deepEqual((await ask('为 one 增加功能，新建 lib/cost.js')).write, ['math.js'])
  assert.deepEqual((await ask('为 one 增加功能，新建 lib/cost.js')).create, ['lib/cost.js'])
  assert.deepEqual((await ask('调整 math.js')).options.sort(), ['lib/math.js', 'math.js'])
  assert.deepEqual((await ask('调整 total')).options.sort(), ['calc.js', 'lib/math.js'])
  assert.deepEqual((await ask('修改 calc.js 的 total')).write, ['calc.js'])
  assert.match((await ask('补全 ignored')).reason, /入口/)
  assert.match((await ask('新建 calc.js')).reason, /已存在/)
  assert.match((await ask('修改 lost.js')).reason, /未找到/)
})
import { inferenceAdapter } from '../src/inference.ts'
import { openFolder, desktop, query, parseExample } from '../dsh/weave.mjs'
test('acceptance parser respects arrows inside JSON strings and rejects non-finite numbers', () => {
  assert.deepEqual(parseExample('["a=>b"] => {"value":"=>"}'), {
    args: ['a=>b'],
    expected: { value: '=>' }
  })
  for (const s of ['[1e999] => true', '{} => 1', '[] => [1e999]', '[]=>1=>2'])
    assert.throws(() => parseExample(s))
})
const item = (n, expected) => ({
  name: 'example ' + n,
  file: 'index.js',
  fn: 'double',
  args: [n],
  expected
})
const first = [item(2, 4), item(0, 0)],
  next = [item(-1, 0), item(-2, 0)]
const target = { platform: 'fixture', binding: 'demo', provider: 'demo', model: 'demo' }
test('workspaces restore exact routes and directory without model requests or implicit approvals', async (t) => {
  const { dir, root } = fixture(t)
  let models = ['a', 'b']
  const service = {
    listProviders: () => [{ id: 'local' }],
    listModels: async () => models.map((id) => ({ id }))
  }
  const cmd = desktop(service, { root })
  assert.match(await cmd('a', ''), /尚未选择工程/)
  await cmd('a', 'models')
  await cmd('a', 'use 1 2 1 2')
  await cmd('a', 'open ' + dir)
  assert.match(await cmd('a', 'save 示例'), /已保存/)
  assert.match(await cmd('a', 'save 示例'), /同名/)
  assert.match(await cmd('a', 'save ../bad'), /名称限/)
  const next = desktop(service, { root })
  models.reverse()
  assert.match(await next('b', 'spaces'), /load 示例/)
  assert.match(await next('b', 'load 示例'), /规划 · local \/ a[\s\S]*审查 · local \/ b/)
  assert.match(await next('b', 'files'), /math.js/)
  assert.match(await next('b', '继续 增加减法'), /没有可继续/)
  models = ['a']
  assert.match(await next('b', 'load 示例'), /未加载/)
  assert.match(await next('b', 'files'), /请先/)
  assert.match(await next('b', 'use'), /请先/)
  assert.match(await next('b', 'forget 示例'), /已删除/)
  assert.ok(existsSync(join(dir, 'math.js')))
})
test('TypeScript entry discovery, automatic readonly imports, compact repair and verified delivery', async (t) => {
  const { dir, root } = fixture(t)
  writeFileSync(
    join(dir, 'prices.service.ts'),
    "import {rate} from './rules.ts'\nexport function price(n:number):number{return n*rate}\n"
  )
  writeFileSync(join(dir, 'rules.ts'), 'export const rate = 2')
  const folder = await openFolder(dir)
  const task = '保留 price，新增 gross 返回两倍加一，并在新模块中导出'
  const found = await discover({ ...folder, listed: folder.files, task })
  assert.deepEqual(found.write, ['prices.service.ts'])
  const p = await includeImports(
    startWork({ root: dir, write: found.write, create: ['api.ts'], read: [], task }),
    folder.files
  )
  assert.deepEqual(p.read, ['rules.ts'])
  p.spec.routes = Object.fromEntries(
    ['plan', 'build', 'repair', 'review'].map((stage) => [stage, target])
  )
  p.spec.editMode = 'edits'
  const calls = []
  const adapter = inferenceAdapter(p, [target], async (_, prompt, schema, signal, stage) => {
    calls.push(stage)
    if (stage === 'repair') assert.match(prompt, /TS2322/)
    const packet = JSON.parse(prompt.split('\n').at(-1))
    if (stage !== 'plan') {
      assert.equal(packet.authorization, 'user')
      assert.deepEqual(packet.checks, ['旧接口', '用户确认的新接口'])
      assert.deepEqual(packet.plan, ['增加 gross', '重新导出'])
      assert.ok(prompt.includes('"name":"用户确认的新接口"'))
    }
    const out = {
      plan: {
        steps: ['增加 gross', '重新导出'],
        checks: [
          { name: '旧接口', file: 'prices.service.ts', fn: 'price', args: [3], expected: 6 },
          { name: '新接口', file: 'api.ts', fn: 'gross', args: [4], expected: 9 }
        ]
      },
      build: {
        edits: [
          {
            path: 'prices.service.ts',
            find: 'return n*rate}',
            replace: 'return n*rate}\nexport function gross(n:number):number{return "wrong"}'
          },
          { path: 'api.ts', find: '', replace: "export {gross} from './prices.service.ts'" }
        ]
      },
      repair: {
        edits: [{ path: 'prices.service.ts', find: 'return "wrong"', replace: 'return price(n)+1' }]
      },
      review: { accepted: true, reason: 'ok' }
    }[stage]
    return { model: 'demo', content: JSON.stringify(out) }
  })
  const run = await develop(
    root,
    p,
    'work-ts.json',
    {
      save() {},
      approve: async () => {
        p.checks[1] = { ...p.checks[1], name: '用户确认的新接口' }
        return true
      }
    },
    new AbortController(),
    adapter
  ).done
  assert.deepEqual(calls, ['plan', 'build', 'repair', 'review'])
  assert.equal(run.status, 'passed')
  assert.ok((await deliver(root, run, p, true)).applied)
  assert.ok((await retestCurrent(run, p, new AbortController().signal)).result.passed)
  assert.equal(readFileSync(join(dir, 'rules.ts'), 'utf8'), 'export const rate = 2')
})
test('DSH folder search preserves stable indices past 100 files and accepts dotted paths', async (t) => {
  const { root, dir } = fixture(t)
  for (let n = 0; n < 125; n++)
    writeFileSync(join(dir, 'price.' + String(n).padStart(3, '0') + '.js'), '')
  for (const name of ['model.d.ts', 'a..b.js', '.env.js']) writeFileSync(join(dir, name), '')
  const cmd = desktop(null, { root })
  assert.match(await cmd('x', 'open ' + dir), /126 个文件/)
  assert.match(await cmd('x', 'files price #4'), /126  price.124.js/)
  assert.match(await cmd('x', 'files PRICE.124'), /126  price.124.js/)
  assert.match(await cmd('x', 'scope 126 @math.js'), /可改 price.124.js/)
  assert.match(await cmd('x', 'scope price.124.js @1'), /只读 math.js/)
  assert.match(await cmd('x', 'scope 126 @price.124.js'), /范围无效/)
  assert.match(await cmd('x', 'do ../no.js -- hello'), /示例/)
  assert.match(await cmd('x', 'do 126 auto -- hello'), /选择模型/)
  assert.match(await cmd('y', 'files'), /请先/)
})
test('DSH presets bind exact provider and model ids across sessions despite directory reordering', async (t) => {
  const { root } = fixture(t)
  let providers = ['alpha', 'beta']
  const service = {
    listProviders: async () => providers.map((id) => ({ id })),
    listModels: async () => [{ id: 'same-name' }]
  }
  const cmd = desktop(service, { root })
  await cmd('a', 'models')
  await cmd('a', 'use 1')
  assert.match(await cmd('a', 'stage 审查 2'), /审查 · beta/)
  assert.match(await cmd('a', 'preset save ../escape'), /示例/)
  assert.match(await cmd('a', 'preset save 日常'), /已保存/)
  assert.match(await cmd('a', 'preset save 日常'), /已存在/)
  providers.reverse()
  const next = desktop(service, { root })
  assert.match(await next('b', 'preset'), /日常/)
  assert.match(await next('b', 'preset load 日常'), /规划 · alpha[\s\S]+审查 · beta/)
  providers = ['alpha']
  assert.match(await next('b', 'preset load 日常'), /不可用 审查/)
  assert.match(await next('b', 'use'), /请先/)
  assert.match(await next('b', 'preset remove 日常'), /已删除/)
})
test('delivery refuses changed contracts, overlapping writes and cancellation', async (t) => {
  const { root, p, dir } = fixture(t)
  const passed = await run(root, p, first).done
  await assert.rejects(deliver(root, passed, { ...p, checks: first.slice(1) }, true), /scope_changed/)
  const aborted = AbortSignal.abort()
  await assert.rejects(deliver(root, passed, p, true, aborted))
  assert.equal(existsSync(join(root, 'delivery.lock')), false)
  const pending = deliver(root, passed, p, true)
  await assert.rejects(deliver(root, passed, p, true), /writer_busy/)
  assert.equal((await pending).applied, true)
  assert.match(readFileSync(join(dir, 'index.js'), 'utf8'), /double/)
})
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'weave-work-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'source')
  mkdirSync(dir)
  writeFileSync(join(dir, 'math.js'), 'export const one=1')
  writeFileSync(join(dir, '.env'), 'hidden')
  mkdirSync(join(dir, 'node_modules'))
  writeFileSync(join(dir, 'node_modules', 'never.js'), 'private')
  const input = {
    root: dir,
    write: ['math.js'],
    read: [],
    create: ['index.js'],
    task: 'Implement double'
  }
  const p = startWork(input)
  p.spec.routes = Object.fromEntries(['plan', 'build', 'repair', 'review'].map((s) => [s, target]))
  return { root, p, dir, input }
}
test('auto scope traverses relative module cycles, not comments, hidden paths or external imports', async (t) => {
  const { dir, input } = fixture(t)
  const set = (code) => writeFileSync(join(dir, 'math.js'), code)
  mkdirSync(join(dir, 'lib'))
  set("export {sum} from './lib/base.js'; // import './private.js'")
  writeFileSync(join(dir, 'lib/base.js'), "import '../math.js'; import './add.js'")
  writeFileSync(join(dir, 'lib/add.js'), 'export const sum=(a,b)=>a+b')
  const listed = (await openFolder(dir)).files
  const project = startWork(input)
  const expanded = await includeImports(project, listed)
  assert.deepEqual(expanded.read, ['lib/base.js', 'lib/add.js'])
  assert.deepEqual(expanded.write, project.write)
  await assert.rejects(includeImports(project, ['math.js']), /unknown_import/)
  set("import 'node:fs'")
  await assert.rejects(includeImports(project, listed), /source_changed/)
  await assert.rejects(includeImports(startWork(input), listed), /external_import/)
  set("import '../private.js'")
  await assert.rejects(includeImports(startWork(input), listed), /unknown_import/)
})
function run(root, p, checks, approve = true, accepted = true) {
  const calls = []
  const code = checks === first ? 'n*2' : 'Math.max(n*2,0)'
  const adapter = inferenceAdapter(p, [target], async (_, prompt, schema, signal, stage) => {
    calls.push({ stage, prompt })
    const responses = {
      plan: { steps: ['keep one', 'add double'], checks },
      build: {
        'math.js': 'export const one=1;export const double=n=>' + code,
        'index.js': "export {double} from './math.js'"
      },
      review: { accepted, reason: accepted ? 'ok' : 'negative inputs need a lower bound' }
    }
    return {
      model: 'demo',
      content: JSON.stringify(responses[stage]),
      inputTokens: 15,
      outputTokens: 10
    }
  })
  return {
    ...develop(
      root,
      p,
      'work-demo.json',
      { save() {}, approve: async () => approve },
      new AbortController(),
      adapter
    ),
    calls
  }
}
test('respond to review without applying an unapproved candidate', async (t) => {
  const { root, p, dir } = fixture(t)
  const rejected = await run(root, p, first, true, false).done
  assert.equal(rejected.status, 'needs_review')
  assert.throws(() => reviewAgain(root, rejected, p), /review_unavailable/)
  assert.throws(() => verifiedPatch(root, rejected))
  const revised = continueWork(root, rejected, p, 'use zero for negative inputs')
  const done = await run(root, revised, next).done
  assert.equal(done.status, 'passed')
  assert.match(verifiedPatch(root, done).toString(), /new file mode/)
  assert.equal(existsSync(join(dir, 'index.js')), false)
})
test('interrupted review rechecks the verified snapshot and calls only one reviewer', async (t) => {
  const { root, p, dir } = fixture(t)
  const failed = await run(root, p, first, true, 'invalid').done
  assert.equal(failed.status, 'blocked')
  assert.deepEqual(failed.events.at(-1).usage, { input: 15, output: 10 })
  assert.equal(failed.events.at(-1).requests, 1)
  assert.throws(() => reviewAgain(root, failed, { ...p, checks: [] }), /scope_changed/)
  const retry = reviewAgain(root, failed, p)
  const { done, calls } = run(root, retry, first, false)
  const finished = await done
  assert.equal(finished.status, 'passed')
  assert.equal(finished.parent, failed.id)
  const packet = JSON.parse(calls[0].prompt.split('\n').at(-1))
  assert.equal(packet.authorization, 'review-only')
  assert.equal(packet.plan, null)
  assert.equal(packet.tests[0].outcome, 'passed')
  assert.deepEqual(
    calls.map((c) => c.stage),
    ['review']
  )
  assert.deepEqual(
    finished.events.map((e) => e.stage),
    ['restore', 'check', 'review']
  )
  assert.ok(verifiedPatch(root, finished).length)
  assert.throws(() => reviewAgain(root, finished, p), /review_unavailable/)
  writeFileSync(join(dir, 'math.js'), 'different')
  assert.throws(() => reviewAgain(root, failed, p), /source_changed/)
})
test('extensions preserve reviewed modules, enforce the project root and only add explicit files', async (t) => {
  const { root, p, dir } = fixture(t)
  const previous = await run(root, p, first).done
  writeFileSync(join(dir, 'limits.js'), 'export const cap=10')
  const extra = { root: dir, read: ['limits.js'], write: [], create: ['added.js'] }
  const revised = continueWork(root, previous, p, 'also export triple', extra)
  assert.deepEqual(revised.read, ['limits.js'])
  assert.deepEqual(revised.write, [...p.write, 'added.js'])
  assert.equal(revised.checks.length, first.length)
  assert.match(revised.interactive.seed['math.js'], /n\*2/)
  assert.match(revised.interactive.seed['limits.js'], /cap=10/)
  assert.equal(revised.interactive.seed['added.js'], undefined)
  for (const invalid of [
    { root },
    { create: ['math.js'] },
    { write: ['missing.js'] },
    { read: ['../bad.js'] },
    { create: ['x.ts'] }
  ])
    assert.throws(() => continueWork(root, previous, p, 'expand', { ...extra, ...invalid }))
})
test('feedback after applying the previous patch emits only incremental edits', async (t) => {
  const { root, p, dir } = fixture(t)
  const previous = await run(root, p, first).done
  writeFileSync(join(dir, 'math.js'), 'export const one=1;export const double=n=>n*2')
  writeFileSync(join(dir, 'index.js'), "export {double} from './math.js'")
  const revised = continueWork(root, previous, p, 'clamp negative values')
  const done = await run(root, revised, next).done
  const patch = verifiedPatch(root, done).toString()
  assert.match(patch, /Math.max/)
  assert.doesNotMatch(patch, /index.js|new file mode/)
})
test('scope discovery filters ignored entries, rejects invalid file IDs and cross-session selection', async (t) => {
  const { root, dir, input } = fixture(t)
  assert.deepEqual((await openFolder(dir)).files, ['math.js'])
  const cmd = desktop(null, { root })
  assert.match(await cmd('a', 'open ' + dir), /math.js/)
  assert.match(await cmd('b', 'scope 1'), /open/)
  for (const bad of ['@1', '1 1', '1 @1', '1 +evil.ts', '1 +../foo.js', '2', '+math.js'])
    assert.match(await cmd('a', 'scope ' + bad), /范围无效/)
  assert.match(await cmd('a', 'scope 1 +index.js'), /index.js/)
  assert.throws(() => startWork({ ...input, create: ['math.js'], write: [] }), /scope_changed/)
  assert.throws(() => startWork({ ...input, write: ['lost.js'] }), /scope_changed/)
})
test('planner cannot escape the scope, duplicate or remove tests, or execute instructions', (t) => {
  const { p } = fixture(t)
  for (const checks of [
    [],
    first.slice(0, 1),
    [first[0], first[0]],
    [first[0], { ...first[1], file: '../escape.js' }],
    [first[0], { ...first[1], fn: 'x();eval()' }]
  ])
    assert.throws(() => planChecks(p, checks))
  assert.equal(p.checks.length, 0)
})
test('invalid proposals and user rejection stop before implementation', async (t) => {
  for (const checks of [[], first]) {
    const { root, p } = fixture(t)
    const { done, calls, folder } = run(root, p, checks, false)
    assert.equal((await done).status, checks.length ? 'rejected' : 'blocked')
    assert.deepEqual(
      calls.map((c) => c.stage),
      ['plan']
    )
    assert.equal(existsSync(join(folder, 'changes.patch')), false)
  }
})
test('feedback retains prior tests and verified candidate, cumulative patch and independent source baseline', async (t) => {
  const { root, p, dir } = fixture(t)
  const a = await run(root, p, first).done
  assert.equal(a.status, 'passed')
  const patch = verifiedPatch(root, a)
  assert.throws(
    () => continueWork(root, a, { ...p, checks: p.checks.slice(1) }, 'remove test'),
    /scope_changed/
  )
  assert.throws(() => continueWork(root, a, { ...p, root }, 'change folder'), /scope_changed/)
  const follow = continueWork(root, a, p, 'clamp below zero')
  assert.throws(() => planChecks(follow, first), /duplicate_case/)
  const b = run(root, follow, next)
  const result = await b.done
  assert.equal(result.parent, a.id)
  const lineage = await query(root, 'history ' + result.id.slice(0, 8))
  assert.ok(lineage.includes(a.id.slice(0, 8)) && lineage.includes(result.id.slice(0, 8)))
  const delta = await query(root, 'delta ' + result.id.slice(0, 8))
  assert.match(delta, /Math.max/)
  assert.doesNotMatch(delta, /new file mode/)
  writeFileSync(join(b.folder, 'feedback.diff'), 'invalid')
  assert.match(await query(root, 'delta ' + result.id.slice(0, 8)), /不匹配/)
  assert.equal(result.status, 'passed')
  assert.equal(result.events.at(-2).report.count, 4)
  assert.ok(b.calls[0].prompt.includes('n*2'))
  assert.match(verifiedPatch(root, result).toString(), /new file mode/)
  assert.deepEqual(verifiedPatch(root, a), patch)
  assert.equal(readFileSync(join(dir, 'math.js'), 'utf8'), 'export const one=1')
  assert.equal(existsSync(join(dir, 'index.js')), false)
  assert.match(await query(root, 'diff ' + result.id.slice(0, 8)), /Math.max/)
  writeFileSync(join(b.folder, 'changes.patch'), 'invalid')
  assert.doesNotMatch(await query(root, 'diff ' + result.id.slice(0, 8)), /Math.max/)
  writeFileSync(join(dir, 'math.js'), 'outside edit')
  assert.throws(() => continueWork(root, a, p, 'again'), /source_changed/)
})
