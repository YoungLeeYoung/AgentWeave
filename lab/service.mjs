import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { reply, fixtureAdapter } from './fixture.mjs'

const base = resolve('.agentweave/tools/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')
const opencode = resolve('.agentweave/tools/opencode/node_modules/opencode-windows-x64/bin/opencode.exe')

export function labChoices() {
  return [
    ['dsh', base],
    ['opencode', opencode]
  ]
    .filter(([, path]) => existsSync(path))
    .flatMap(([platform]) =>
      ['planner', 'coder', 'reviewer'].map((binding) => {
        const provider = binding === 'coder' ? 'beta' : 'alpha'
        return { platform, binding, provider, model: provider + '-fixture' }
      })
    )
}
export async function laboratory(mode = 'exercise') {
  mkdirSync('.agentweave', { recursive: true })
  const receipts = []
  const home = mkdtempSync(resolve('.agentweave/dsh-lab-'))
  const cwd = join(home, 'work')
  mkdirSync(cwd)
  const profile = join(home, 'profiles', 'acp')
  mkdirSync(profile, { recursive: true })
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
    AGENTWEAVE_FAKE_KEY: 'offline-fixture',
    NO_COLOR: '1'
  }
  const providers = {}
  const servers = []
  for (const name of ['alpha', 'beta']) {
    const server = createServer((req, res) => {
      if (
        ['exercise', 'mixed'].includes(mode) &&
        req.method === 'POST' &&
        req.url === '/v1/chat/completions'
      )
        return reply(name, req, res, receipts)
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ object: 'list', data: [{ id: name + '-fixture', object: 'model' }] }))
      } else res.writeHead(403).end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    servers.push(server)
    providers[name] = {
      apiKeyEnv: 'AGENTWEAVE_FAKE_KEY',
      api: 'openai-completions',
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
      models: [{ id: name + '-fixture' }]
    }
  }
  writeFileSync(
    join(profile, 'cordis.patch.yml'),
    JSON.stringify([{ id: 'llm-pi-ai', config: { providers } }])
  )
  const config = join(home, 'opencode.json')
  Object.assign(env, {
    OPENCODE_CONFIG: config,
    XDG_CONFIG_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
    XDG_STATE_HOME: home,
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: '1',
    OPENCODE_DISABLE_PROJECT_CONFIG: '1'
  })
  const models = Object.fromEntries(
    Object.entries(providers).map(([name, p]) => [
      name,
      {
        name,
        env: ['AGENTWEAVE_FAKE_KEY'],
        npm: '@ai-sdk/openai-compatible',
        options: { baseURL: p.baseURL },
        models: { [name + '-fixture']: { name: name + '-fixture' } }
      }
    ])
  )
  writeFileSync(
    config,
    JSON.stringify({
      provider: models,
      enabled_providers: ['alpha', 'beta'],
      model: 'alpha/alpha-fixture',
      small_model: 'alpha/alpha-fixture',
      permission: 'deny'
    })
  )

  const adapter = fixtureAdapter({ base, cwd, env, opencode, receipts, targets: labChoices() })
  return {
    base,
    cwd,
    env,
    opencode,
    home,
    adapter,
    receipts,
    close() {
      for (const server of servers) {
        server.close()
        server.closeAllConnections()
      }
    }
  }
}
