import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
const [platform, models, a, b, fault] = process.argv.slice(2)
const rows = JSON.parse(models)
const sessionId = randomUUID()
const grouped = platform === 'dsh'
let currentValue = rows[0].model,
  pending,
  controller
const send = (msg) => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }))
const reply = (id, result) => send({ id, result })
const update = (u) => send({ method: 'session/update', params: { sessionId, update: u } })
function options() {
  const list = rows.map((r) => ({ name: r.binding, value: r.model }))
  return [
    {
      type: 'select',
      category: 'model',
      id: grouped ? 'model' : 'engine',
      currentValue,
      options: grouped
        ? ['A', 'B'].map((name) => ({ name, options: list.filter((_, i) => rows[i].provider === name) }))
        : list
    }
  ]
}
async function handle({ method, id, params, result }) {
  if (method === 'initialize')
    return reply(id, { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } })
  if (method === 'session/new') {
    reply(id, { sessionId, configOptions: options() })
    return update({
      sessionUpdate: 'config_option_update',
      configOptions: fault === 'removed' ? [] : options()
    })
  }
  if (method === 'session/set_config_option') {
    if (fault === 'removed') return reply(id, { configOptions: [] })
    currentValue = fault === 'mismatch' ? 'missing' : params.value
    return reply(id, { configOptions: options() })
  }
  if (method === 'session/close') return reply(id, {})
  if (method === 'session/cancel') return controller?.abort()
  if (method === 'session/prompt') {
    pending = { id, body: params.prompt[0].text }
    return send({
      id: 'permission',
      method: 'session/request_permission',
      params: { sessionId, toolCall: { title: 'write' }, options: [] }
    })
  }
  if (id === 'permission' && result.outcome.outcome === 'cancelled') {
    const row = rows.find((r) => r.model === currentValue)
    controller = new AbortController()
    try {
      const response = await fetch(row.provider === 'A' ? a : b, {
        method: 'POST',
        body: JSON.stringify({
          sessionId,
          model: currentValue,
          input: JSON.parse(pending.body)
        }),
        signal: controller.signal
      })
      const text = await response.text()
      if (fault === 'disconnect') process.exit(3)
      for (const chunk of [text.slice(0, 5), text.slice(5)])
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } })
      reply(pending.id, { stopReason: fault === 'limit' ? 'max_tokens' : 'end_turn' })
    } catch {
      reply(pending.id, { stopReason: 'cancelled' })
    }
  }
}
createInterface({ input: process.stdin }).on('line', (line) => handle(JSON.parse(line)))
