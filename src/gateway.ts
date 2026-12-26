import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { exchange } from './acp.ts'
import { localGenerate, localModels } from './local.ts'
import type { Generate, Inference } from './inference.ts'
import type { Target, Stage } from './core.ts'

const dsh = resolve('.agentweave/tools/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')
const opencode = resolve('.agentweave/tools/opencode/node_modules/opencode-windows-x64/bin/opencode.exe')
export function projectModels(): Target[] {
  const models = localModels()
  const platforms = ['llama.cpp']
  if (existsSync(dsh)) platforms.push('dsh')
  if (existsSync(opencode)) platforms.push('opencode')
  return platforms.flatMap((platform) => models.map((m) => ({ ...m, platform })))
}

// Send a one-use ticket to ACP, never the repository or the completion.
// Several platform-side requests may correspond to one model inference.
export const projectGenerate: Generate = async (target, prompt, schema, signal, stage) => {
  if (target.platform === 'llama.cpp') return localGenerate(target, prompt, schema, signal, stage)
  if (!stage || !['dsh', 'opencode'].includes(target.platform)) throw Error('policy')
  return throughAgent(target, stage, signal, (childSignal) =>
    localGenerate(target, prompt, schema, childSignal, stage)
  )
}

export async function throughAgent(
  target: Target,
  stage: Stage,
  signal: AbortSignal,
  generate: (signal: AbortSignal) => Promise<Inference>
) {
  signal.throwIfAborted()
  const home = mkdtempSync(resolve('.agentweave/route-'))
  const cwd = join(home, 'empty')
  mkdirSync(cwd)
  const ticket = randomUUID(),
    receipt = randomUUID(),
    key = randomUUID()
  const model = target.model
  const other = target.platform === 'opencode'
  const controller = new AbortController()
  const combined = AbortSignal.any([controller.signal, signal])
  let inference: Promise<Inference> | undefined
  let requests = 0,
    unexpected = false
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: model }] }))
        return
      }
      if (
        req.headers.authorization !== 'Bearer ' + key ||
        req.method !== 'POST' ||
        req.url !== '/v1/chat/completions'
      ) {
        res.writeHead(403).end()
        return
      }
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 2000000) throw Error()
      }
      const payload = JSON.parse(body)
      const parts = payload.messages
        .filter((m: any) => m.role === 'user')
        .flatMap((m: any) =>
          typeof m.content === 'string' ? [m.content] : m.content.map((c: any) => c.text)
        )
      if (payload.model !== model || !parts.includes(JSON.stringify({ stage, data: { ticket } })))
        throw Error()
      requests++
      inference ??= generate(combined)
      const result = await inference
      if (result.model !== model) throw Error()
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const id = 'chatcmpl-' + randomUUID()
      for (const [delta, finish_reason] of [
        [{ role: 'assistant', content: JSON.stringify({ receipt }) }, null],
        [{}, 'stop']
      ]) {
        res.write(
          'data: ' +
            JSON.stringify({
              id,
              model,
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              choices: [{ index: 0, delta, finish_reason }]
            }) +
            '\n\n'
        )
      }
      res.end('data: [DONE]\n\n')
    } catch {
      unexpected = true
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const baseURL =
      'http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port + '/v1'
    const profile = join(home, 'profiles', 'acp')
    mkdirSync(profile, { recursive: true })
    const config = join(home, 'opencode.json')
    const env = {
      HOME: home,
      USERPROFILE: home,
      DSH_HOME: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      SYSTEMROOT: process.env.SYSTEMROOT,
      PATH: process.env.PATH,
      TMP: home,
      TEMP: home,
      NO_COLOR: '1',
      WEAVE_SESSION_KEY: key,
      OPENCODE_CONFIG: config,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      XDG_CACHE_HOME: home,
      XDG_STATE_HOME: home,
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      OPENCODE_DISABLE_MODELS_FETCH: '1',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
      OPENCODE_DISABLE_PROJECT_CONFIG: '1'
    }
    writeFileSync(
      join(profile, 'cordis.patch.yml'),
      JSON.stringify([
        {
          id: 'llm-pi-ai',
          config: {
            providers: {
              weave: {
                apiKeyEnv: 'WEAVE_SESSION_KEY',
                api: 'openai-completions',
                baseURL,
                models: [{ id: model }]
              }
            }
          }
        }
      ])
    )
    writeFileSync(
      config,
      JSON.stringify({
        provider: {
          weave: {
            name: 'weave',
            env: ['WEAVE_SESSION_KEY'],
            npm: '@ai-sdk/openai-compatible',
            options: { baseURL },
            models: { [model]: { name: model } }
          }
        },
        enabled_providers: ['weave'],
        model: 'weave/' + model,
        small_model: 'weave/' + model,
        permission: 'deny'
      })
    )
    combined.throwIfAborted()
    const child = spawn(
      other ? opencode : process.execPath,
      other ? ['acp', '--pure'] : [dsh, '--profile', 'acp'],
      { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
    )
    const response = await exchange(
      child,
      cwd,
      (c) => (other ? c.value === 'weave/' + model : c.name === 'weave / ' + model),
      stage,
      { ticket },
      combined,
      210000
    )
    if (!inference || response.output?.receipt !== receipt || unexpected) throw Error('route')
    const result = await inference
    return {
      ...result,
      agentRequests: requests,
      session: response.session,
      selection: response.confirmed
    }
  } finally {
    controller.abort()
    server.close()
    server.closeAllConnections()
    await inference?.catch(() => {})
    rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  }
}
