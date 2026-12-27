import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { setup } from '../dsh/setup.mjs'
import './weave-host.mjs'
import assert from 'node:assert/strict'
const home = mkdtempSync(join(tmpdir(), 'weave-profile-'))
mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
mkdirSync(join(home, 'AppData', 'Roaming'), { recursive: true })
const profile = join(home, 'profiles', 'web')
const cli = resolve('.agentweave/tools/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js')
import { createServer } from 'node:net'
import { once } from 'node:events'
const sock = createServer()
sock.listen(0, '127.0.0.1')
await once(sock, 'listening')
const port = sock.address().port
sock.close()
const root = mkdtempSync(resolve('.weave-smoke-'))
mkdirSync(join(root, 'projects'))
writeFileSync(
  join(root, 'projects', 'local-test.json'),
  JSON.stringify({
    ...JSON.parse(readFileSync('examples/checkout.json', 'utf8')),
    root: resolve('examples/checkout')
  })
)
const env = {
  WEAVE_GAME: process.argv.includes('--edge') ? resolve('examples/fusion') : '',
  WEAVE_ISOLATED_ROOT: root,
  WEAVE_PORT: String(port),
  WEAVE_TEST_KEY: 'fixture',
  WEAVE_FIXTURE: resolve('docs/evidence/checkout.json'),
  SYSTEMROOT: process.env.SYSTEMROOT,
  PATH: process.env.PATH,
  TEMP: home,
  TMP: home,
  DSH_HOME: home,
  HOME: home,
  USERPROFILE: home,
  APPDATA: home,
  LOCALAPPDATA: home
}
try {
  const run = (args, timeout = 12000) =>
    spawnSync(process.execPath, [cli, '--profile', 'web', ...args], {
      cwd: home,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout,
      maxBuffer: 8000000
    })
  const init = run(['--dump-config'])
  assert.equal(init.status, 0, init.stderr.slice(-500))
  mkdirSync(profile, { recursive: true })
  const patch = join(profile, 'cordis.patch.yml')
  writeFileSync(patch, '- id: llm-pi-ai\n  disabled: false\n')
  const prior = readFileSync(patch)
  setup(profile, 'install')
  const dump = run(['--dump-config'])
  assert.equal(dump.status, 0, dump.stderr.slice(-500))
  assert.ok(dump.stdout.includes('agentweave-readonly'))
  const check = resolve('lab/weave-host.mjs')
  const providers = {
    sample: {
      apiKeyEnv: 'WEAVE_TEST_KEY',
      api: 'openai-completions',
      baseURL: 'http://127.0.0.1:' + port + '/v1',
      models: ['plan-demo', 'repair-demo'].map((id) => ({ id }))
    },
    second: {
      apiKeyEnv: 'WEAVE_TEST_KEY',
      api: 'openai-completions',
      baseURL: 'http://127.0.0.1:' + port + '/other/v1',
      models: ['build-demo', 'review-demo'].map((id) => ({ id }))
    }
  }
  const extra = join(home, 'smoke.yml')
  writeFileSync(
    extra,
    JSON.stringify([
      { id: 'llm-pi-ai', config: { providers } },
      { insert: [{ id: 'weave-smoke', name: pathToFileURL(check).href }] }
    ])
  )
  const installed = readFileSync(patch, 'utf8')
  writeFileSync(patch, installed.replace(/root: .*/, 'root: ' + JSON.stringify(root)))
  const boot = run(['--patch', extra, '--port', '0', '--no-open'], env.WEAVE_GAME ? 100000 : 60000)
  writeFileSync(patch, installed)
  if (boot.status !== 0 || !boot.stdout.includes('WEAVE_COMMAND_success')) {
    console.error(
      boot.status,
      boot.error?.code,
      boot.stdout.match(/fixture_step_[a-z]+/g)?.slice(-4),
      boot.stderr.match(/SMOKE [^\r\n]{0,140}/)?.[0]
    )
    process.exitCode = 1
  } else
    console.log(
      'Real DSH web registry: routing, approval, repair, cancellation, custom task, multi-file project, feedback, verified patch and confirmed delivery passed'
    )
  if (!process.exitCode && process.argv.includes('--edge')) {
    const { checkTimeline } = await import('./dsh-timeline.mjs')
    await checkTimeline(root)
  }
  setup(profile, 'remove')
  assert.deepEqual(readFileSync(patch), prior)
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  await new Promise((resolve) => setTimeout(resolve, 1200))
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 })
}
