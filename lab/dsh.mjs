import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connect, probe } from '../probe/client.mjs'
import { laboratory } from './service.mjs'
import { randomUUID } from 'node:crypto'
import { runFlow } from '../src/core.ts'
import { createWorkspace } from '../src/workspace.ts'
import { example } from '../src/runtime.ts'

const mode = process.argv[2] ?? 'catalog'
const useOpenCode = mode.startsWith('opencode')
const service = await laboratory(mode)
const { base, cwd, env, home, opencode, adapter, receipts } = service
const args = mode === 'help' ? ['--profile', 'acp', '--help'] : ['--profile', 'acp']
try {
  if (mode === 'exercise' || mode === 'mixed') {
    const id = randomUUID()
    const workspace = createWorkspace(home, id)
    const run = { id, spec: structuredClone(example), events: [], started: Date.now() }
    if (mode === 'mixed') run.spec.routes.review.platform = 'opencode'
    await runFlow(run, adapter, workspace, workspace, { save() {} }, new AbortController().signal)
    console.table(receipts)
    console.table(
      run.events.map((e) => ({
        stage: e.stage,
        platform: e.target?.platform,
        state: e.state,
        observed: e.observed,
        requests: e.requests,
        ms: e.ms
      }))
    )
    console.log(home, id, run.status)
    if (run.status !== 'passed' || !workspace.snapshot().code.includes(id)) process.exitCode = 1
  } else if (mode === 'help' || mode === 'opencode-help') {
    const child = spawn(
      useOpenCode ? opencode : process.execPath,
      useOpenCode ? ['acp', '--help'] : [base, ...args],
      { cwd, env, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] }
    )
    const [code] = await once(child, 'close')
    if (code) throw Error('help failed')
  } else {
    const rpc = connect(
      useOpenCode ? opencode : process.execPath,
      useOpenCode ? ['acp'] : [base, ...args],
      cwd,
      90000,
      env
    )
    try {
      const { initial, verified } = await probe(rpc, cwd, process.argv.slice(3), 2000)
      console.table(initial.map(({ name, tag, current }) => ({ name, tag, current })))
      console.log('confirmed', verified)
    } finally {
      await rpc.disconnect()
    }
  }
} finally {
  service.close()
}
