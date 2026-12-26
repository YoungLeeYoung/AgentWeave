import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { exchange } from '../src/acp.ts'

export async function reply(name, req, res, receipts) {
  try {
    let body = ''
    req.setEncoding('utf8')
    for await (const part of req) {
      body += part
      if (body.length > 2000000) throw Error()
    }
    const { model, messages } = JSON.parse(body)
    if (model !== name + '-fixture') throw Error('wrong model')
    const parts = messages
      .filter((m) => m.role === 'user')
      .flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.map((c) => c.text || '')))
    const prompt = parts.find((p) => p.includes('{"stage"'))
    if (!prompt)
      console.log(
        'missing prompt',
        parts.map((p) => p.length)
      )
    const { stage, data } = JSON.parse(prompt)
    if (!['plan', 'build', 'repair', 'review'].includes(stage)) throw Error()
    receipts.push({ name, provider: name, model, stage, at: Date.now() })
    const output =
      stage === 'plan'
        ? {
            goal: data.task,
            criteria: data.criteria,
            files: ['score.mjs'],
            questions: [],
            token: data.token
          }
        : stage === 'review'
          ? { accepted: data.report.passed }
          : {
              file: 'score.mjs',
              token: stage === 'build' ? data.plan.token : data.code.split('\n')[0].slice(3),
              pauseGuard: stage === 'repair'
            }
    const id = 'chatcmpl-' + randomUUID()
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const [delta, finish_reason] of [
      [{ role: 'assistant', content: JSON.stringify(output) }, null],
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
    console.error('Fixture rejected unexpected request', name)
    res.writeHead(400).end()
  }
}
export function fixtureAdapter({ base, cwd, env, opencode, receipts, targets }) {
  const adapter = {
    catalog: () => targets,
    async execute(stage, target, input, signal) {
      const name = target.provider
      const tag = name === 'alpha' ? '9e1c4a5e8692' : 'e35080956c8d'
      const offset = receipts.length
      const other = target.platform === 'opencode'
      if (other) {
        const config = JSON.parse(readFileSync(env.OPENCODE_CONFIG, 'utf8'))
        config.small_model = name + '/' + target.model
        writeFileSync(env.OPENCODE_CONFIG, JSON.stringify(config))
      }
      const child = spawn(
        other ? opencode : process.execPath,
        other ? ['acp', '--pure'] : [base, '--profile', 'acp'],
        { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
      )
      const response = await exchange(
        child,
        cwd,
        (c) =>
          other
            ? c.value === name + '/' + target.model
            : c.tag === tag && c.name === name + ' / ' + target.model,
        stage,
        input,
        signal,
        90000
      )
      const observed = receipts.slice(offset)
      if (
        !observed.length ||
        observed.some((r) => r.stage !== stage || r.name !== name || r.model !== target.model)
      )
        throw Error('route')
      return {
        ...response,
        confirmed: target.model,
        observed: observed[0].model,
        requests: observed.length
      }
    }
  }
  return adapter
}
