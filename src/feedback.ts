import { projectSnapshot } from './development.ts'
import { collect, hashFiles, validateProject, contractHash, type Project } from './project.ts'
import type { Run } from './core.ts'
import { retestCurrent } from './delivery.ts'

// Start a separate run from current disk contents. Prior source is never copied back.
export async function fixRegression(
  prior: Run,
  p: Project,
  opened: string,
  signal: AbortSignal
): Promise<Project> {
  if (p.root !== opened) throw Error('different_project')
  const { result, missing, same } = await retestCurrent(prior, p, signal)
  if (result.passed || same) throw Error('no_regression')
  if (missing.length || prior.base === result.version) throw Error('not_applied')
  const steps = [
    '以当前磁盘内容为基准，保留用户后续修改，仅修复原验收条件中的回归。',
    ...result.failures
      .slice(0, 8)
      .map((name, i) => '修复 ' + name + ' (' + (result.reasons?.[i] ?? 'failed') + ')')
  ]
  return {
    ...p,
    spec: { ...p.spec, requireApproval: true },
    interactive: { base: result.version, parent: prior.id, restoredSteps: steps, regression: true }
  }
}

export function retryImplementation(root: string, prior: Run, p: Project): Project {
  const last = prior.events.at(-1)
  const plan = prior.events[0]?.plan
  if (
    prior.status !== 'blocked' ||
    !prior.ended ||
    !prior.inputVersion ||
    !prior.contractSha256 ||
    !['build', 'repair'].includes(last?.stage) ||
    last.requests !== 1 ||
    !['invalid_edit', 'ambiguous_edit', 'overlapping_edit', 'malformed_output', 'no_change'].includes(
      last.errorCode
    ) ||
    !prior.events.some((e) => e.stage === 'approval' && e.state === 'completed') ||
    !Array.isArray(plan?.steps) ||
    plan.steps.length === 0 ||
    !prior.project ||
    prior.patchSha256
  )
    throw Error('redo_unavailable')
  if (contractHash(p) !== prior.contractSha256 || prior.spec.task !== p.spec.task)
    throw Error('scope_changed')
  const current = collect(p),
    base = hashFiles(current)
  if (base !== prior.base) throw Error('source_changed')
  const seed = projectSnapshot(root, prior.id, prior.inputVersion)
  if (
    p.read.some((f) => current[f] !== seed[f]) ||
    Object.keys(seed).some((f) => ![...p.write, ...p.read].includes(f))
  )
    throw Error('scope_changed')
  return {
    ...p,
    spec: { ...p.spec, requireApproval: true },
    interactive: { base, parent: prior.id, seed, restoredSteps: plan.steps }
  }
}

// Only an unfinished review is resumable. A negative verdict requires a change,
// and a completed review with missing delivery uses the local recovery path.
export function reviewAgain(root: string, prior: Run, p: Project): Project {
  const last = prior.events.at(-1),
    report = prior.events.at(-2)?.report
  if (
    !prior.ended ||
    !['blocked', 'reconcile', 'cancelled'].includes(prior.status) ||
    last?.stage !== 'review' ||
    (['completed', 'blocked'].includes(last.state) && !last.errorCode) ||
    !report?.passed ||
    !report.version ||
    !prior.contractSha256 ||
    prior.patchSha256 ||
    prior.events.findLast((e) => e.version)?.version !== report.version ||
    !(
      prior.events.some((e) => e.stage === 'approval' && e.state === 'completed') ||
      prior.events[0]?.stage === 'restore'
    )
  )
    throw Error('review_unavailable')
  if (contractHash(p) !== prior.contractSha256 || prior.spec.task !== p.spec.task)
    throw Error('scope_changed')
  const base = hashFiles(collect(p))
  if (base !== prior.base) throw Error('source_changed')
  projectSnapshot(root, prior.id, report.version)
  return {
    ...p,
    spec: { ...p.spec, maxRepairs: 0, maxCalls: 1, requireApproval: true },
    interactive: { base, parent: prior.id, reviewVersion: report.version }
  }
}

export function startWork(input: {
  root: string
  read: string[]
  write: string[]
  create: string[]
  task: string
}): Project {
  const { root, read, write, create, task } = input
  if (!task.trim() || task.length > 3000) throw Error('task_length')
  const p = validateProject(
    {
      root,
      read,
      write: [...write, ...create],
      checks: [],
      spec: { task, maxRepairs: 1, requireApproval: true, routes: {} }
    },
    root,
    true
  )
  const files = collect(p)
  if (write.some((f) => !Object.hasOwn(files, f)) || create.some((f) => Object.hasOwn(files, f)))
    throw Error('scope_changed')
  return { ...p, interactive: { base: hashFiles(files) } }
}

// Continue from the verified candidate while keeping the on-disk baseline for cumulative diffs.
export type Extension = { root: string; read: string[]; write: string[]; create: string[] }
export function continueWork(
  root: string,
  prior: Run,
  project: Project,
  instruction: string,
  extension?: Extension
): Project {
  if (
    !['passed', 'needs_review'].includes(prior.status) ||
    !prior.ended ||
    prior.spec.task !== project.spec.task ||
    !instruction.trim()
  )
    throw Error('not_ready')
  if (prior.contractSha256 && prior.contractSha256 !== contractHash(project))
    throw Error('scope_changed')
  const report = prior.events.findLast((e) => e.report)?.report
  if (!report || prior.events.findLast((e) => e.version)?.version !== report.version)
    throw Error('unverified')
  const seed = projectSnapshot(root, prior.id, report.version)
  const current = collect(project)
  const base = hashFiles(current)
  if (base !== prior.base && base !== report.version) throw Error('source_changed')
  const scope = [...project.read, ...project.write]
  if (
    Object.keys(seed).length !== scope.length ||
    scope.some((f) => !Object.hasOwn(seed, f)) ||
    project.read.some((f) => seed[f] !== current[f])
  )
    throw Error('scope_changed')
  if (project.checks.length > 48) throw Error('case_limit')
  const task =
    project.spec.task +
    '\nFollow-up request (preserve previous approved acceptance cases): ' +
    instruction
  if (task.length > 4000) throw Error('task_length')
  if (extension) {
    if (project.root !== extension.root) throw Error('different_project')
    const { write, read, create } = extension
    // Never shrink an approved scope or hide a previously writable file.
    if (
      [...read, ...write, ...create].some((f) => project.write.includes(f)) ||
      [...read, ...create].some((f) => project.read.includes(f))
    )
      throw Error('scope_changed')
    const expanded = validateProject(
      {
        ...project,
        write: [...project.write, ...write, ...create],
        read: [...project.read.filter((f) => !write.includes(f)), ...read]
      },
      project.root
    )
    const disk = collect(expanded)
    if (scope.some((f) => current[f] !== disk[f])) throw Error('source_changed')
    if (create.some((f) => Object.hasOwn(disk, f)) || write.some((f) => !Object.hasOwn(disk, f)))
      throw Error('scope_changed')
    return {
      ...expanded,
      spec: { ...expanded.spec, task, requireApproval: true },
      interactive: { base: hashFiles(disk), seed: { ...disk, ...seed }, parent: prior.id }
    }
  }
  return {
    ...project,
    spec: { ...project.spec, task, requireApproval: true },
    interactive: { base, seed, parent: prior.id }
  }
}
