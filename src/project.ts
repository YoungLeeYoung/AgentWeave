import { readFileSync, writeFileSync, lstatSync, realpathSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import type { Stage, Spec, Report } from './core.ts'

export type Files = Record<string, string>
export type Case = {
  name: string
  file: string
  fn: string
  args: unknown[]
  expected: unknown
  async?: boolean
}
export type Project = {
  spec: Spec
  root: string
  read: string[]
  write: string[]
  checks: Case[]
  interactive?: {
    base: string
    seed?: Files
    parent?: string
    reviewVersion?: string
    restoredSteps?: string[]
    regression?: boolean
  }
}
export function contractHash({ root, read, write, checks, spec }: Project) {
  return createHash('sha256')
    .update(JSON.stringify([root, read, write, checks, spec.task]))
    .digest('hex')
}
export function safePath(name: string) {
  if (
    typeof name !== 'string' ||
    name.length > 160 ||
    !/^([\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(mjs|js|ts)$/.test(name) ||
    /\.d\.ts$/i.test(name) ||
    name
      .split('/')
      .some((s) => /^(con|nul|prn|aux|lpt[0-9]|com[0-9]|node_modules|vendor|dist|build)(\.|$)/i.test(s))
  )
    throw Error('policy')
  return name
}
export function loadProject(path: string): Project {
  const config = JSON.parse(readFileSync(path, 'utf8'))
  return validateProject(config, dirname(path))
}
export function validateProject(config: any, dir: string, allowPending = false): Project {
  const { spec, root, read, write, checks } = config
  if (
    typeof root !== 'string' ||
    !root ||
    !Array.isArray(read) ||
    !Array.isArray(write) ||
    write.length < 1 ||
    write.length > 8 ||
    read.length > 16 ||
    !Array.isArray(checks) ||
    (!allowPending && !checks.length) ||
    checks.length > 50 ||
    !spec ||
    spec.lab ||
    spec.quick ||
    spec.review === false
  )
    throw Error('invalid_project')
  const files = [...read, ...write].map(safePath)
  if (files.some((f) => f.endsWith('.ts')) && !files.every((f) => f.endsWith('.ts')))
    throw Error('mixed_typescript')
  if (new Set(files.map((f) => f.toLowerCase())).size !== files.length) throw Error('policy')
  const names = new Set()
  for (const c of checks) {
    if (
      typeof c?.name !== 'string' ||
      !c.name.trim() ||
      c.name.length > 180 ||
      names.has(c.name) ||
      !files.includes(c.file) ||
      typeof c.fn !== 'string' ||
      !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(c.fn) ||
      !Array.isArray(c.args) ||
      (Object.hasOwn(c, 'async') && typeof c.async !== 'boolean') ||
      !Object.hasOwn(c, 'expected') ||
      JSON.stringify(c).length > 8000
    )
      throw Error('invalid_check')
    names.add(c.name)
  }
  return { spec, root: realpathSync(resolve(dir, root)), read, write, checks }
}
export function planChecks(p: Project, proposal: unknown) {
  if (
    !Array.isArray(proposal) ||
    proposal.length < 2 ||
    proposal.length > 10 ||
    JSON.stringify(proposal).length > 12000
  )
    throw Error('invalid_checks')
  const checks = [...p.checks]
  for (const c of proposal) {
    if (!c || !p.write.includes(c.file) || !Object.hasOwn(c, 'expected')) throw Error('invalid_checks')
    const { name, file, fn, args, expected } = c
    if (
      checks.some(
        (x) => x.file === file && x.fn === fn && JSON.stringify(x.args) === JSON.stringify(args)
      )
    )
      throw Error('duplicate_case')
    checks.push({
      name,
      file,
      fn,
      args,
      expected,
      ...(Object.hasOwn(c, 'async') ? { async: c.async } : {})
    })
  }
  return validateProject({ ...p, checks }, p.root).checks
}
function readSource(root: string, name: string, optional: boolean) {
  let file = root
  for (const part of safePath(name).split('/')) {
    file = join(file, part)
    const info = lstatSync(file, { throwIfNoEntry: false })
    if (!info && optional) return undefined
    if (!info || info.isSymbolicLink() || realpathSync(file) !== file) throw Error('policy')
  }
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 48000 || stat.nlink !== 1) throw Error('policy')
  const bytes = readFileSync(file)
  const code = bytes.toString('utf8')
  if (!Buffer.from(code).equals(bytes) || code.includes('\0')) throw Error('policy')
  return code
}
export function readModule(root: string, name: string): string {
  const source = readSource(root, name, false)
  if (source === undefined) throw Error('missing')
  return source
}
export function collect(p: Project) {
  const files: Files = {}
  for (const name of [...p.read, ...p.write]) {
    const code = readSource(p.root, name, p.write.includes(name))
    if (code !== undefined) files[name] = code
  }
  return files
}
export function hashFiles(files: Files) {
  return createHash('sha256')
    .update(JSON.stringify(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
    .digest('hex')
}
export function materialize(root: string, files: Files) {
  for (const [file, code] of Object.entries(files)) {
    const dest = join(root, safePath(file))
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, code, { flag: 'wx' })
  }
}
export function projectWorkspace(p: Project, folder: string, id: string) {
  const original = collect(p)
  if (p.interactive && (hashFiles(original) !== p.interactive.base || !p.spec.requireApproval))
    throw Error('conflict')
  const sources = p.interactive?.seed ?? original
  const criteria = p.checks.map((c) => c.name)
  let latest = { ...sources },
    revision = 0,
    changed: string[] = []
  mkdirSync(folder)
  materialize(join(folder, 'base'), original)
  function snapshot() {
    return { code: JSON.stringify(latest), version: hashFiles(latest) }
  }
  function unchanged() {
    if (hashFiles(collect(p)) !== hashFiles(original)) throw Error('conflict')
  }
  return {
    original,
    snapshot,
    unchanged,
    changedFiles: () => changed,
    definition: {
      checksDigest: () => contractHash(p),
      files: p.write,
      criteria,
      proposeChecks: !!p.interactive,
      restoredSteps: p.interactive?.restoredSteps,
      syncApproval() {
        if (p.interactive) criteria.splice(0, criteria.length, ...p.checks.map((c) => c.name))
      },
      context: { sources },
      validatePlan(output: any) {
        if (
          !Array.isArray(output.steps) ||
          !output.steps.length ||
          output.steps.length > 12 ||
          output.steps.some((s: unknown) => typeof s !== 'string' || !s.trim() || s.length > 800)
        )
          throw Error('invalid_plan')
        if (p.interactive && !p.interactive.restoredSteps) {
          p.checks = planChecks(p, output.checks)
          criteria.splice(0, criteria.length, ...p.checks.map((c) => c.name))
        }
      }
    },
    write(stage: Stage, change: any, token: string) {
      if (
        token !== id ||
        stage !== (revision ? 'repair' : 'build') ||
        change?.token !== id ||
        !Array.isArray(change.edits) ||
        !change.edits.length ||
        change.edits.length > p.write.length
      )
        throw Error('invalid_edit')
      unchanged()
      const next = { ...latest }
      const seen = new Set()
      for (const edit of change.edits) {
        if (
          !p.write.includes(edit?.path) ||
          seen.has(edit.path) ||
          typeof edit.code !== 'string' ||
          !edit.code.trim() ||
          Buffer.byteLength(edit.code) > 48000 ||
          edit.code.includes('\0')
        )
          throw Error('invalid_edit')
        seen.add(edit.path)
        next[edit.path] = edit.code
      }
      if (p.write.some((f) => !Object.hasOwn(next, f))) throw Error('invalid_edit')
      changed = p.write.filter((f) => next[f] !== latest[f])
      if (!changed.length && stage === 'build') throw Error('no_change')
      const dest = join(folder, 'revision-' + ++revision)
      mkdirSync(dest)
      materialize(dest, next)
      latest = next
      const ref = join(folder, hashFiles(next) + '.json')
      if (!existsSync(ref)) writeFileSync(ref, JSON.stringify(next), { flag: 'wx' })
      return hashFiles(next)
    },
    async check(version: string, signal: AbortSignal) {
      unchanged()
      const folderPath = join(folder, 'revision-' + revision)
      const candidate = collect({ ...p, root: realpathSync(folderPath) })
      if (version !== hashFiles(candidate)) throw Error('conflict')
      const report = await checkModules(candidate, p.checks, signal)
      if (hashFiles(collect({ ...p, root: realpathSync(folderPath) })) !== version)
        throw Error('conflict')
      return report
    },
    result: () => ({ ...latest })
  }
}
export async function checkModules(
  candidate: Files,
  checks: Case[],
  signal: AbortSignal
): Promise<Report> {
  const version = hashFiles(candidate)
  signal.throwIfAborted()
  const worker = fileURLToPath(new URL('./project-check.mjs', import.meta.url))
  const resolver = fileURLToPath(new URL('./module-path.mjs', import.meta.url))
  const modules = fileURLToPath(new URL('../node_modules', import.meta.url))
  const output = await new Promise<string>((accept, reject) => {
    const child = execFile(
      process.execPath,
      [
        '--permission',
        '--allow-fs-read=' + modules,
        '--allow-fs-read=' + resolver,
        '--max-old-space-size=256',
        worker
      ],
      { windowsHide: true, env: {}, signal, timeout: 12000, maxBuffer: 64000, encoding: 'utf8' },
      (error, stdout) => (error ? reject(Error('verification_error')) : accept(stdout))
    )
    child.stdin?.on('error', () => reject(Error('verification_error')))
    child.stdin?.end(JSON.stringify({ files: candidate, checks }))
  })
  const result = JSON.parse(output)
  if (
    result.count !== checks.length ||
    !checks.length ||
    !Array.isArray(result.failures) ||
    result.passed !== (result.failures.length === 0) ||
    result.failures.some((name: unknown) => !checks.some((c) => c.name === name))
  )
    throw Error('verification_error')
  return { ...result, version } as Report
}
