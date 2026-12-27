import test from 'node:test'
import assert from 'node:assert/strict'
import { generate, desktop } from '../dsh/weave.mjs'
const route = { provider: 'team', model: 'chosen', binding: JSON.stringify(['team', 'chosen']) }
const input = { prompt: 'implement', schema: { type: 'object' } }
const signal = new AbortController().signal
function service(events, changes = {}) {
  return {
    listProviders: () => [{ id: 'team' }],
    listModels: async () => [{ id: 'chosen' }],
    async prepareCall(config) {
      return {
        config,
        async *stream(options) {
          assert.equal(options.model, 'chosen')
          assert.equal(options.provider, 'team')
          assert.equal(options.sessionId, 's')
          assert.equal(options.messages[0].content[0].text, 'implement')
          yield* events
        }
      }
    },
    ...changes
  }
}
const finish = { type: 'finish', reason: { kind: 'stop' } }
test('automatic mode omits maxTokens and accepts DSH-selected limits above the old cap', async () => {
  for (const resolved of [undefined, 32768]) {
    const llm = service([], {
      prepareCall: async (config) => {
        assert.equal(Object.hasOwn(config, 'maxTokens'), false)
        return {
          config: resolved ? { ...config, maxTokens: resolved } : config,
          async *stream(options) {
            assert.equal(options.maxTokens, resolved)
            assert.equal(Object.hasOwn(options, 'maxTokens'), !!resolved)
            yield { type: 'text-delta', text: '{}', index: 0 }
            yield finish
          }
        }
      }
    })
    await generate(llm, route, { ...input, maxTokens: 'auto' }, 's', signal)
  }
})
test('stage output limits are session scoped, cannot silently expand or suppress required stages', async () => {
  const cmd = desktop(service([]), {})
  assert.match(await cmd('a', 'limits 1024 8192 0 2048'), /返工 关闭/)
  for (const invalid of [
    '1 512 0 4096',
    '512 513 10 700',
    '2048 4096 0 0',
    '2000 40000 512 512',
    '0 0 0 0'
  ]) {
    assert.match(await cmd('a', 'limits ' + invalid), /示例/)
  }
  assert.match(await cmd('a', 'limits'), /编程 8192/)
  assert.match(await cmd('b', 'limits'), /编程 4096/)
  await cmd('a', 'limits reset')
  assert.match(await cmd('a', 'limits'), /返工 4096/)
  await assert.rejects(
    generate(service([]), route, { ...input, maxTokens: 0 }, 's', signal),
    /token_limit/
  )
  await assert.rejects(
    generate(
      service([], { prepareCall: async (config) => ({ config: { ...config, maxTokens: 8192 } }) }),
      route,
      input,
      's',
      signal
    ),
    /token_limit/
  )
})
test('DSH stream excludes hidden reasoning and deduplicates terminal text blocks', async () => {
  const llm = service([
    { type: 'reasoning-delta', text: 'private', index: 0 },
    { type: 'text-delta', text: '{}', index: 1 },
    { type: 'block-end', index: 1, block: { type: 'text', text: '{}' } },
    { type: 'usage', usage: { inputTokens: 30, outputTokens: 14 } },
    finish
  ])
  const response = await generate(llm, route, input, 's', signal)
  assert.deepEqual(response, {
    model: 'chosen',
    selection: route.binding,
    content: '{}',
    inputTokens: 30,
    outputTokens: 14
  })
})
test('DSH rejects unavailable and substituted routes before generation', async () => {
  let calls = 0
  for (const changed of [
    { listModels: async () => [] },
    { listModels: async () => [{ id: 'chosen' }, { id: 'chosen' }] },
    {
      prepareCall: async () => ({
        config: { ...route, provider: 'other' },
        stream() {
          calls++
        }
      })
    }
  ]) {
    await assert.rejects(generate(service([], changed), route, input, 's', signal), /catalog|route/)
  }
  assert.equal(calls, 0)
})
test('DSH rejects truncated responses, tool calls and cancellation', async () => {
  for (const kind of ['length', 'max-tokens'])
    await assert.rejects(
      generate(service([{ type: 'finish', reason: { kind } }]), route, input, 's', signal),
      /output_limit/
    )
  for (const events of [
    [],
    [{ type: 'finish', reason: { kind: 'max-tokens' } }],
    [{ type: 'block-end', block: { type: 'tool-call' } }, finish]
  ]) {
    await assert.rejects(generate(service(events), route, input, 's', signal))
  }
  await assert.rejects(generate(service([finish]), route, input, 's', AbortSignal.abort()))
})
test('DSH model numbers are scoped to the requesting session', async () => {
  const cmd = desktop(service([]), {})
  assert.match(await cmd('a', 'models'), /team \/ chosen/)
  assert.match(await cmd('b', 'run invoice 1'), /先用/)
  assert.match(await cmd('a', 'run invoice 9'), /先用/)
  assert.match(await cmd('a', 'run .. 1'), /只读查询/)
  cmd.close()
})
