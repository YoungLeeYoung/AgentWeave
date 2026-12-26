import { existsSync, readdirSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
export function gitBinary() {
  if (process.platform !== 'win32') return 'git'
  const paths = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  for (const dir of paths) {
    const path = join(dir, 'git.exe')
    if (existsSync(path)) return path
  }
  const home = join(homedir(), 'AppData', 'Local', 'GitHubDesktop')
  if (existsSync(home)) {
    const versions = readdirSync(home)
      .filter((v) => /^app-\d+(\.\d+)+$/.test(v))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    for (const v of versions) {
      const path = join(home, v, 'resources/app/git/cmd/git.exe')
      if (existsSync(path)) return path
    }
  }
  throw Error('git_unavailable')
}
