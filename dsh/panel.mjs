import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { once } from 'node:events'

async function openBrowser(url) {
  const exe =
    process.platform === 'win32'
      ? [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
          .filter(Boolean)
          .map((base) => join(base, 'Microsoft/Edge/Application/msedge.exe'))
          .find(existsSync)
      : process.platform === 'darwin'
        ? '/usr/bin/open'
        : '/usr/bin/xdg-open'
  if (!exe) throw Error('browser')
  const child = spawn(exe, [url], { shell: false, stdio: 'ignore', windowsHide: true, detached: true })
  await once(child, 'spawn')
  child.unref()
}

// One ephemeral server per DSH session. The capability stays in the URL fragment
// until the local UI moves it into tab-scoped storage. No session ID in URLs.
export async function launchPanel(handle, open = openBrowser, parent) {
  if (
    parent &&
    parent !== 'dsh-app://app' &&
    !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(parent)
  )
    throw Error('invalid panel parent')
  const assets = new Map(
    [
      ['/', 'html'],
      ['/panel.css', 'css'],
      ['/panel.js', 'javascript']
    ].map(([path, type]) => [
      path,
      {
        type: type === 'javascript' ? 'application/javascript' : 'text/' + type,
        body: readFileSync(new URL(path === '/' ? 'panel.html' : path.slice(1), import.meta.url))
      }
    ])
  )
  const key = randomBytes(32).toString('hex')
  let preview
  let origin,
    last = Date.now(),
    busy = false,
    closed = false
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 10000 }, async (req, res) => {
    const send = (status, value, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors " +
          (parent || "'none'") +
          "; base-uri 'none'; form-action 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin'
      })
      res.end(Buffer.isBuffer(value) ? value : JSON.stringify(value))
    }
    if (closed || 'http://' + req.headers.host !== origin) return send(403, {})
    // One-use frame URL. Never serve generated code with the panel's origin privileges.
    if (
      preview &&
      req.method === 'GET' &&
      req.url === preview.path &&
      req.headers['sec-fetch-dest'] === 'iframe' &&
      Date.now() < preview.expires
    ) {
      const { html } = preview
      preview = undefined
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'self' " +
          (parent || '') +
          "; base-uri 'none'; form-action 'none'"
      })
      return res.end(html)
    }
    const asset = assets.get(req.url)
    if (req.method === 'GET' && asset) return send(200, asset.body, asset.type)
    if (
      req.url !== '/api' ||
      req.method !== 'POST' ||
      req.headers.origin !== origin ||
      req.headers.authorization !== 'Bearer ' + key ||
      req.headers['content-type'] !== 'application/json'
    )
      return send(403, {})
    let lock = false
    try {
      let size = 0
      const chunks = []
      for await (const chunk of req) {
        if ((size += chunk.length) > 32768) return send(413, {})
        chunks.push(chunk)
      }
      const data = JSON.parse(Buffer.concat(chunks).toString())
      if (!data || typeof data.op !== 'string') return send(400, {})
      last = Date.now()
      if (data.op !== 'state') {
        if (busy) return send(409, { error: '上一项操作尚未结束，请稍后再试。' })
        lock = busy = true
      }
      if (data.op === 'play') {
        const result = await handle({ ...data, op: 'download' })
        if (!result.html) return send(400, { error: result.error || '无法加载试玩。' })
        preview = {
          path: '/play/' + randomBytes(32).toString('hex'),
          html: result.html,
          expires: Date.now() + 15000
        }
        return send(200, { path: preview.path })
      }
      send(200, await handle(data))
    } catch {
      send(400, { error: '操作未完成，请刷新状态并检查 DSH 会话。' })
    } finally {
      if (lock) busy = false
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  const close = () => {
    if (closed) return
    closed = true
    clearInterval(timer)
    server.close()
    server.closeAllConnections()
  }
  const timer = setInterval(() => {
    if (Date.now() - last > 30 * 60000) close()
  }, 60000)
  timer.unref()
  server.unref()
  try {
    await open(origin + '/#' + key)
  } catch (e) {
    close()
    throw e
  }
  return close
}
