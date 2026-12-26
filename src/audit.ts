import { gitBinary } from './git.ts'
import { mkdtempDisposableSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { materialize, type Files } from './project.ts'

// Only verified snapshots enter these two scratch directories. The user's index stays untouched.
export async function diffSnapshots(before: string | undefined, after: string) {
  return diffFiles(before === undefined ? {} : { 'score.mjs': before }, { 'score.mjs': after })
}
export async function diffFiles(before: Files, after: Files) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), 'agentweave-diff-'))
  try {
    for (const dir of ['before', 'after']) mkdirSync(join(scratch.path, dir))
    materialize(join(scratch.path, 'before'), before)
    materialize(join(scratch.path, 'after'), after)
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: scratch.path,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_CEILING_DIRECTORIES: tmpdir()
    }
    try {
      const result = await promisify(execFile)(
        gitBinary(),
        [
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.abbrev=7',
          'diff',
          '--no-index',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--',
          'before',
          'after'
        ],
        { cwd: scratch.path, env, timeout: 4000, windowsHide: true, encoding: 'utf8' }
      )
      return result.stdout
    } catch (error) {
      const failure = error as { code?: number; stdout?: string }
      if (failure.code === 1 && failure.stdout?.startsWith('diff --git ')) {
        const copy = join(scratch.path, 'replay')
        mkdirSync(copy)
        materialize(copy, before)
        const patch = join(scratch.path, 'changes.patch')
        writeFileSync(patch, failure.stdout, { flag: 'wx' })
        await promisify(execFile)(
          gitBinary(),
          ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '-p2', patch],
          { cwd: copy, env, timeout: 4000, windowsHide: true }
        )
        for (const [path, code] of Object.entries(after)) {
          if (!readFileSync(join(copy, path)).equals(Buffer.from(code))) throw Error('patch_mismatch')
        }
        return failure.stdout
      }
      throw Error('git_unavailable')
    }
  } finally {
    scratch.remove()
  }
}
