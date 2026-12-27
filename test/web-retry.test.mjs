import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { desktop } from '../dsh/weave.mjs'
import { setTimeout as wait } from 'node:timers/promises'

test('blocked web planning can be previewed in Chinese and retried without replaying invalid actions', async (t) => {
  const root = mkdtempSync(resolve('.weave-smoke-'))
  const id = randomUUID()
  const key = id.slice(0, 8)
  const target = {
    provider: 'fixture',
    model: 'test-model',
    platform: 'dsh-api',
    binding: '["fixture","test-model"]'
  }
  const task = '做一个数字合并小游戏，支持键盘、触屏、撤销和重新开始'
  const report = {
    id,
    project: 'web-app',
    started: Date.now(),
    status: 'blocked',
    events: [{ stage: 'plan', state: 'blocked', errorCode: 'invalid_checks' }],
    spec: {
      task,
      routes: Object.fromEntries(['plan', 'build', 'repair', 'review'].map((s) => [s, target]))
    }
  }
  mkdirSync(join(root, id))
  const file = join(root, id, 'report.json')
  writeFileSync(file, JSON.stringify(report))
  let available = false
  const calls = []
  const service = {
    listProviders: () => [{ id: target.provider }],
    listModels: () => (available ? [{ id: target.model }] : []),
    prepareCall: async (config) => ({
      config,
      async *stream(options) {
        calls.push({ config, system: options.system })
        yield {
          type: 'text-delta',
          text: JSON.stringify({ steps: ['实现棋盘和撤销'], actions: ['向左滑动', 'Ctrl+Z'] }),
          index: 0
        }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    })
  }
  const cmd = desktop(service, { root })
  t.after(async () => {
    cmd.close()
    await wait(300)
    rmSync(root, { recursive: true, force: true })
  })
  const ask = (text) => cmd('session', text)
  assert.match(await ask(key), /重新预览/)
  assert.match(await ask('重试 ' + key), /不可用/)
  available = true
  const preview = await ask('重试 ' + key)
  assert.ok(preview.includes(task))
  assert.match(preview, /键盘验收/)
  assert.match(preview, /\/aw 开始/)
  assert.equal(calls.length, 0)
  assert.match(await cmd('someone-else', '开始'), /没有可操作/)
  assert.match(await ask('开始 0000000g'), /进度/)
  assert.equal(calls.length, 0)
  const plan = await ask('开始')
  assert.match(plan, /ArrowLeft → ArrowDown/)
  assert.doesNotMatch(plan, /Ctrl\+Z|invalid_checks/)
  assert.match(plan, /\/aw 批准/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].config.model, target.model)
  assert.doesNotMatch(calls[0].system, /"actions"/)
  assert.match(await ask('拒绝'), /已拒绝/)
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify(report))
  assert.equal(calls.length, 1)
})
