import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { desktop } from '../dsh/weave.mjs'

function fixture(t) {
  const root = mkdtempSync(resolve('.weave-smoke-'))
  const models = { a: ['fast', 'large'], b: ['large', 'critic'] }
  const calls = []
  const dispatch = desktop(
    {
      listProviders: () => Object.keys(models).map((id) => ({ id })),
      listModels: (provider) => models[provider].map((id) => ({ id })),
      prepareCall: async (config) => ({
        config,
        async *stream() {
          calls.push(config.model)
          yield {
            type: 'text-delta',
            index: 0,
            text: JSON.stringify({ steps: ['按钮'], actions: ['click:#go'] })
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      })
    },
    { root, currentDirectory: () => root }
  )
  t.after(async () => {
    dispatch.close()
    await wait(200)
    rmSync(root, { recursive: true, force: true })
  })
  return {
    ask: (text, id = 's') => dispatch(id, text),
    models,
    calls,
    root,
    composer: dispatch.composer
  }
}
test('composer resolves ambiguous project entries without a command or model request', async (t) => {
  const { composer, root, calls } = fixture(t)
  for (const name of ['alpha.js', 'beta.js'])
    writeFileSync(resolve(root, name), 'export function greet(){return 1}')
  const agent = { session: { id: 's' } }
  const run = (op, data = {}) => composer('s', agent, { op, ...data }, () => true)
  const { menu } = await run('models')
  const preview = async (entry) =>
    run('preview', {
      mode: 'project',
      entry,
      cwd: root,
      stamp: (await run('state')).stamp,
      task: '调整功能',
      routes: Array(4).fill(menu[0].binding)
    })
  const first = await preview()
  assert.equal(first.error, undefined, first.error)
  assert.match(first.message, /未识别/)
  assert.deepEqual((await run('state')).entries, ['alpha.js', 'beta.js'])
  assert.ok((await preview('+../outside.js')).error)
  await preview('beta.js')
  const state = await run('state')
  assert.equal(state.phase, 'preview', state.detail)
  assert.match(state.detail, /beta\.js/)
  const context = { stamp: state.stamp, cwd: root, base: state.current }
  for (const op of ['apply', 'diff', 'follow', 'confirm', 'download']) {
    assert.ok((await run(op, context)).error)
    assert.ok((await run(op, { ...context, stamp: 'stale' })).error)
  }
  assert.equal((await run('state')).phase, 'preview')
  assert.equal(calls.length, 0)
})
test('comparison preserves requested order, flags unreported usage and omits user data', async (t) => {
  const { ask, root, calls } = fixture(t)
  for (const key of ['11111111', '22222222']) {
    const id = key + '-aaaa-4444-8888-000000000000'
    mkdirSync(resolve(root, id))
    const event = {
      stage: 'build',
      target: { platform: 'dsh-api', provider: 'example', model: 'one' },
      confirmed: 'one',
      state: 'completed',
      ms: 420,
      session: 'DO_NOT_PRINT'
    }
    if (key === '11111111') Object.assign(event, { requests: 1, usage: { input: 17, output: 42 } })
    writeFileSync(
      resolve(root, id, 'report.json'),
      JSON.stringify({
        id,
        project: 'web-app',
        started: Number(key),
        status: 'passed',
        spec: { task: 'DO_NOT_PRINT' },
        events: [event]
      })
    )
  }
  const result = await ask('对比 11111111 22222222')
  assert.match(result, /A · 11111111[\s\S]*17 入 \/ 42 出[\s\S]*B · 22222222[\s\S]*用量未知/)
  assert.match(result, /需求文字一致/)
  assert.doesNotMatch(result, /DO_NOT_PRINT/)
  assert.match(await ask('对比 11111111 33333333'), /缺失/)
  assert.deepEqual(calls, [])
})
test('named assignments preserve menu numbering, original ids and template identity', async (t) => {
  const { ask, models, calls } = fixture(t)
  await ask('模型')
  const matches = await ask('模型 large')
  assert.match(matches, /2  a \/ large\n3  b \/ large/)
  assert.doesNotMatch(matches, /a \/ fast/)
  assert.match(await ask('分工 规划=1 编程=3 返工=2 审查=4'), /编程 · b \/ large/)
  assert.match(await ask('分工 编程=1 审查=999'), /未改变/)
  assert.match(await ask('分工 编程=1 编程=2'), /未改变/)
  assert.match(await ask('路由'), /编程 · b \/ large · 目录匹配/)
  assert.match(await ask('保存模板 双平台'), /已保存/)
  models.b.reverse()
  assert.match(await ask('使用模板 双平台', 'other'), /编程 · b \/ large/)
  assert.match(await ask('分工 审查=1'), /审查 · a \/ fast/)
  assert.match(await ask('查看模板 双平台'), /审查 · b \/ critic · 目录匹配/)
  assert.match(await ask('路由'), /审查 · a \/ fast/)
  assert.match(await ask('路由', 'other'), /审查 · b \/ critic/)
  models.b.shift()
  assert.match(await ask('查看模板 双平台'), /审查 · b \/ critic · 模型缺失/)
  assert.match(await ask('路由'), /审查 · a \/ fast/)
  assert.deepEqual(calls, [])
})
test('missing downstream routes block start and approval without fallback or new generation', async (t) => {
  const { ask, models, calls } = fixture(t)
  await ask('模型')
  await ask('选模型 1 2 3 4')
  assert.match(await ask('新建网页 测试按钮'), /开始/)
  models.b.pop()
  assert.match(await ask('开始'), /审查 · b \/ critic · 模型缺失/)
  assert.deepEqual(calls, [])
  await ask('分工 审查=1')
  assert.match(await ask('路由'), /审查 · b \/ critic · 模型缺失/)
  models.b.push('critic')
  assert.match(await ask('开始'), /等待批准/)
  models.a.push('large')
  assert.match(await ask('批准'), /编程 · a \/ large · 模型重复/)
  assert.deepEqual(calls, ['fast'])
  assert.match(await ask('拒绝'), /已拒绝/)
})
test('disabled repair is not required for planning or counted in output limit', async (t) => {
  const { ask, models } = fixture(t)
  await ask('模型')
  await ask('选模型 1 1 3 1')
  await ask('limits 1024 2048 0 512')
  delete models.b
  assert.match(await ask('路由'), /返工 · 本次不启用[\s\S]+3584 Token/)
  await ask('新建网页 测试按钮')
  assert.match(await ask('开始'), /等待批准/)
  await ask('拒绝')
})
