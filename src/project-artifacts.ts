import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { join, parse, resolve, sep } from 'node:path'
import { hashFiles, safePath, type Files } from './project.ts'
import type { ArtifactReader } from './artifacts.ts'

// Only host-generated names are used. Check each directory including junctions.
function checkedFile(root: string, id: string, name: string) {
  const dir = resolve(root, id)
  let cursor = parse(dir).root
  if (process.platform === 'win32' && !/^[a-z]:[\\/]$/i.test(cursor)) throw Error('policy')
  for (const part of dir.slice(cursor.length).split(sep)) {
    cursor = join(cursor, part)
    const info = lstatSync(cursor)
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error('policy')
  }
  const stat = lstatSync(join(dir, name), { bigint: true })
  if (!stat.isFile() || stat.nlink !== 1n || !stat.ino || stat.size > 8n * 1024n * 1024n)
    throw Error('policy')
  return stat
}
function readBounded(root: string, id: string, name: string) {
  const before = checkedFile(root, id, name)
  const fd = openSync(
    resolve(root, id, name),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const verify = (s: typeof before) => {
      if (
        !s.isFile() ||
        s.nlink !== 1n ||
        s.dev !== before.dev ||
        s.ino !== before.ino ||
        s.size !== before.size ||
        s.ctimeNs !== before.ctimeNs
      )
        throw Error('conflict')
    }
    verify(fstatSync(fd, { bigint: true }))
    const bytes = Buffer.alloc(Number(before.size))
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!n) throw Error('conflict')
      offset += n
    }
    verify(fstatSync(fd, { bigint: true }))
    verify(checkedFile(root, id, name))
    return bytes
  } finally {
    closeSync(fd)
  }
}

export function projectReader(root: string, id: string): ArtifactReader<Files> {
  return {
    digest: hashFiles,
    read(ref) {
      if (
        ref.id !== 'workspace' ||
        typeof id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(id) ||
        typeof ref.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(ref.sha256)
      )
        throw Error('invalid reference')
      let files
      try {
        const bytes = readBounded(root, id, ref.sha256 + '.json')
        files = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('missing_artifact')
        if (error instanceof SyntaxError || error instanceof TypeError) throw Error('conflict')
        throw error
      }
      if (!files || typeof files !== 'object' || Array.isArray(files)) throw Error('conflict')
      const names = Object.keys(files)
      if (names.length > 24 || new Set(names.map((n) => n.toLowerCase())).size !== names.length)
        throw Error('policy')
      for (const name of names) {
        const code = files[safePath(name)]
        if (
          typeof code !== 'string' ||
          code.includes('\0') ||
          Buffer.byteLength(code) > 48000 ||
          !code.isWellFormed()
        )
          throw Error('policy')
      }
      return files
    }
  }
}

// Historical host reads remain available for audit, feedback and delivery.
export function projectSnapshot(root: string, id: string, version: string): Files {
  const files = projectReader(root, id).read({ id: 'workspace', sha256: version })
  if (hashFiles(files) !== version) throw Error('conflict')
  return files
}
