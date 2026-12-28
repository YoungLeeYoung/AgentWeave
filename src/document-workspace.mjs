import { open, lstat, realpath } from 'node:fs/promises'
import { join, resolve, relative, parse } from 'node:path'

// Adapters provide a verified, user-selected workspace. Model output never selects a directory.
export function documentName(value, ext) {
  if (
    typeof value !== 'string' ||
    !['.md', '.txt'].includes(ext) ||
    !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()（）-]{0,89}\.(txt|md)$/iu.test(value) ||
    /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *\./i.test(value) ||
    !value.toLowerCase().endsWith(ext) ||
    Buffer.byteLength(value) > 240
  )
    throw Error('invalid_name')
  return value
}

export function requestedName(task, ext) {
  const quoted = task.match(/["“「《']([^"”」》'\r\n]+\.(?:txt|md))["”」》']/i)
  const named = task.match(
    /(?:命名为|文件名为|名为|叫做|叫|保存为|文件名[：:])\s*([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.(?:md|txt))(?![a-z0-9])/iu
  )
  const token = task.match(
    /(?:新建|创建|生成|写入|[\s:：])(?:一个|一份)?([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.(?:md|txt))(?![a-z0-9])/iu
  )
  const bare = task.match(/^([\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.(?:md|txt))(?=$|[\s,，：:])/iu)
  const value = quoted?.[1] ?? named?.[1] ?? token?.[1] ?? bare?.[1]
  if (!value || /^(?:一个|一份|个|一个新的|新的|文件)\./.test(value)) return
  return documentName(value, ext)
}

export function documentPrompt(task, ext, name) {
  return {
    schema: { name: 'string', content: 'string' },
    prompt: [
      'Create one UTF-8 document. Return JSON with fields name and content. No tools or commands.',
      name
        ? 'Use this exact filename: ' + name
        : 'Choose a concise descriptive filename based on the subject of this request in its language. Use only letters, digits, underscores or hyphens in the stem. End with ' +
          ext +
          '. No directories.',
      'Task: ' + task
    ].join('\n')
  }
}

async function checkRoot(root) {
  if (
    !root ||
    resolve(root) !== root ||
    parse(root).root === root ||
    /^[/\\]{2}/.test(root) ||
    relative(root, await realpath(root)) ||
    !(await lstat(root)).isDirectory()
  )
    throw Error('directory')
}

export async function suggestDocument(root, name, ext) {
  await checkRoot(root)
  documentName(name, ext)
  const stem = name.slice(0, -ext.length)
  for (let n = 1; n <= 1000; n++) {
    const candidate =
      n === 1 ? name : documentName(Array.from(stem).slice(0, 76).join('') + '-' + n + ext, ext)
    try {
      await lstat(join(root, candidate))
    } catch (error) {
      if (error.code === 'ENOENT') return candidate
      throw error
    }
  }
  throw Error('too_many_files')
}

export async function createDocument(root, name, ext, content, valid) {
  documentName(name, ext)
  if (typeof content !== 'string' || !content.trim() || content.length > 32000 || content.includes('\0'))
    throw Error('invalid_content')
  await checkRoot(root)
  if (!valid()) throw Error('stale')
  const file = join(root, name)
  const handle = await open(file, 'wx+', 0o600)
  try {
    const bytes = Buffer.from(content)
    await handle.writeFile(bytes)
    await handle.sync()
    const copy = Buffer.alloc(bytes.length)
    const { bytesRead } = await handle.read(copy, 0, copy.length, 0)
    const stat = await handle.stat({ bigint: true })
    const entry = await lstat(file, { bigint: true })
    if (
      bytesRead !== bytes.length ||
      !bytes.equals(copy) ||
      entry.dev !== stat.dev ||
      entry.ino !== stat.ino ||
      !entry.isFile() ||
      stat.nlink !== 1n ||
      stat.size !== BigInt(bytes.length)
    )
      throw Error('verification')
    return file
  } finally {
    await handle.close()
  }
}
