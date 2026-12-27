import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../dsh/weave.mjs'
import { resolve } from 'node:path'

test('native DSH commands share a session without mutating DSH model or directory', async () => {
  const commands = new Map()
  let remote = false,
    model = 'alpha'
  const ctx = {
    commands: { register: (d) => commands.set(d.name, d), find: (_, name) => commands.get(name) },
    workingDirectory: {
      host: () => (remote ? { id: 'other' } : undefined),
      get: () => resolve('examples/fusion')
    },
    llm: { listProviders: () => [{ id: 'custom' }], listModels: () => [{ id: 'alpha' }] }
  }
  apply(ctx, { root: resolve('.agentweave') })
  const ask = async (input, id = 's', command = 'aw') =>
    (
      await commands
        .get(command)
        .handler({
          agent: { session: { id }, model: { current: () => ({ provider: 'custom', model }) } },
          rawInput: input
        })
    ).text
  assert.equal(commands.get('aw').recordInput, false)
  assert.match(await ask('当前配置'), /未选择/)
  assert.match(await ask('当前模型'), /四个阶段/)
  assert.match(await ask('', 's', 'weave'), /custom \/ alpha/)
  assert.doesNotMatch(await ask('', 'other'), /custom \/ alpha/)
  assert.match(await ask('当前网页'), /尚未发送源码/)
  assert.match(await ask('当前工程'), /app.js/)
  remote = true
  assert.match(await ask('当前工程'), /远程/)
  assert.match(await ask('用当前模型 当前工程 修改函数'), /远程/)
  model = 'missing'
  assert.match(await ask('当前模型'), /已清空/)
  assert.match(await ask('用当前模型 新建网页 制作计数器'), /已清空/)
  assert.doesNotMatch(await ask(''), /custom \/ alpha/)
})
test('weave does not override an existing DSH shortcut', () => {
  const registered = []
  apply(
    { commands: { register: (d) => registered.push(d.name), find: () => ({ name: 'aw' }) } },
    { root: resolve('.agentweave') }
  )
  assert.deepEqual(registered, ['weave'])
})
