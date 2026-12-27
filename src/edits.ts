import type { Files } from './project.ts'

// Every anchor refers to the same immutable input. Never fuzzy-match, interpret a
// replacement as a regex, or let one model edit change where another will land.
export function expandEdits(
  files: Files,
  writable: string[],
  response: Record<string, unknown>,
  maxBytes = 48000
): Files {
  const { edits } = response
  if (Object.keys(response).length !== 1 || !Array.isArray(edits) || !edits.length || edits.length > 32)
    throw Error('invalid_edit')
  const result: Files = {}
  const grouped = new Map<string, { start: number; end: number; text: string }[]>()
  for (const edit of edits) {
    if (
      !edit ||
      typeof edit !== 'object' ||
      Object.keys(edit).length !== 3 ||
      !writable.includes(edit.path) ||
      typeof edit.find !== 'string' ||
      typeof edit.replace !== 'string' ||
      edit.replace.includes('\0') ||
      edit.find === edit.replace
    )
      throw Error('invalid_edit')
    const path = edit.path,
      source = files[path] ?? ''
    const chunks = grouped.get(path) ?? []
    const crlf = source.includes('\r\n') && !/(^|[^\r])\n/.test(source)
    const normalize = (s: string) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s)
    const find = normalize(edit.find)
    if (!source.length) {
      if (find !== '' || chunks.length) throw Error('invalid_edit')
    } else if (!find.trim()) throw Error('invalid_edit')
    const start = source.indexOf(find)
    if (start < 0 || source.lastIndexOf(find) !== start) throw Error('ambiguous_edit')
    chunks.push({ start, end: start + find.length, text: normalize(edit.replace) })
    grouped.set(path, chunks)
  }
  for (const path of writable) {
    const source = files[path] ?? ''
    let code = '',
      cursor = 0
    for (const item of (grouped.get(path) ?? []).sort((a, b) => a.start - b.start)) {
      if (item.start < cursor) throw Error('overlapping_edit')
      code += source.slice(cursor, item.start) + item.text
      cursor = item.end
    }
    code += source.slice(cursor)
    if (!code.trim() || Buffer.byteLength(code) > maxBytes) throw Error('invalid_edit')
    result[path] = code
  }
  return result
}
