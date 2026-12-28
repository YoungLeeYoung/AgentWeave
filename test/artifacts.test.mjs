import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  linkSync,
  symlinkSync,
  renameSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { projectSnapshot } from '../src/development.ts'
import { hashFiles } from '../src/project.ts'
import { resolveArtifact } from '../src/artifacts.ts'
import { createTask, createContextHead } from '../src/task-context.ts'

function fixture(t, files = { 'src/demo.js': 'export const x=1' }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aw-ref-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = randomUUID(),
    dir = join(root, id),
    version = hashFiles(files)
  mkdirSync(dir)
  const file = join(dir, version + '.json')
  writeFileSync(file, JSON.stringify(files))
  return { root, id, dir, file, version, read: () => projectSnapshot(root, id, version) }
}
test('opaque references need a current grant, a pinned context and matching content', () => {
  const ids = { schemaVersion: 1, runId: 'run', taskId: 'task' }
  const base = createTask({
    ...ids,
    origin: { userId: 'user', atMs: 1 },
    originalRequest: 'demo',
    acceptance: ['check'],
    constraints: { budget: null, deadlineMs: null, preference: null, requirements: [] }
  })
  const ref = { id: 'source', sha256: hashFiles({ 'demo.js': 'ok' }) }
  const task = createContextHead(base).commit(
    {
      ...ids,
      commandId: 'seed',
      baseRevision: 0,
      baseHash: base.headHash,
      change: { kind: 'artifact', ref, summary: 'data' }
    },
    { kind: 'host', actorId: 'host', attemptId: 'input', stage: 'plan', target: null, atMs: 1 }
  )
  let reads = 0
  const reader = {
    read() {
      reads++
      return { 'demo.js': 'ok' }
    },
    digest: hashFiles
  }
  const resolve = (r = ref, grants = [ref], head = task.headHash) =>
    resolveArtifact(task, head, grants, r, reader)
  assert.throws(() => resolve(ref, []), /missing_artifact/)
  assert.throws(() => resolve({ ...ref, id: '../other' }), /missing_artifact/)
  assert.throws(() => resolve({ ...ref, path: '/tmp' }), /invalid_context/)
  assert.throws(() => resolve(ref, [ref], base.headHash), /integrity_conflict/)
  assert.throws(() => resolve({ ...ref, sha256: '0'.repeat(64) }), /artifact_conflict/)
  assert.equal(reads, 0)
  assert.deepEqual(resolve(), { 'demo.js': 'ok' })
  assert.throws(
    () => resolveArtifact(task, task.headHash, [ref], ref, { ...reader, read: () => ({}) }),
    /artifact_conflict/
  )
})
test('reject unsafe file maps even with a matching digest', (t) => {
  for (const files of [
    { '../x.js': 'x' },
    { 'x.js': 1 },
    { 'x.js': 'a', 'X.js': 'b' },
    { 'x.js': '\0' },
    { 'x.js': 'x'.repeat(48001) }
  ]) {
    assert.throws(fixture(t, files).read, /policy/)
  }
})
test('missing, malformed, oversized and changed snapshots fail closed', (t) => {
  const { read, file, root, id, version } = fixture(t)
  assert.throws(() => projectSnapshot(root, '../' + id, version), /invalid reference/)
  assert.throws(() => projectSnapshot(root, id, version + '/..'), /invalid reference/)
  writeFileSync(file, Buffer.from([255]))
  assert.throws(read, /conflict/)
  writeFileSync(file, '{}')
  assert.throws(read, /conflict/)
  writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1))
  assert.throws(read, /policy/)
  rmSync(file)
  assert.throws(read, /missing_artifact/)
})
test('hard links and redirected run directories cannot substitute matching files', (t) => {
  const { read, file, dir, root } = fixture(t)
  const alias = join(root, 'alias')
  linkSync(file, alias)
  assert.throws(read, /policy/)
  rmSync(alias)
  const other = join(root, 'other')
  renameSync(dir, other)
  symlinkSync(other, dir, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(read, /policy/)
})
