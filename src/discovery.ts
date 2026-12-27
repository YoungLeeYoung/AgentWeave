import { posix } from 'node:path'
import { safePath } from './project.ts'
import { moduleIndex, suggest } from './module-index.ts'

export type Discovery = { root: string; listed: string[]; task: string; limited: boolean }
type Selection = { write: string[]; create: string[]; source: string }
type Clarify = { options: string[]; reason: string }

// Local discovery never returns source or executes project code. Explicit file paths
// take precedence. An unresolved tie must be decided in the originating session.
export async function discover({
  root,
  listed,
  task,
  limited
}: Discovery): Promise<Selection | Clarify> {
  const write = new Set<string>(),
    create = new Set<string>()
  const clarify = (reason: string, options: string[] = []) => ({ reason, options: options.slice(0, 12) })
  const paths = task.matchAll(
    /(?<![a-zA-Z0-9_./\\:-])(\+?)([\w-]+(?:\/[\w-]+)*(?:\.[\w-]+)*\.(?:mjs|js|ts))(?![\w/\\-])/g
  )
  for (const match of paths) {
    const [, prefix, file] = match
    try {
      safePath(file)
    } catch {
      return clarify('路径格式不支持')
    }
    const isNew =
      prefix === '+' || /(?:新建|新增|创建|\bcreate|\badd)\s*["'“]*$/i.test(task.slice(0, match.index))
    const matches = file.includes('/')
      ? listed.filter((f) => f === file)
      : listed.filter((f) => posix.basename(f) === file)
    if (isNew) {
      if (listed.some((f) => f.toLowerCase() === file.toLowerCase()))
        return clarify('新增路径已存在', [file])
      create.add(file)
    } else if (matches.length === 1) write.add(matches[0])
    else
      return clarify(
        matches.length ? '文件同名，请指定相对路径' : '未找到该文件。新增路径请在前面加 +',
        matches
      )
  }
  const result = (source: string): Selection | Clarify => {
    const all = [...write, ...create]
    if (all.length > 8 || new Set(all.map((f) => f.endsWith('.ts'))).size > 1)
      return clarify('范围过大或混用语言', all)
    return { write: [...write], create: [...create], source }
  }
  if (write.size) return result('相对路径或文件名')
  if (limited || listed.length > 200) return clarify('工程较大，请按路径指定入口')
  const tokens = new Set(task.match(/[a-zA-Z_$][\w$]*/g) ?? [])
  const { entries, skipped, partial } = await moduleIndex(root, listed)
  if (partial) return clarify('工程较大，请按路径指定入口')
  if (skipped) return clarify('有模块无法安全读取，请指定路径')
  if (tokens.size) {
    const hits = new Map<string, Set<string>>()
    for (const { file, names } of entries.values())
      for (const name of names) {
        if (!tokens.has(name)) continue
        if (!hits.has(name)) hits.set(name, new Set())
        hits.get(name)!.add(file)
      }
    for (const files of hits.values()) {
      if (files.size > 1) return clarify('多个文件导出同名成员', [...files])
      files.forEach((f) => write.add(f))
    }
    if (write.size) return result('需求中的导出名称')
  }
  if (!create.size && listed.length === 1) {
    write.add(listed[0])
    return result('唯一模块')
  }
  if (create.size) return result('明确指定的新文件')
  const ranked = suggest(entries, task)
  if (ranked.length)
    return clarify('未识别唯一入口，以下为文件名、导出或注释匹配候选，请用编号选择', ranked)
  return clarify('未识别唯一入口，请用编号选择', listed)
}
