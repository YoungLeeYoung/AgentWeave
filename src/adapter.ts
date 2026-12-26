import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { exchange } from './acp.ts'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

import type { Stage, Target, Adapter } from './core.ts'

export function choices() {
  return ['dsh', 'opencode'].flatMap((platform) =>
    ['planner', 'coder', 'reviewer'].map((binding) => ({
      platform,
      binding,
      provider: binding === 'coder' ? 'B' : 'A',
      model: platform + '/' + binding + '-v1'
    }))
  )
}
export async function simulation(fault = '', firstPass = false) {
  const receipts: { sessionId: string; model: string; provider: string; stage: Stage; at: number }[] = []
  const servers = ['A', 'B'].map((provider) =>
    createServer(async (req, res) => {
      try {
        let body = ''
        req.setEncoding('utf8')
        for await (const part of req) {
          body += part
          if (body.length > 50000) throw Error()
        }
        const {
          sessionId,
          model,
          input: { stage, data }
        } = JSON.parse(body)
        if (
          !choices().some((t) => t.provider === provider && t.model === model) ||
          !['plan', 'build', 'repair', 'review'].includes(stage)
        )
          throw Error('unexpected route')
        receipts.push({ sessionId, model, provider, stage, at: Date.now() })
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
                  pauseGuard: stage === 'repair' || firstPass
                }
        res.end(JSON.stringify(output))
      } catch {
        res.writeHead(400).end()
      }
    })
  )
  const urls: string[] = []
  for (const server of servers) {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    urls.push('http://127.0.0.1:' + (server.address() as import('node:net').AddressInfo).port)
  }
  const adapter: Adapter = {
    catalog: choices,
    async execute(stage: Stage, target: Target, input, signal) {
      signal.throwIfAborted()
      const rows = choices().filter((r) => r.platform === target.platform)
      const child = spawn(
        process.execPath,
        [
          '--permission',
          fileURLToPath(new URL('./mock.mjs', import.meta.url)),
          target.platform,
          JSON.stringify(rows),
          ...urls,
          fault
        ],
        { windowsHide: true, env: {}, stdio: ['pipe', 'pipe', 'ignore'] }
      )
      const { session, output, confirmed } = await exchange(
        child,
        process.cwd(),
        (c) => c.value === target.model,
        stage,
        input,
        signal
      )
      const evidence = receipts.filter(
        (r) => r.sessionId === session && r.provider === target.provider && r.stage === stage
      )
      if (evidence.length !== 1) throw Error('observation')
      return {
        confirmed,
        observed: evidence[0].model,
        requests: evidence.length,
        session,
        output,
        estimate: target.provider === 'A' ? 0.03 : 0.01
      }
    }
  }
  return {
    adapter,
    receipts,
    close() {
      for (const s of servers) {
        s.close()
        s.closeAllConnections()
      }
    }
  }
}
