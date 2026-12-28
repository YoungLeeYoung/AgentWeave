import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import {
  createContextHead,
  hasPendingWrite,
  parseTask,
  type TaskContextV1,
  type Provenance
} from './task-context.ts'

export type ContextHead = ReturnType<typeof createContextHead>
type Commit = ContextHead['commit']
type Command = Parameters<Commit>[0]

// Synchronous only. Never hold a database transaction over a model call or file operation.
export function transaction<T>(db: DatabaseSync, fn: () => T, readOnly = false): T {
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT context_commit' : readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec(nested ? 'RELEASE context_commit' : 'COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction)
      db.exec(nested ? 'ROLLBACK TO context_commit; RELEASE context_commit' : 'ROLLBACK')
    throw error
  }
}

export function checkpoint(task: TaskContextV1) {
  const last = task.events.at(-1)
  const attempt = task.events.findLast((e) => e.change.kind === 'attempt')
  const artifact = task.events.findLast(
    (e) => e.change.kind === 'artifact' && e.change.ref.id === 'workspace'
  )
  const status = attempt?.change.kind === 'attempt' ? attempt.change.status : null
  const pendingWrite = hasPendingWrite(task.events)
  return {
    revision: task.revision,
    headHash: task.headHash,
    stage: last?.source.stage ?? null,
    kind: last?.change.kind ?? null,
    attemptId: attempt?.source.attemptId ?? null,
    executionId: attempt?.source.execution?.executionId ?? null,
    status,
    pendingWrite,
    version: artifact?.change.kind === 'artifact' ? artifact.change.ref.sha256 : null,
    requiresReconciliation: pendingWrite || status === 'unknown' || status === 'reconciling'
  }
}

export function contextStore(db: DatabaseSync) {
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS context_heads(
      run_id TEXT PRIMARY KEY, goal TEXT NOT NULL, revision INTEGER NOT NULL,
      head_hash TEXT NOT NULL, checkpoint TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS context_events(
      run_id TEXT NOT NULL, revision INTEGER NOT NULL, command_id TEXT NOT NULL,
      event_id TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(run_id,revision), UNIQUE(run_id,command_id), UNIQUE(run_id,event_id),
      FOREIGN KEY(run_id) REFERENCES context_heads(run_id));`)
  const get = db.prepare('SELECT * FROM context_heads WHERE run_id=?')
  const events = db.prepare('SELECT * FROM context_events WHERE run_id=? ORDER BY revision')
  const insert = db.prepare('INSERT INTO context_events VALUES (?,?,?,?,?)')
  const advance = db.prepare(
    'UPDATE context_heads SET revision=?,head_hash=?,checkpoint=? WHERE run_id=? AND revision=? AND head_hash=?'
  )
  function load(id: string): TaskContextV1 | undefined {
    return transaction(
      db,
      () => {
        const row = get.get(id)
        if (!row) return
        const history = events.all(id).map((r) => {
          const e = JSON.parse(String(r.body))
          if (e.revision !== r.revision || e.commandId !== r.command_id || e.eventId !== r.event_id)
            throw Error('integrity_conflict')
          return e
        })
        const task = parseTask({
          ...JSON.parse(String(row.goal)),
          revision: row.revision,
          headHash: row.head_hash,
          events: history
        })
        if (task.runId !== id || JSON.stringify(checkpoint(task)) !== row.checkpoint)
          throw Error('integrity_conflict')
        return task
      },
      true
    )
  }
  function commit(d: Command, producer: Provenance) {
    return transaction(db, () => {
      const task = load(d.runId)
      if (!task) throw Error('unknown_context')
      const next = createContextHead(task).commit(d, producer)
      if (next.revision === task.revision) return task // exact duplicate, including original source
      const e = next.events.at(-1)!
      insert.run(task.runId, e.revision, e.commandId!, e.eventId!, JSON.stringify(e))
      if (
        advance.run(
          next.revision,
          next.headHash!,
          JSON.stringify(checkpoint(next)),
          task.runId,
          task.revision,
          task.headHash!
        ).changes !== 1
      )
        throw Error('revision_conflict')
      return next
    })
  }
  function create(initial: TaskContextV1): ContextHead {
    const task = parseTask(initial)
    const { events: history, revision, headHash, ...goal } = task
    transaction(db, () => {
      if (get.get(task.runId)) throw Error('context_exists')
      db.prepare('INSERT INTO context_heads VALUES (?,?,?,?,?)').run(
        task.runId,
        JSON.stringify(goal),
        revision,
        headHash!,
        JSON.stringify(checkpoint(task))
      )
      for (const e of history)
        insert.run(task.runId, e.revision, e.commandId!, e.eventId!, JSON.stringify(e))
    })
    return {
      read: () => load(task.runId)!,
      commit(d, p) {
        if (d.runId !== task.runId) throw Error('identity_conflict')
        return commit(d, p)
      }
    }
  }
  // Called only for a confirmed dead run owner. Never dispatch work during recovery.
  function interrupt(id: string) {
    return transaction(db, () => {
      const task = load(id)
      if (!task) return
      const last = task.events.findLast((e) => e.change.kind === 'attempt')
      if (
        !last ||
        last.change.kind !== 'attempt' ||
        !['running', 'reconciling'].includes(last.change.status)
      )
        return task
      return commit(
        {
          schemaVersion: 1,
          taskId: task.taskId,
          runId: id,
          baseRevision: task.revision,
          baseHash: task.headHash!,
          commandId: 'interrupt:' + last.eventId,
          change: { kind: 'attempt', status: 'unknown' }
        },
        { ...last.source, kind: 'host', actorId: 'recovery', atMs: Date.now() }
      )
    })
  }
  function deliveryStatus(id: string) {
    if (
      !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_deliveries'").get()
    )
      return
    return db.prepare('SELECT base,version,status FROM context_deliveries WHERE run_id=?').get(id)
  }
  return { load, create, commit, interrupt, deliveryStatus }
}

// One explicit worktree application per run. A crash after reserving it must not replay Git.
export function beginDelivery(root: string, runId: string, base: string, version: string) {
  const db = new DatabaseSync(join(root, 'runs.db'))
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS context_deliveries(
        run_id TEXT PRIMARY KEY,base TEXT NOT NULL,version TEXT NOT NULL,status TEXT NOT NULL)`)
    const result = db
      .prepare("INSERT INTO context_deliveries VALUES(?,?,?,'pending') ON CONFLICT(run_id) DO NOTHING")
      .run(runId, base, version)
    if (result.changes !== 1) throw Error('inspect_worktree')
    return {
      confirm() {
        if (
          db
            .prepare(
              "UPDATE context_deliveries SET status='confirmed' WHERE run_id=? AND status='pending'"
            )
            .run(runId).changes !== 1
        )
          throw Error('inspect_worktree')
      },
      close: () => db.close()
    }
  } catch (error) {
    db.close()
    throw error
  }
}
