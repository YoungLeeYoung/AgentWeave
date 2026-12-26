import { createInterface } from 'node:readline'
import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { catalog } from '../probe/client.mjs'
import type { Stage } from './core.ts'

export async function exchange(
  child: ChildProcessByStdio<Writable, Readable, null>,
  cwd: string,
  matches: (choice: { value: string; tag: string; name: string }) => boolean,
  stage: Stage,
  input: unknown,
  signal: AbortSignal,
  timeout = 10000
) {
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  let session = '',
    text = '',
    options,
    seq = 0,
    dead = false
  let pending: any
  function fail() {
    dead = true
    pending?.reject(Error('transport'))
  }
  child.on('error', fail).on('close', fail)
  child.stdin.on('error', fail)
  child.stdout.on('error', fail)
  const send = (msg: any) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  const cancel = () => {
    send({ method: 'session/cancel', params: { sessionId: session } })
    fail()
  }
  signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(fail, timeout)
  createInterface({ input: child.stdout })
    .on('error', fail)
    .on('line', (line) => {
      try {
        const { id, method, result, params, jsonrpc } = JSON.parse(line)
        if (jsonrpc !== '2.0') return fail()
        if (method === 'session/request_permission')
          send({ id, result: { outcome: { outcome: 'cancelled' } } })
        else if (method === 'session/update') {
          if (params.sessionId !== session) return
          const u = params.update
          if (u.sessionUpdate === 'config_option_update') {
            options = u.configOptions
            if (!catalog(options).choices.some(matches)) fail()
          }
          if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text')
            text += u.content.text
          if (text.length > 30000) fail()
        } else if (!method && id === seq && result) {
          if (result.sessionId) session = result.sessionId
          if (result.configOptions) options = result.configOptions
          pending.resolve(result)
        } else if (!method || id !== undefined) fail()
      } catch {
        fail()
      }
    })
  function rpc(method: string, params: any): Promise<any> {
    if (dead) throw Error('closed')
    return new Promise((resolve, reject) => {
      pending = { resolve, reject }
      send({ method, id: ++seq, params })
    })
  }
  try {
    const init = await rpc('initialize', { protocolVersion: 1, clientCapabilities: {} })
    if (init.protocolVersion !== 1) throw Error('protocol')
    await rpc('session/new', { cwd, mcpServers: [] })
    await new Promise((resolve) => setTimeout(resolve, 25))
    const { configId, choices: list } = catalog(options)
    const candidates = list.filter(matches)
    if (!session || candidates.length !== 1) throw Error('catalog')
    const selectedValue = candidates[0].value
    const selected = await rpc('session/set_config_option', {
      sessionId: session,
      configId,
      value: selectedValue
    })
    for (const config of [selected.configOptions, options]) {
      const state = catalog(config)
      if (
        state.configId !== configId ||
        !state.choices.some(
          (c: { value: string; current: boolean }) => c.current && c.value === selectedValue
        )
      )
        throw Error('selection')
    }
    const result = await rpc('session/prompt', {
      sessionId: session,
      prompt: [{ type: 'text', text: JSON.stringify({ stage, data: input }) }]
    })
    if (result.stopReason !== 'end_turn') throw Error('stop')
    if (init.agentCapabilities?.sessionCapabilities?.close)
      await rpc('session/close', { sessionId: session })
    return { session, output: JSON.parse(text), confirmed: selectedValue }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    child.stdin.end()
    const kill = setTimeout(() => child.kill(), 300)
    await closed
    clearTimeout(kill)
  }
}
