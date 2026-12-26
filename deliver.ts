import { basename } from 'node:path'
import { loadProject } from './src/project.ts'
import { runtime } from './src/runtime.ts'
import { deliver } from './src/delivery.ts'
const [file, id, flag, ...extra] = process.argv.slice(2)
if (!file || !id || extra.length || (flag && !['--apply', '--recover'].includes(flag)))
  throw Error('Usage: node deliver.ts project.json run-id [--apply | --recover]')
const project = loadProject(file)
const app = runtime()
try {
  const run = app.list().find((r) => r.id === id && r.project === basename(file))
  if (!run) throw Error('unknown run')
  if (flag === '--recover') {
    const restored = await app.recover(id, basename(file), project)
    console.log({ id, status: restored.status, sha256: restored.patchSha256 })
  } else console.log(await deliver('.agentweave', run, project, flag === '--apply'))
} finally {
  app.close()
}
