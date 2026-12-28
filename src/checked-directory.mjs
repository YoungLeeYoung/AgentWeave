import * as fs from 'node:fs/promises'
import * as paths from 'node:path'

// Windows native realpath expands short names and drive aliases that realpathSync
// (used by the project loader) retains. Never accept aliasing through a link.
export async function checkedDirectory(raw) {
  const path = paths.resolve(raw)
  const drive = paths.parse(path).root
  if (path === drive || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(raw)))
    throw Error('directory')
  let cursor = drive
  for (const part of path.slice(drive.length).split(paths.sep)) {
    cursor = paths.join(cursor, part)
    const info = await fs.lstat(cursor)
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error('directory')
  }
  const native = await fs.realpath(path)
  if (native === paths.parse(native).root || /^[/\\]{2}/.test(native)) throw Error('directory')
  if (paths.relative(native, path)) {
    if (process.platform !== 'win32') throw Error('directory')
    const a = await fs.stat(path, { bigint: true })
    const b = await fs.stat(native, { bigint: true })
    if (!a.ino || a.dev !== b.dev || a.ino !== b.ino) throw Error('directory')
  }
  return path
}
