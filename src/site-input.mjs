import { lstatSync, realpathSync, readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join, parse, relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'

// The selected directory is read only. Markup never supplies a path to the filesystem.
export function siteInput(directory) {
  if (!isAbsolute(directory) || /^[/\\]{2}/.test(directory) || directory.includes('\0'))
    throw Error('web_input')
  const root = resolve(directory)
  if (root === parse(root).root || relative(realpathSync(root), root) || !lstatSync(root).isDirectory())
    throw Error('web_input')
  const entries = new Set(readdirSync(root))
  const source = {}
  const read = (name) => {
    const file = join(root, name),
      stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 96000 || relative(realpathSync(file), file))
      throw Error('web_input')
    const value = new TextDecoder('utf8', { fatal: true }).decode(readFileSync(file))
    if (value.includes('\0')) throw Error('web_input')
    source[name] = value
    return value
  }
  if (['body.html', 'style.css', 'app.js'].every((f) => entries.has(f))) {
    for (const name of ['body.html', 'style.css', 'app.js']) read(name)
  } else {
    if (!entries.has('index.html')) throw Error('web_input')
    const html = read('index.html')
    if (!html.trim() || /<(?:iframe|base|object|embed)\b/i.test(html)) throw Error('web_input')
    const tags = html.replace(/<!--[\s\S]*?-->/g, '').match(/<(?:link|script)\b[^>]*>/gi) ?? []
    for (const tag of tags) {
      const script = /^<script/i.test(tag)
      if (script && /\stype\s*=\s*["']?module/i.test(tag)) throw Error('web_input')
      if (script && !/\ssrc\s*=/i.test(tag)) continue
      if (!script && !/\srel\s*=\s*["']?stylesheet\b/i.test(tag)) continue
      const name = tag.match(
        script
          ? /\ssrc\s*=\s*["'](?:\.\/)?(app|script|main|index)\.js["']/i
          : /\shref\s*=\s*["'](?:\.\/)?(style|styles|main|index)\.css["']/i
      )?.[1]
      if (!name) throw Error('web_input')
      const file = name + (script ? '.js' : '.css')
      if (!entries.has(file)) throw Error('web_input')
      if (!Object.hasOwn(source, file)) read(file)
    }
  }
  if (
    Object.keys(source).length > 5 ||
    Object.values(source).reduce((n, v) => n + Buffer.byteLength(v), 0) > 160000
  )
    throw Error('web_input')
  return {
    source,
    origin: {
      root,
      files: Object.keys(source),
      digest: createHash('sha256').update(JSON.stringify(source)).digest('hex')
    }
  }
}
