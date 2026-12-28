import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { desktop } from '../dsh/weave.mjs'

function fixture(t, reply, submitNative) {
  const root = mkdtempSync(resolve('.weave-smoke-'))
  const models = { a: ['fast', 'large'], b: ['large', 'critic'] }
  const calls = []
  const dispatch = desktop(
    {
      listProviders: () => Object.keys(models).map((id) => ({ id })),
      listModels: (provider) => models[provider].map((id) => ({ id })),
      resolveCallConfig: (config) => config,
      prepareCall: async (config) => ({
        config,
        async *stream() {
          calls.push(config.model)
          yield {
            type: 'text-delta',
            index: 0,
            text: JSON.stringify(reply ?? { steps: ['按钮'], actions: ['click:#go'] })
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      })
    },
    { root, currentDirectory: () => root, submitNative }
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
test('native approval fails closed on missing or unconfirmed coding model', async (t) => {
  let current = { provider: 'a', model: 'large' },
    ignore = true
  const sent = []
  const events = []
  const { composer, root, models, calls } = fixture(
    t,
    { steps: ['inspect'], checks: ['verify'] },
    async (id, text, rpcId) => {
      sent.push(current)
      events.push(
        { type: 'turn/start', data: { turn: 1 } },
        { type: 'user/message', data: { source: { kind: 'user', rpcId } } },
        {
          type: 'assistant/message',
          data: {
            turn: 1,
            message: {
              source: { provider: 'a', model: 'large' },
              content: [{ type: 'text', text: 'completed' }]
            }
          }
        },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
      )
      return { accepted: true }
    }
  )
  const agent = {
    session: {
      id: 's',
      get seq() {
        return events.length
      },
      readEvents: async (start, end) => events.slice(start, end)
    },
    status: 'idle',
    model: {
      select: (v) => {
        if (!ignore) current = v
      },
      current: () => current
    }
  }
  const call = (op, data = {}) => composer('s', agent, { op, cwd: root, ...data }, () => true)
  const step = async (op, data = {}) => call(op, { stamp: (await call('state')).stamp, ...data })
  const routes = [
    JSON.stringify(['a', 'fast']),
    JSON.stringify(['b', 'large']),
    JSON.stringify(['a', 'large']),
    JSON.stringify(['b', 'critic'])
  ]
  await step('preview', { mode: 'native', task: '检查工程', routes })
  await step('start')
  assert.equal(current.provider, 'a')
  assert.ok((await step('approve')).error)
  ignore = false
  models.b = ['critic']
  assert.ok((await step('approve')).error)
  assert.equal(sent.length, 0)
  models.b.push('large')
  await step('approve')
  assert.deepEqual(sent, [{ provider: 'b', model: 'large' }])
  await wait(10)
  assert.equal((await call('state')).status, '编程中止')
  assert.deepEqual(calls, ['fast'])
})
test('document approval is revision-bound and cannot overwrite or escape the project', async (t) => {
  const response = { name: 'hello.txt', content: '你好！' }
  const { root, calls, composer } = fixture(t, response)
  const log = []
  const agent = { session: { id: 's', append: (type, data) => log.push({ type, data }) } }
  const call = (op, extra = {}) => composer('s', agent, { op, cwd: root, ...extra }, () => true)
  const step = async (op, extra = {}) => call(op, { stamp: (await call('state')).stamp, ...extra })
  const { menu } = await call('models')
  const task = { mode: 'project', task: '新建 .txt 文件', routes: Array(4).fill(menu[0].binding) }
  const file = resolve(root, 'hello.txt')
  await step('preview', task)
  assert.equal(calls.length, 0)
  const preview = await call('state')
  await step('start')
  assert.equal((await call('state')).phase, 'approval')
  assert.equal(existsSync(file), false)
  assert.ok((await call('approve', { stamp: preview.stamp })).error)
  writeFileSync(file, 'original')
  await step('approve')
  assert.equal(readFileSync(file, 'utf8'), 'original')
  assert.match((await call('state')).detail, /未覆盖/)
  assert.equal((await call('state')).filename, 'hello-2.txt')
  await step('rename', { filename: '会议纪要.txt' })
  assert.equal((await call('state')).filename, '会议纪要.txt')
  const beforeEdit = await call('state')
  await step('revise', { value: '本周记录' })
  assert.ok((await call('approve', { stamp: beforeEdit.stamp })).error)
  await step('approve')
  assert.equal(readFileSync(resolve(root, '会议纪要.txt'), 'utf8'), '本周记录')
  assert.equal(calls.length, 1)
  await step('preview', { ...task, task: '创建一份名为“项目排期.txt”的文件' })
  await step('start')
  assert.equal((await call('state')).filename, '项目排期.txt')
  await step('cancel')
  response.name = '../outside.txt'
  await step('preview', task)
  await step('start')
  assert.equal((await call('state')).status, '未写入')
  assert.ok(log.some((e) => e.type === 'command/done'))
  assert.doesNotMatch(JSON.stringify(log), /你好！/)
})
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
