import {
  parseTask,
  parseArtifactRef,
  hasPendingWrite,
  type ArtifactRef,
  type TaskContextV1
} from './task-context.ts'

// The host binds the reader to one run and grants the exact references for this operation.
export interface ArtifactReader<T> {
  read(ref: ArtifactRef): T
  digest(content: T): string
}
export function resolveArtifact<T>(
  context: TaskContextV1,
  expectedHead: string,
  grants: readonly ArtifactRef[],
  request: unknown,
  reader: ArtifactReader<T>
): T {
  if (!expectedHead) throw Error('integrity_conflict')
  const task = parseTask(context, expectedHead)
  const ref = parseArtifactRef(request)
  const current = task.events.findLast(
    (e) => e.change.kind === 'artifact' && e.change.ref.id === ref.id
  )?.change
  if (current?.kind !== 'artifact') throw Error('missing_artifact')
  if (current.ref.sha256 !== ref.sha256) throw Error('artifact_conflict')
  if (!grants.some((g) => g.id === ref.id && g.sha256 === ref.sha256)) throw Error('missing_artifact')
  const attempt = task.events.findLast((e) => e.change.kind === 'attempt')?.change
  if (
    hasPendingWrite(task.events) ||
    (attempt?.kind === 'attempt' && ['unknown', 'reconciling'].includes(attempt.status))
  )
    throw Error('reconciliation_required')
  const content = reader.read({ ...ref })
  if (reader.digest(content) !== ref.sha256) throw Error('artifact_conflict')
  return content
}
