import { connect, catalog } from '../probe/client.mjs'
import { laboratory, labChoices } from './service.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export async function discover(platform) {
  const targets = labChoices().filter((t) => t.platform === platform)
  if (!targets.length) throw Error('unavailable')
  const service = await laboratory('catalog')
  const { cwd, env, base, opencode } = service
  const other = platform === 'opencode'
  const rpc = connect(
    other ? opencode : process.execPath,
    other ? ['acp', '--pure'] : [base, '--profile', 'acp'],
    cwd,
    90000,
    env
  )
  try {
    const init = await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    if (init.protocolVersion !== 1) throw Error('unsupported')
    const { sessionId, configOptions } = await rpc.request('session/new', { cwd, mcpServers: [] })
    if (!sessionId) throw Error('missing session')
    try {
      await delay(400)
      let state = catalog(rpc.updates.get(sessionId) ?? configOptions)
      const models = []
      for (const target of targets.slice(0, 2)) {
        const { provider, model } = target
        const items = state.choices.filter((c) =>
          other
            ? c.value === provider + '/' + model
            : c.name === provider + ' / ' + model &&
              c.tag === (provider === 'alpha' ? '9e1c4a5e8692' : 'e35080956c8d')
        )
        if (items.length !== 1) throw Error('missing')
        const configId = state.configId
        const { configOptions: opts } = await rpc.request('session/set_config_option', {
          sessionId,
          configId,
          value: items[0].value
        })
        state = catalog(opts)
        if (
          state.configId !== configId ||
          !state.choices.some((c) => c.current && c.value === items[0].value)
        )
          throw Error('mismatch')
        const effort = opts.find(
          (o) => o.category === 'thought_level' || /effort|thought.level/i.test(o.id)
        )
        models.push({
          provider,
          model,
          tag: items[0].tag,
          options: opts.map((o) => o.id),
          efforts: effort?.options?.map((o) => o.value) ?? []
        })
      }
      return { platform, models, checkedAt: Date.now() }
    } finally {
      if (init.agentCapabilities?.sessionCapabilities?.close)
        await rpc.request('session/close', { sessionId })
    }
  } finally {
    try {
      await rpc.disconnect()
    } finally {
      service.close()
    }
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const platform of ['dsh', 'opencode']) console.log(JSON.stringify(await discover(platform)))
}
