import { posix } from 'node:path'

// Virtual names only. Use the same rule for DSH discovery and guest module identity.
// Never look for package metadata or probe files outside the supplied manifest.
export function localModule(from, specifier, visible) {
  if (!/^\.\.?\//.test(specifier) || /[\\?#:\0]/.test(specifier)) return
  const path = posix.join(posix.dirname(from), specifier)
  if (path === '..' || path.startsWith('../') || posix.isAbsolute(path)) return
  if (from.endsWith('.ts')) {
    if (path.endsWith('.js')) {
      const ts = path.slice(0, -3) + '.ts'
      if (visible.has(ts) && !visible.has(path)) return ts
      return
    }
    if (path.endsWith('.ts')) return visible.has(path) ? path : undefined
    const candidates = [path + '.ts', posix.join(path, 'index.ts')].filter((p) => visible.has(p))
    if (candidates.length === 1) return candidates[0]
    return
  }
  return visible.has(path) ? path : undefined
}
