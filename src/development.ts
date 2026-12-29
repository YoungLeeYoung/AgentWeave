import { randomUUID, createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolve, runFlow, type Adapter, type Run, type Store } from './core.ts'
import { diffFiles } from './audit.ts'
import { projectWorkspace, hashFiles, contractHash, type Project } from './project.ts'
import { projectSnapshot, projectReader } from './project-artifacts.ts'
import { resolveArtifact } from './artifacts.ts'
import { allocationConstraints } from './project-planner.ts'
export { projectSnapshot }
import { inferenceAdapter } from './inference.ts'
import { projectGenerate, projectModels } from './gateway.ts'

export function verifiedPatch(root: string, run: Run) {
  if (!run.project || run.status !== 'passed' || !run.patchSha256 || !/^[0-9a-f-]{36}$/.test(run.id))
    throw Error('unavailable')
  const bytes = readFileSync(join(root, run.id, 'changes.patch'))
  if (createHash('sha256').update(bytes).digest('hex') !== run.patchSha256) throw Error('conflict')
  return bytes
}
export function develop(
  root: string,
  p: Project,
  name: string,
  store: Store,
  control: AbortController,
  adapter: Adapter = inferenceAdapter(p, projectModels(), projectGenerate),
  approved?: import('./project-planner.ts').ApprovedProject
) {
  if (p.spec.review === false || p.spec.quick || p.spec.lab) throw Error('invalid_project')
  resolve(p.spec, adapter)
  const run: Run = {
    id: randomUUID(),
    spec: structuredClone(p.spec),
    started: Date.now(),
    owner: process.pid,
    status: 'queued',
    events: [],
    project: name
  }
  if (p.interactive?.parent) run.parent = p.interactive.parent
  const folder = join(root, run.id)
  mkdirSync(root, { recursive: true })
  const ws = projectWorkspace(p, folder, run.id)
  const base = hashFiles(ws.original)
  if (approved) {
    if (approved.baseline !== base || !p.spec.requireApproval || !adapter.supportsContextBudget)
      throw Error('stale_plan')
    run.allocation = structuredClone(approved.allocation)
  }
  run.base = base
  writeFileSync(join(folder, base + '.json'), JSON.stringify(ws.original), { flag: 'wx' })
  if (p.interactive) {
    run.inputVersion = ws.snapshot().version
    if (run.inputVersion !== base)
      writeFileSync(join(folder, run.inputVersion + '.json'), ws.snapshot().code, { flag: 'wx' })
  }
  let checkpoint
  if (p.interactive?.reviewVersion) {
    if (!run.parent || p.spec.maxRepairs !== 0 || p.spec.maxCalls !== 1)
      throw Error('review_unavailable')
    const candidate = projectSnapshot(root, run.parent, p.interactive.reviewVersion)
    const version = ws.write(
      'build',
      { token: run.id, edits: p.write.map((path) => ({ path, code: candidate[path] })) },
      run.id
    )
    if (version !== p.interactive.reviewVersion) throw Error('conflict')
    checkpoint = { version, repairs: 0 }
    run.events.push({
      stage: 'restore',
      files: ws.changedFiles(),
      source: run.parent,
      version,
      state: 'completed',
      ms: 0
    })
  }
  const save = (r: Run) => {
    if (
      p.interactive &&
      r.events.some((e) => (e.stage === 'approval' && e.state === 'completed') || e.stage === 'restore')
    )
      r.contractSha256 = contractHash(p)
    const report = { ...r, base }
    writeFileSync(join(folder, 'report.json'), JSON.stringify(report, null, 2))
    store.save(report)
  }
  save(run)
  const done = (async () => {
    try {
      await runFlow(
        run,
        adapter,
        ws,
        ws,
        {
          save(r) {
            if (!r.ended) save(r)
          },
          approve: store.approve,
          beforeDispatch: store.beforeDispatch,
          authorizeDispatch: approved
            ? (stage, target, run, retry) =>
                approved.check(
                  stage,
                  target,
                  run,
                  store.catalog,
                  async (request) => {
                    if (!store.approveReplan) return false
                    run.status = 'awaiting_approval'
                    save(run)
                    try {
                      const accepted = await store.approveReplan(request, control.signal)
                      control.signal.throwIfAborted()
                      return accepted
                    } finally {
                      run.status = 'running'
                    }
                  },
                  retry
                )
            : undefined,
          catalog: store.catalog,
          createContext: store.createContext
        },
        control.signal,
        checkpoint,
        {
          ...ws.definition,
          ...(approved ? { constraints: allocationConstraints(approved.allocation) } : {}),
          verifyArtifact(ref, current) {
            if (ref.id !== 'workspace') throw Error('missing_artifact')
            // New snapshots need validation before registration. Later reads require the current grant.
            if (current)
              resolveArtifact(current, current.headHash!, [ref], ref, projectReader(root, run.id))
            else projectSnapshot(root, run.id, ref.sha256)
          }
        }
      )
      if (run.status === 'passed') {
        ws.unchanged()
        projectSnapshot(root, run.id, ws.snapshot().version)
        const patch = await diffFiles(ws.original, ws.result())
        if (!patch || control.signal.aborted) throw Error('not_ready')
        ws.unchanged()
        // Git's no-index prefixes are a/before and b/after. Drop both levels using -p2.
        writeFileSync(join(folder, 'changes.patch'), patch, { flag: 'wx' })
        run.patchSha256 = createHash('sha256').update(patch).digest('hex')
        // Optional review-only delta. The delivery artifact always uses the disk baseline.
        const seed = p.interactive?.seed
        if (run.parent && seed) {
          try {
            const delta = hashFiles(seed) === base ? patch : await diffFiles(seed, ws.result())
            writeFileSync(join(folder, 'feedback.diff'), delta, { flag: 'wx' })
            run.feedbackSha256 = createHash('sha256').update(delta).digest('hex')
          } catch {
            // A missing comparison must not invalidate an independently verified patch.
          }
        }
      }
    } catch (error) {
      if (run.status === 'passed' && !control.signal.aborted) {
        const message = error instanceof Error ? error.message : ''
        run.deliveryError = ['git_unavailable', 'patch_mismatch', 'conflict', 'not_ready'].includes(
          message
        )
          ? message
          : 'patch_write_failed'
      }
      run.status = control.signal.aborted ? 'cancelled' : 'reconcile'
    }
    if (p.interactive) run.contractSha256 = contractHash(p)
    run.ended = Date.now()
    save(run)
    return run
  })()
  return { run, done, folder }
}
