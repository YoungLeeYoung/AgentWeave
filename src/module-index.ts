import { posix } from 'node:path'
import { localModule } from './module-path.mjs'
import { readModule } from './project.ts'

type Entry = {
  file: string
  names: string[]
  imports: string[]
  usedBy: string[]
  unresolved: number
  terms: Set<string>
}
const tokenize = (text: string) =>
  new Set(
    text
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]{3,}|[\p{Script=Han}]{2,}/gu) ?? []
  )
function keywords(text: string) {
  const out = new Set<string>()
  for (const term of tokenize(text)) {
    if (/^[a-z0-9]/.test(term)) out.add(term)
    else for (let i = 1; i < term.length; i++) out.add(term.slice(i - 1, i + 1))
  }
  return out
}

// Keep local text out of the result sent to DSH. Do not resolve packages or load tsconfig.
export async function moduleIndex(root: string, listed: string[]) {
  const { default: ts } = await import('typescript')
  const visible = new Set(listed),
    entries = new Map<string, Entry>()
  let size = 0,
    skipped = 0
  for (const file of listed.slice(0, 200)) {
    let text: string
    try {
      text = readModule(root, file)
    } catch {
      skipped++
      continue
    }
    size += text.length
    if (size > 2_000_000) break
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false)
    const names = new Set<string>(),
      imports = new Set<string>()
    let unresolved = 0,
      docs = ''
    for (const s of tree.statements) {
      if (ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) {
        const node = s.moduleSpecifier
        if (node) {
          const dep = ts.isStringLiteral(node) ? localModule(file, node.text, visible) : undefined
          if (dep) imports.add(dep)
          else unresolved++
        }
      }
      if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause)) {
        for (const e of s.exportClause.elements)
          if (!s.isTypeOnly && !e.isTypeOnly) names.add(e.name.text)
      }
      if (
        !ts.canHaveModifiers(s) ||
        !ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      )
        continue
      if (ts.isFunctionDeclaration(s) && s.name) names.add(s.name.text)
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations)
          if (ts.isIdentifier(d.name)) names.add(d.name.text)
      docs += ' ' + text.slice(s.getFullStart(), s.getStart(tree)).slice(-600)
    }
    const terms = keywords([posix.basename(file, posix.extname(file)), ...names, docs].join(' '))
    entries.set(file, { file, names: [...names], imports: [...imports], usedBy: [], unresolved, terms })
  }
  for (const e of entries.values()) for (const dep of e.imports) entries.get(dep)?.usedBy.push(e.file)
  return { entries, skipped, partial: entries.size + skipped < listed.length }
}

export function suggest(entries: Map<string, Entry>, task: string) {
  const words = keywords(task)
  return [...entries.values()]
    .map((e) => ({ file: e.file, score: [...words].filter((w) => e.terms.has(w)).length }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((m) => m.file)
}

export async function projectMap(root: string, listed: string[], filter: string, page: number) {
  const { entries, partial, skipped } = await moduleIndex(root, listed)
  const needle = filter.toLowerCase()
  const hits = [...entries.values()].filter(
    (e) =>
      !needle ||
      [e.file, ...e.names].some((n) => n.toLowerCase().includes(needle)) ||
      e.terms.has(needle)
  )
  const numbers = (paths: string[]) => paths.slice(0, 12).map((f) => listed.indexOf(f) + 1)
  const rows = hits.slice((page - 1) * 12, page * 12).map((e) => ({
    number: listed.indexOf(e.file) + 1,
    file: e.file,
    names: e.names.filter((n) => /^[\p{L}_$][\p{L}\p{N}_$]{0,60}$/u.test(n)).slice(0, 10),
    imports: numbers(e.imports),
    usedBy: numbers(e.usedBy),
    unresolved: e.unresolved
  }))
  return { rows, partial, skipped, total: hits.length, page, filter }
}
