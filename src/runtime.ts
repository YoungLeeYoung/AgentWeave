import { DatabaseSync } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { recoverPatch } from './delivery.ts'
import { join } from 'node:path'
import { runFlow, resolve, type Run, type Spec } from './core.ts'
import { simulation, choices } from './adapter.ts'
import { createWorkspace } from './workspace.ts'
import { develop, projectSnapshot } from './development.ts'
import { diffFiles } from './audit.ts'
import type { Project } from './project.ts'
import { diffSnapshots } from './audit.ts'
import { selectRule } from './rules.ts'
import { labChoices, laboratory } from '../lab/service.mjs'

export const example: Spec = JSON.parse(
  readFileSync(new URL('../examples/game.json', import.meta.url), 'utf8')
)
function preflight(spec: Spec) {
  if (spec.lab !== undefined && typeof spec.lab !== 'boolean') throw Error('invalid mode')
  const rule = selectRule(spec.rule)
  if (spec.lab && (rule.name !== 'classic' || spec.task !== example.task))
    throw Error('only fixture task allowed')
  resolve(spec, { catalog: spec.lab ? labChoices : choices })
}
export function runtime(root = '.agentweave') {
  mkdirSync(root, { recursive: true })
  const db = new DatabaseSync(join(root, 'runs.db'))
  db.exec('PRAGMA busy_timeout=5000')
  db.exec('CREATE TABLE IF NOT EXISTS records(kind TEXT,id TEXT,data TEXT,PRIMARY KEY(kind,id))')
  const put = db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)')
  const list = (kind = 'run', limit = -1) =>
    db
      .prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid DESC LIMIT ?')
      .all(kind, limit)
      .map((row) => JSON.parse(String(row.data)))
  function artifact(id: string, version: string) {
    if (!/^[a-f0-9-]{36}$/.test(id) || !/^[a-f0-9]{64}$/.test(version)) throw Error('invalid reference')
    const row = db.prepare("SELECT data FROM records WHERE kind='run' AND id=?").get(id)
    if (
      !row ||
      !JSON.parse(String(row.data)).events.some((e: { version?: string }) => e.version === version)
    )
      throw Error('unknown reference')
    if (JSON.parse(String(row.data)).project)
      return JSON.stringify(projectSnapshot(root, id, version), null, 2)
    const code = readFileSync(join(root, id, version + '.txt'), 'utf8')
    if (createHash('sha256').update(code).digest('hex') !== version) throw Error('conflict')
    return code
  }
  async function audit(id: string, version: string) {
    const after = artifact(id, version)
    const row = db.prepare("SELECT data FROM records WHERE kind='run' AND id=?").get(id)!
    const run: Run = JSON.parse(String(row.data))
    const revisions = run.events.filter((e) => e.version)
    const index = revisions.findLastIndex((e) => e.version === version)
    if (run.project)
      return diffFiles(
        projectSnapshot(
          root,
          id,
          index > 0 ? revisions[index - 1].version : JSON.parse(String(row.data)).base
        ),
        projectSnapshot(root, id, version)
      )
    const before = index > 0 ? artifact(id, revisions[index - 1].version) : undefined
    return diffSnapshots(before, after)
  }
  const active = new Map<string, AbortController>()
  const waiting = new Map<string, (approved: boolean) => void>()
  function approve(run: Run, signal: AbortSignal) {
    signal.throwIfAborted()
    return new Promise<boolean>((resolve) => {
      const cancel = () => finish(false)
      const timer = setTimeout(cancel, 15 * 60 * 1000)
      function finish(approved: boolean) {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        waiting.delete(run.id)
        resolve(approved)
      }
      waiting.set(run.id, finish)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  let closing = false
  // Never replay a stage after a host crash. A live owner may be a second CLI instance.
  for (const prior of list('run').filter(
    (r) => r.owner && ['queued', 'running', 'awaiting_approval'].includes(r.status)
  )) {
    try {
      process.kill(prior.owner, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue
      const last = prior.events.at(-1)
      prior.status = last?.stage === 'check' ? 'verification_error' : 'reconcile'
      if (last?.state === 'running') last.state = prior.status
      prior.ended = Date.now()
      save(prior)
    }
  }
  function save(run: Run) {
    put.run('run', run.id, JSON.stringify(run))
  }
  function template(name: string, spec: Spec) {
    preflight(spec)
    if (typeof name !== 'string' || !name.trim() || name.length > 50) throw Error()
    put.run('template', name, JSON.stringify({ name, spec }))
  }
  function launch(input: Spec, firstPass = false, source?: Run) {
    const spec = structuredClone(input)
    preflight(spec)
    if (closing || active.size >= 4) throw Error('busy')
    const run: Run = {
      id: randomUUID(),
      spec,
      status: 'queued',
      events: [],
      started: Date.now(),
      owner: process.pid
    }
    const control = new AbortController()
    const workspace = createWorkspace(root, run.id, spec.rule)
    let checkpoint
    if (source) {
      const last = source.events.findLast((e) => e.version)
      const original = readFileSync(join(root, source.id, 'score.mjs'), 'utf8')
      if (createHash('sha256').update(original).digest('hex') !== last?.version) throw Error('conflict')
      // Rebuild trusted template in a fresh directory. Never execute recovered text.
      const version = workspace.write(
        'build',
        { file: 'score.mjs', token: run.id, pauseGuard: original.includes('&& !paused') },
        run.id
      )
      if (workspace.snapshot().code !== original.replace(source.id, run.id)) throw Error('untrusted')
      checkpoint = {
        version,
        repairs: source.events.reduce(
          (n, e) => n + (e.repairs ?? Number(e.stage === 'repair' && !!e.version)),
          0
        )
      }
      run.events.push({ stage: 'restore', source: source.id, ...checkpoint, state: 'completed', ms: 0 })
    }
    active.set(run.id, control)
    save(run)
    const done = (async () => {
      try {
        const service = spec.lab ? await laboratory() : await simulation('', firstPass)
        try {
          return await runFlow(
            run,
            service.adapter,
            workspace,
            workspace,
            {
              approve,
              save(record) {
                record.receipts = service.receipts.map(({ provider, model, stage, at }) => ({
                  provider,
                  model,
                  stage,
                  at
                }))
                save(record)
              }
            },
            control.signal,
            checkpoint
          )
        } finally {
          service.close()
        }
      } catch {
        run.status = 'error'
        save(run)
        return run
      } finally {
        active.delete(run.id)
        if (closing && !active.size) db.close()
      }
    })()
    return { run, done }
  }
  function resume(id: string) {
    const source: Run | undefined = list().find((r) => r.id === id)
    if (
      !source ||
      source.project ||
      !['verification_error', 'cancelled', 'needs_review'].includes(source.status) ||
      !source.events.some((e) => e.version) ||
      source.events.at(-1).stage !== 'check'
    )
      throw Error('no_checkpoint')
    return launch(source.spec, false, source)
  }
  return {
    list,
    async recover(id: string, project: string, config: Project) {
      const prior = list().find((r) => r.id === id && r.project === project)
      if (!prior) throw Error('unknown_run')
      const recovered = await recoverPatch(root, prior, config)
      const path = join(root, id, 'report.json')
      const temp = path + '.' + randomUUID()
      writeFileSync(temp, JSON.stringify(recovered, null, 2), { flag: 'wx' })
      renameSync(temp, path)
      save(recovered)
      return recovered
    },
    routing(project: string, label: string, spec: Spec) {
      if (typeof label !== 'string' || !label.trim() || label.length > 50) throw Error('invalid_label')
      label = label.trim()
      put.run(
        'routing',
        JSON.stringify([project, label]),
        JSON.stringify({ project, label, routes: spec.routes, requireApproval: spec.requireApproval })
      )
    },
    template,
    launch,
    project(
      config: Project,
      name: string,
      control = new AbortController(),
      decision = approve,
      adapter?: import('./core.ts').Adapter
    ) {
      if (closing || active.size >= 4) throw Error('busy')
      const { run, done, folder } = develop(
        root,
        config,
        name,
        { save, approve: decision },
        control,
        adapter
      )
      active.set(run.id, control)
      return {
        run,
        folder,
        done: done.finally(() => {
          active.delete(run.id)
          if (closing && !active.size) db.close()
        })
      }
    },
    resume,
    artifact,
    audit,
    decide(id: string, accepted: boolean) {
      const finish = waiting.get(id)
      if (!finish || typeof accepted !== 'boolean') throw Error('no_pending_plan')
      finish(accepted)
    },
    cancel(id: string) {
      active.get(id)?.abort()
    },
    close() {
      if (closing) return
      closing = true
      for (const controller of active.values()) controller.abort()
      if (!active.size) db.close()
    }
  }
}
