import { localModule } from './module-path.mjs'
import { collect, hashFiles, validateProject, type Project } from './project.ts'

// Only follow explicit relative imports among modules the user could see in /weave open.
// Parse syntax locally. Never evaluate a module or load repository compiler settings.
export async function includeImports(p: Project, listed: string[]): Promise<Project> {
  const visible = new Set(listed)
  const { default: ts } = await import('typescript')
  const selected = new Set([...p.write, ...p.read])
  const manifest = new Set([...visible, ...selected])
  const initial = collect(p)
  if (!p.interactive || hashFiles(initial) !== p.interactive.base) throw Error('source_changed')
  const queue = Object.keys(initial)
  const read = p.read.slice()
  let size = 0
  for (const path of queue) {
    if (!visible.has(path)) throw Error('unknown_import')
    const text = initial[path] ?? collect({ ...p, read: [path], write: [] })[path]
    initial[path] = text
    size += text.length
    if (size > 80000) throw Error('scope_size')
    const tree = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false)
    for (const statement of tree.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
      const node = statement.moduleSpecifier
      if (!node) continue
      if (!ts.isStringLiteral(node) || !/^\.\.?\//.test(node.text)) throw Error('external_import')
      const file = localModule(path, node.text, manifest)
      if (!file) throw Error('unknown_import')
      if (selected.has(file)) continue
      if (!visible.has(file)) throw Error('unknown_import')
      if (read.length >= 16) throw Error('scope_size')
      read.push(file)
      selected.add(file)
      queue.push(file)
    }
  }
  const expanded = validateProject({ ...p, read }, p.root, true)
  return { ...expanded, interactive: { base: hashFiles(initial) } }
}
