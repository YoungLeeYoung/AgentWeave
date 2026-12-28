// Only the desktop plugin owns the DSH service. This subprocess receives no API credentials.
import { runtime } from '../src/runtime.ts'
import { deliver, inspectDelivery, retestCurrent } from '../src/delivery.ts'
import { projectSnapshot } from '../src/development.ts'
import { loadProject, collect, hashFiles, planChecks, contractHash } from '../src/project.ts'
import { inferenceAdapter } from '../src/inference.ts'
import {
  startWork,
  continueWork,
  reviewAgain,
  retryImplementation,
  fixRegression
} from '../src/feedback.ts'
import { includeImports } from '../src/dependencies.ts'
import { discover } from '../src/discovery.ts'
import { projectMap } from '../src/module-index.ts'
import { resolve, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync, lstatSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { gitBinary } from '../src/git.ts'
import { execFileSync } from 'node:child_process'
const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const send = (msg) => {
  if (process.connected) process.send(msg)
}
const controller = new AbortController()
let pending,
  started = false
function stop() {
  controller.abort()
  pending?.reject(Error('transport'))
  pending = undefined
}
process.on('disconnect', stop)
function request(data, signal) {
  signal.throwIfAborted()
  if (pending) throw Error('busy')
  return new Promise((accept, reject) => {
    pending = { accept, reject }
    send(data)
  })
}
function projectFile(root, project) {
  if (['checkout', 'inventory', 'budget', 'invoice', 'cross-platform'].includes(project))
    return resolve(projectRoot, 'examples', project + '.json')
  const dir = /^local-[\w-]+$/.test(project)
    ? 'projects'
    : /^(task|work)-[0-9a-f-]{36}$/.test(project)
      ? 'tasks'
      : null
  if (!dir) throw Error('unknown project')
  const path = resolve(root, dir, project + '.json')
  if (!lstatSync(resolve(root, dir)).isDirectory() || !lstatSync(path).isFile()) throw Error('policy')
  return path
}
async function work({
  project,
  targets,
  root,
  draft,
  recover,
  workspace,
  feedback,
  delivery,
  caps = [4096, 4096, 4096, 4096],
  editMode
}) {
  if (delivery === 'map') {
    const { root, listed, filter, page, limited } = workspace
    send({ type: 'map', limited, ...(await projectMap(root, listed, filter, page)) })
    return
  }
  if (delivery === 'recent' || delivery === 'reopen') {
    const app = runtime(root)
    try {
      const recent = delivery === 'recent'
      const matches = app
        .list('run', recent ? 100 : -1)
        .filter((r) => recent || r.id.startsWith(project))
      if (!recent && matches.length !== 1) throw Error('unknown_run')
      const entries = []
      for (const run of matches) {
        if (!run.contractSha256 || !/^work-[a-f0-9-]{36}\.json$/.test(run.project)) continue
        try {
          const p = loadProject(projectFile(root, run.project.slice(0, -5)))
          if (contractHash(p) !== run.contractSha256) continue
          if (!recent) {
            send({ type: 'reopen', directory: p.root, id: run.id })
            return
          }
          const report = run.events.findLast((e) => e.report)?.report
          entries.push({
            name: basename(p.root),
            id: run.id.slice(0, 8),
            files: p.write,
            status: run.status,
            started: run.started,
            score: report ? report.count - report.failures.length + '/' + report.count : '—'
          })
          if (entries.length === 10) break
        } catch {
          continue
        }
      }
      if (!recent) throw Error('scope_changed')
      send({ type: 'recent', entries })
    } finally {
      app.close()
    }
    return
  }
  if (delivery !== 'verify' && delivery !== 'test')
    execFileSync(gitBinary(), ['--version'], { windowsHide: true, timeout: 5000, stdio: 'ignore' })
  if (delivery) {
    const app = runtime(root)
    try {
      const matches = app.list().filter((r) => r.id.startsWith(project))
      if (matches.length !== 1) throw Error('unknown_run')
      const run = matches[0]
      if (
        !run.contractSha256 ||
        !/^work-[a-f0-9-]{36}\.json$/.test(run.project) ||
        run.status !== 'passed'
      )
        throw Error('not_deliverable')
      const p = loadProject(projectFile(root, run.project.slice(0, -5)))
      if (delivery === 'test') {
        const current = await retestCurrent(run, p, controller.signal)
        send({ type: 'retest', id: run.id, directory: p.root, ...current })
        return
      }
      const inspection = inspectDelivery(root, run, p)
      if (delivery === 'verify' || inspection.state !== 'original') {
        send({ type: 'inspection', id: run.id, directory: p.root, ...inspection })
        return
      }
      const result = await deliver(root, run, p)
      const before = collect(p),
        after = projectSnapshot(root, run.id, result.version)
      if (hashFiles(before) !== run.base) throw Error('source_changed')
      const changes = p.write
        .filter((f) => before[f] !== after[f])
        .map((f) => (Object.hasOwn(before, f) ? '修改 ' : '新增 ') + f)
      const ok = await request(
        { type: 'delivery', directory: p.root, changes, id: run.id, ...result },
        controller.signal
      )
      if (ok !== result.digest) throw Error('conflict')
      const final = await deliver(root, run, p, true, controller.signal)
      send({ type: 'applied', id: run.id, ...final })
    } finally {
      app.close()
    }
    return
  }
  if (recover) {
    const app = runtime(root)
    try {
      const matches = app.list().filter((r) => r.id.startsWith(project))
      if (matches.length !== 1) throw Error('unknown run')
      const r = matches[0]
      const p = loadProject(projectFile(root, r.project.slice(0, -5)))
      await app.recover(r.id, r.project, p)
      send({ type: 'restored', id: r.id })
    } finally {
      app.close()
    }
    return
  }
  let p
  if (workspace?.review || workspace?.redo) {
    const app = runtime(root)
    try {
      const matches = app.list().filter((r) => r.id.startsWith(workspace.review ?? workspace.redo))
      if (matches.length !== 1) throw Error('unknown_run')
      const prior = matches[0]
      if (!/^work-[a-f0-9-]{36}\.json$/.test(prior.project)) throw Error('review_unavailable')
      project = prior.project.slice(0, -5)
      const config = loadProject(projectFile(root, project))
      p = workspace.fix
        ? await fixRegression(prior, config, workspace.opened, controller.signal)
        : (workspace.redo ? retryImplementation : reviewAgain)(root, prior, config)
      if (workspace.redo) project = 'work-' + randomUUID()
    } finally {
      app.close()
    }
  } else if (workspace) {
    if (feedback) {
      const app = runtime(root)
      try {
        const matches = app.list().filter((r) => r.project && r.id.startsWith(feedback))
        if (matches.length !== 1) throw Error('unknown_run')
        const parent = matches[0]
        p = continueWork(
          root,
          parent,
          loadProject(projectFile(root, parent.project.slice(0, -5))),
          workspace.task,
          workspace.extension
        )
      } finally {
        app.close()
      }
    } else {
      if (workspace.discover) {
        const selection = await discover(workspace)
        if (selection.options) {
          send({ type: 'clarify', ...selection })
          return
        }
        workspace = { ...workspace, ...selection, read: [] }
      }
      p = startWork(workspace)
      if (workspace.listed) p = await includeImports(p, workspace.listed)
    }
    project = 'work-' + randomUUID()
  } else if (draft) {
    if (!/^[a-zA-Z_$][\w$]{0,63}$/.test(draft.fn) || !draft.cases.length || draft.cases.length > 50)
      throw Error('draft')
    const file = 'src/index.js'
    project = 'task-' + randomUUID()
    p = {
      root,
      read: [],
      write: [file],
      checks: draft.cases.map((c, i) => ({
        ...c,
        name: 'case ' + (i + 1),
        file,
        fn: draft.fn,
        ...(draft.async ? { async: true } : {})
      })),
      spec: {
        task:
          'Implement named ES module export function ' +
          draft.fn +
          ' in ' +
          file +
          (draft.async
            ? '. Pure async function returning a Promise resolving to a JSON value. No timers or I/O. '
            : '. Synchronous pure function with JSON inputs and result. ') +
          draft.task,
        maxRepairs: 1
      }
    }
  } else p = loadProject(projectFile(root, project))
  if (draft && collect(p)['src/index.js'] !== undefined) throw Error('unexpected source')
  const base = hashFiles(collect(p))
  if (p.interactive && base !== p.interactive.base) throw Error('source_changed')
  if (p.interactive && JSON.stringify(p.interactive.seed ?? collect(p)).length > 80000)
    throw Error('scope_size')
  const stages = ['plan', 'build', 'repair', 'review']
  if (
    targets.length !== 4 ||
    targets.some((t) => t.platform !== 'dsh-api' || t.binding !== JSON.stringify([t.provider, t.model]))
  )
    throw Error('route')
  p.spec.routes = Object.fromEntries(
    stages.map((s, i) => [s, { platform: 'dsh-api', binding: targets[i].binding }])
  )
  p.spec.requireApproval = true
  if (p.interactive && !workspace?.review) p.spec.editMode = editMode === 'edits' ? 'edits' : 'full'
  if (
    !Array.isArray(caps) ||
    caps.length !== 4 ||
    caps.some((v, i) => v !== 'auto' && (!Number.isSafeInteger(v) || (!(i === 2 && v === 0) && v < 256)))
  )
    throw Error('policy')
  // Session limits can tighten an existing project budget but must never widen it.
  const contractBudget = { maxRepairs: p.spec.maxRepairs, maxCalls: p.spec.maxCalls }
  if (caps[2] === 0) p.spec.maxRepairs = 0
  p.spec.outputLimits = Object.fromEntries(
    stages.map((s, i) => [s, caps[i]]).filter(([, cap]) => cap !== 'auto')
  )
  p.spec.maxCalls = Math.min(p.spec.maxCalls ?? 4, p.spec.maxRepairs ? 4 : 3)
  const catalog = [...new Map(targets.map((t) => [t.binding, t])).values()]
  const adapter = inferenceAdapter(p, catalog, async (target, prompt, schema, signal, stage) => {
    if ((stage === 'plan' || workspace?.review) && hashFiles(collect(p)) !== base)
      throw Error('conflict')
    return request({ type: 'generate', stage, prompt, schema }, signal)
  })
  const go = await request(
    {
      type: 'preview',
      regression: p.interactive?.regression ? p.interactive.restoredSteps : undefined,
      canRepair: !!p.spec.maxRepairs,
      maxCalls: Math.min(p.spec.maxCalls, (p.spec.maxRepairs ? 4 : 3) - (workspace?.redo ? 1 : 0)),
      editMode: p.spec.editMode,
      task: p.spec.task,
      read: p.read,
      write: p.write,
      count: p.checks.length,
      interactive: !!p.interactive,
      discovery: workspace?.source,
      create: workspace?.create ?? workspace?.extension?.create,
      extension: workspace?.extension,
      parent: p.interactive?.parent,
      directory: p.interactive ? p.root : undefined,
      cases: draft?.cases.map((c) => JSON.stringify(c.args) + ' => ' + JSON.stringify(c.expected))
    },
    controller.signal
  )
  if (!go || hashFiles(collect(p)) !== base) throw Error('conflict')
  if (draft) {
    const tasks = resolve(root, 'tasks')
    mkdirSync(tasks, { recursive: true })
    if (!lstatSync(tasks).isDirectory()) throw Error('policy')
    mkdirSync(resolve(tasks, project))
    const path = resolve(tasks, project + '.json')
    writeFileSync(path, JSON.stringify({ ...p, root: project }, null, 2), { flag: 'wx' })
    p = loadProject(path)
  }
  const fixed = p.checks.slice()
  const app = runtime(root)
  try {
    const { run, done } = app.project(
      p,
      project + '.json',
      controller,
      async (r, s) => {
        const timer = setTimeout(stop, 15 * 60 * 1000)
        try {
          const approved = await request(
            {
              type: 'approval',
              locked: fixed.length,
              restored: !!workspace?.redo,
              writable: p.write,
              steps: r.events[0].plan.steps,
              checks: p.interactive ? p.checks : undefined
            },
            s
          )
          if (approved && p.interactive) {
            const proposed = p.checks.slice(fixed.length)
            if (
              !Array.isArray(approved.cases) ||
              approved.cases.length < proposed.length ||
              approved.cases.length > 10
            )
              throw Error('invalid_checks')
            if (workspace?.redo && approved.cases.length) throw Error('invalid_checks')
            if (!workspace?.redo)
              p.checks = planChecks(
                { ...p, checks: fixed },
                approved.cases.map((c, i) =>
                  i < proposed.length
                    ? {
                        ...proposed[i],
                        args: c.args,
                        expected: c.expected,
                        ...(typeof c.async === 'boolean' ? { async: c.async } : {})
                      }
                    : c
                )
              )
            const tasks = resolve(root, 'tasks')
            mkdirSync(tasks, { recursive: true })
            if (!lstatSync(tasks).isDirectory()) throw Error('policy')
            if (hashFiles(collect(p)) !== base) throw Error('source_changed')
            const { interactive, ...contract } = p
            contract.spec = { ...contract.spec, ...contractBudget }
            writeFileSync(resolve(tasks, project + '.json'), JSON.stringify(contract, null, 2), {
              flag: 'wx'
            })
          }
          return approved
        } finally {
          clearTimeout(timer)
        }
      },
      adapter
    )
    send({ type: 'started', id: run.id })
    const result = await done
    const report = result.events?.findLast((e) => e.report)?.report
    send({
      type: 'done',
      id: run.id,
      status: result.status,
      checks: report ? report.count - report.failures.length + '/' + report.count : undefined
    })
  } finally {
    app.close()
  }
}
process.on('message', (m) => {
  if (m.type === 'cancel') {
    stop()
    return
  }
  if (m.type === 'begin' && !started) {
    started = true
    const execution = m.workspace?.web
      ? import('../src/web-project.mjs').then(({ webProject }) =>
          webProject(m, request, send, controller.signal)
        )
      : work(m)
    execution
      .catch((e) =>
        send({
          type: 'failed',
          reason: [
            'source_changed',
            'web_input',
            'web_assertion',
            'review_unavailable',
            'redo_unavailable',
            'not_deliverable',
            'writer_busy',
            'inspect_worktree',
            'checks_failed',
            'verification_error',
            'patch_mismatch',
            'unknown_run',
            'scope_changed',
            'different_project',
            'not_applied',
            'no_regression',
            'scope_size',
            'unknown_import',
            'external_import',
            'case_limit',
            'mixed_typescript',
            'policy',
            'task_length',
            'not_ready',
            'git_unavailable',
            'conflict'
          ].includes(e.message)
            ? e.message
            : 'preflight'
        })
      )
      .finally(() => {
        if (process.connected) process.disconnect()
      })
  } else if (pending) {
    const p = pending
    pending = undefined
    if (m.type === 'answer') p.accept(m.value)
    else p.reject(Error(m.reason ?? 'transport'))
  }
})
