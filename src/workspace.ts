import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import type { Stage } from './core.ts'
import { selectRule } from './rules.ts'
const digest = (code: string) => createHash('sha256').update(code).digest('hex')
export function createWorkspace(root: string, id: string, ruleName?: string) {
  const rule = selectRule(ruleName)
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('id')
  const path = join(root, id)
  mkdirSync(path)
  const file = join(path, 'score.mjs')
  let previous = ''
  function snapshot() {
    const code = readFileSync(file, 'utf8')
    return { code, version: digest(code) }
  }
  return {
    snapshot,
    write(stage: Stage, change: any, token: string) {
      if (
        stage !== (previous ? 'repair' : 'build') ||
        change?.file !== 'score.mjs' ||
        token !== id ||
        change.token !== token ||
        typeof change.pauseGuard !== 'boolean'
      )
        throw Error('policy')
      if (previous && snapshot().version !== previous) throw Error('conflict')
      // Only trusted templates can become executable code.
      const code =
        '// ' +
        id +
        '\nexport function score(points, action, paused=false) {\n' +
        '  if (action === "restart") return 0\n' +
        '  return action === "catch"' +
        (change.pauseGuard ? ' && !paused' : '') +
        ' ? ' +
        rule.expression +
        ' : points\n}\n'
      if (digest(code) === previous) return previous
      writeFileSync(file, code, { flag: previous ? 'w' : 'wx' })
      previous = digest(code)
      writeFileSync(join(path, previous + '.txt'), code, { flag: 'wx' })
      return previous
    },
    async check(version: string, signal: AbortSignal) {
      if (previous !== version || snapshot().version !== version) throw Error('changed')
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          '--permission',
          '--allow-fs-read=' + file,
          fileURLToPath(new URL('./verify.mjs', import.meta.url)),
          file,
          rule.name,
          version
        ],
        { timeout: 5000, signal, windowsHide: true, env: {} }
      )
      return { ...JSON.parse(stdout), version }
    }
  }
}
