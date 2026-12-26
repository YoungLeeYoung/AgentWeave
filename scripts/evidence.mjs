import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifiedPatch, projectSnapshot } from '../src/development.ts'
import { loadProject } from '../src/project.ts'
import assert from 'node:assert/strict'
const root = '.agentweave'
const directory = 'docs/evidence'
mkdirSync(directory, { recursive: true })
for (const id of process.argv.slice(2)) {
  assert.match(id, /^[0-9a-f-]{36}$/)
  const run = JSON.parse(readFileSync(join(root, id, 'report.json'), 'utf8'))
  assert.equal(run.id, id)
  assert.ok(
    [
      'invoice.json',
      'self.json',
      'budget.json',
      'checkout.json',
      'inventory.json',
      'cross-platform.json'
    ].includes(run.project)
  )
  const patch = verifiedPatch(root, run)
  const project = loadProject('examples/' + run.project)
  const { project: name, base, patchSha256, started, ended, status } = run
  assert.deepEqual(project.spec, run.spec)
  const events = run.events.map(
    ({
      stage,
      target,
      state,
      observed,
      usage,
      agentRequests,
      requests,
      ms,
      evidence,
      report,
      version
    }) => ({
      stage,
      target,
      state,
      observed,
      usage,
      agentRequests,
      requests,
      ms,
      evidence,
      report,
      version
    })
  )
  const candidate = projectSnapshot(root, id, events.findLast((e) => e.report).report.version)
  const files = Object.fromEntries(project.write.map((file) => [file, candidate[file]]))
  writeFileSync(
    join(directory, name),
    JSON.stringify(
      { id, name, status, base, patchSha256, ms: ended - started, events, files },
      null,
      2
    ) + '\n'
  )
  writeFileSync(join(directory, name.replace('.json', '.patch')), patch)
}
