import { gitBinary } from './git.ts'
import { beginDelivery } from './context-store.ts'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  mkdtempDisposableSync,
  writeFileSync,
  readFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  rmdirSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { verifiedPatch, projectSnapshot } from './development.ts'
import { projectWorkspace, collect, hashFiles, contractHash, type Project } from './project.ts'
import { diffFiles } from './audit.ts'
import type { Run } from './core.ts'
import { checkModules } from './project.ts'

// A new observation of the working tree. Do not promote it to an approved artifact.
export async function retestCurrent(run: Run, p: Project, signal: AbortSignal) {
  if (
    run.status !== 'passed' ||
    !run.ended ||
    !run.contractSha256 ||
    contractHash(p) !== run.contractSha256
  )
    throw Error('scope_changed')
  const disk = collect(p)
  const result = await checkModules(disk, p.checks, signal)
  signal.throwIfAborted()
  if (result.version !== hashFiles(collect(p))) throw Error('source_changed')
  const version = run.events.findLast((e) => e.report)?.report?.version
  return {
    result,
    missing: p.write.filter((f) => !Object.hasOwn(disk, f)),
    same: result.version === version
  }
}

// Compare the selected files only. An applied patch is identified by its contents.
export function inspectDelivery(root: string, run: Run, p: Project) {
  if (!run.contractSha256 || run.contractSha256 !== contractHash(p)) throw Error('scope_changed')
  const report = run.events.findLast((e) => e.report)?.report
  if (!report?.passed || !run.base || run.status !== 'passed' || !run.ended)
    throw Error('not_deliverable')
  const original = projectSnapshot(root, run.id, run.base)
  const candidate = projectSnapshot(root, run.id, report.version)
  const current = collect(p)
  const hash = hashFiles(current)
  const state = hash === report.version ? 'applied' : hash === run.base ? 'original' : 'diverged'
  const files = [...p.read, ...p.write].map((path) => {
    const value = current[path]
    return {
      path,
      state:
        value === candidate[path]
          ? value === original[path]
            ? 'unchanged'
            : 'applied'
          : value === original[path]
            ? 'original'
            : 'diverged'
    }
  })
  return { state, files }
}

// Reconstruct from the exact reviewed snapshot and repeat the current contract.
export async function deliver(root: string, run: Run, p: Project, apply = false, signal?: AbortSignal) {
  if (run.contractSha256 && run.contractSha256 !== contractHash(p)) throw Error('scope_changed')
  const existing = verifiedPatch(root, run)
  signal?.throwIfAborted()
  if (!apply) return verify(root, run, p, existing, false)
  const lock = join(root, 'delivery.lock')
  try {
    mkdirSync(lock)
  } catch {
    throw Error('writer_busy')
  }
  try {
    return await verify(root, run, p, existing, true, signal)
  } finally {
    rmdirSync(lock)
  }
}
export async function recoverPatch(root: string, run: Run, p: Project) {
  if (run.contractSha256 && run.contractSha256 !== contractHash(p)) throw Error('conflict')
  const last = run.events.at(-2)
  if (
    !run.project ||
    run.status !== 'reconcile' ||
    !run.ended ||
    run.patchSha256 ||
    last?.stage !== 'check' ||
    last.state !== 'passed' ||
    last.report?.version !== run.events.findLast((e) => e.version)?.version
  )
    throw Error('not_recoverable')
  const result = await verify(root, run, p, undefined, false)
  return { ...run, status: 'passed', recoveredAt: Date.now(), patchSha256: result.digest }
}
async function verify(
  root: string,
  run: Run,
  p: Project,
  existing: Buffer | undefined,
  apply: boolean,
  signal?: AbortSignal
) {
  const report = run.events.findLast((e) => e.report)?.report
  const review = run.events.at(-1)
  if (
    run.spec.task !== p.spec.task ||
    !report?.passed ||
    review?.stage !== 'review' ||
    review.state !== 'completed'
  )
    throw Error('unreviewed')
  const files = projectSnapshot(root, run.id, report.version)
  const temp = mkdtempDisposableSync(join(tmpdir(), 'agentweave-verify-'))
  try {
    const token = randomUUID()
    const ws = projectWorkspace(p, join(temp.path, 'candidate'), token)
    if (hashFiles(ws.original) !== run.base) throw Error('source_changed')
    const edits = p.write.map((path) => ({ path, code: files[path] }))
    const version = ws.write('build', { token, edits }, token)
    if (version !== report.version) throw Error('scope_changed')
    const current = await ws.check(version, signal ?? new AbortController().signal)
    if (!current.passed) throw Error('checks_failed')
    const patch = Buffer.from(await diffFiles(ws.original, ws.result()))
    if (!patch.length || (existing && !patch.equals(existing))) throw Error('patch_mismatch')
    const git = (args: string[]) =>
      execFileSync(
        gitBinary(),
        ['-c', 'core.autocrlf=false', 'apply', '--no-index', '--whitespace=nowarn', '-p2', ...args, '-'],
        {
          cwd: p.root,
          windowsHide: true,
          timeout: 10000,
          input: patch,
          stdio: 'pipe',
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            HOME: temp.path,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
            GIT_CEILING_DIRECTORIES: dirname(p.root)
          }
        }
      )
    ws.unchanged()
    git(['--check'])
    if (apply) {
      ws.unchanged()
      signal?.throwIfAborted()
      const receipt = beginDelivery(root, run.id, run.base!, version)
      try {
        ws.unchanged()
        git([])
        if (hashFiles(collect(p)) !== version) throw Error('inspect_worktree')
        receipt.confirm()
      } catch {
        throw Error('inspect_worktree')
      } finally {
        receipt.close()
      }
    }
    if (!existing) {
      ws.unchanged()
      const dest = join(root, run.id, 'changes.patch')
      if (existsSync(dest)) {
        if (!lstatSync(dest).isFile() || !readFileSync(dest).equals(patch)) throw Error('patch_mismatch')
      } else writeFileSync(dest, patch, { flag: 'wx' })
    }
    return {
      version,
      checks: current.count,
      applied: apply,
      digest: createHash('sha256').update(patch).digest('hex')
    }
  } finally {
    temp.remove()
  }
}
