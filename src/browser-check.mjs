import { chromium } from 'playwright-core'
import { createHash } from 'node:crypto'

export function siteIssue({ html, css, js }) {
  for (const [key, value] of Object.entries({ html, css, js }))
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      Buffer.byteLength(value) > 96000 ||
      value.includes('\0')
    )
      return key
  if (/<\/style/i.test(css)) return 'style_tag'
  if (/<\/script/i.test(js)) return 'script_tag'
  if (/<\s*(script|iframe|object|embed|base|meta|link|frame)\b/i.test(html)) return 'html_tag'
}
export function renderSite({ html, css, js }) {
  if (siteIssue({ html, css, js })) throw Error('invalid_edit')
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'; connect-src 'none'; worker-src 'none'"
  const inner =
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '"><style>' +
    css +
    '</style><body>' +
    html +
    '<script>' +
    js +
    '</script></body>'
  const quoted = inner
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return (
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="frame-src &apos;none&apos;; object-src &apos;none&apos;"><title>AgentWeave · 本地预览</title><style>body{margin:0}iframe{display:block;border:0;width:100%;height:100dvh}</style><iframe title="Web app" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="' +
    quoted +
    '"></iframe></html>'
  )
}
export const basic = ['页面可见', '运行无异常', '手机宽度无横向溢出']
// Canonicalize only model spelling variants. The execution allowlist stays strict.
export function plannerActions(value) {
  if (!Array.isArray(value)) throw Error('invalid_checks')
  const keys = new Map([
    ['左', 'ArrowLeft'],
    ['右', 'ArrowRight'],
    ['上', 'ArrowUp'],
    ['下', 'ArrowDown'],
    ['空格', 'Space'],
    ['回车', 'Enter']
  ])
  for (const name of [
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'Enter',
    'Space',
    'Escape',
    'Backspace'
  ]) {
    keys.set(name.toLowerCase(), name)
    if (name.startsWith('Arrow')) keys.set(name.slice(5).toLowerCase(), name)
  }
  return validateActions(
    value.map((raw) => {
      if (typeof raw !== 'string' || raw.length > 100) return raw
      const s = raw.trim()
      if (/^click\s*[:：]\s*#/i.test(s)) return s.replace(/^click\s*[:：]\s*/i, 'click:')
      const key = s.replace(/^(key|press|按键)\s*[:：]\s*/i, '').toLowerCase()
      return keys.get(key) ?? key
    })
  )
}
export function validateActions(actions) {
  if (!Array.isArray(actions) || !actions.length || actions.length > 5) throw Error('invalid_checks')
  return actions.map((a) => {
    if (
      typeof a !== 'string' ||
      !(
        /^(?:ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Space|Enter|Backspace|Escape|[a-z0-9])$/.test(a) ||
        /^click:#[A-Za-z][\w-]{0,60}$/.test(a)
      )
    )
      throw Error('invalid_checks')
    return a
  })
}
export function userCheck(task) {
  const lines = task.split(/\r?\n|[；;](?=\s*验收[:：])/).filter((line) => /^\s*验收[:：]/.test(line))
  if (!lines.length) return
  const match = lines.at(-1).match(/^\s*验收[:：]\s*(.+?)\s*=>\s*(#[a-zA-Z][\w-]{0,60})\s*=\s*(.+?)\s*$/)
  if (!match || !match[3].trim() || match[3].length > 120) throw Error('web_assertion')
  try {
    const actions = validateActions(match[1].trim().split(/\s+/))
    return {
      actions,
      selector: match[2],
      text: match[3].trim(),
      label: '操作后 ' + match[2] + ' 显示 ' + match[3].trim()
    }
  } catch {
    throw Error('web_assertion')
  }
}
export function webCriteria(expected) {
  return [...basic, '交互后画面变化', ...(expected ? [expected.label] : [])]
}
export async function checkSite(site, actions, signal, saveScreenshot, expected) {
  validateActions(actions)
  signal.throwIfAborted()
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000
  })
  const close = () => browser.close().catch(() => {})
  const timer = setTimeout(close, 18000)
  signal.addEventListener('abort', close, { once: true })
  try {
    signal.throwIfAborted()
    const context = await browser.newContext({
      offline: true,
      acceptDownloads: false,
      viewport: { width: 1100, height: 780 }
    })
    let errors = 0
    const url = 'https://preview.invalid/'
    let loaded = false
    await context.route('**/*', (r) => {
      if (!loaded && r.request().url() === url && r.request().isNavigationRequest()) {
        loaded = true
        return r.fulfill({ contentType: 'text/html; charset=utf-8', body: site })
      }
      errors++
      return r.abort()
    })
    await context.routeWebSocket('**/*', (ws) => {
      errors++
      return ws.close()
    })
    const page = await context.newPage()
    page.on('pageerror', () => errors++)
    page.on('dialog', (d) => {
      errors++
      void d.dismiss().catch(() => {})
    })
    page.on('framenavigated', (f) => {
      if (!['about:srcdoc', 'about:blank', url].includes(f.url())) errors++
    })
    page.setDefaultTimeout(2500)
    await page.goto(url)
    await page.waitForTimeout(220)
    const frame = page.frames()[1]
    if (!frame) throw Error('verification_error')
    const visible = await frame.evaluate(
      () =>
        !!document.body &&
        (!!document.body.innerText.trim() ||
          [...document.querySelectorAll('canvas,svg,img')].some((el) => el.getClientRects().length > 0))
    )
    await page.mouse.move(1099, 779)
    const shot = () => page.screenshot({ timeout: 2500 })
    // Focus rings and hover transitions alone are not application updates.
    // Hash in the isolated page so no page text is added to diagnostics.
    const readState = () =>
      frame.evaluate(() => {
        if (document.querySelector('canvas')) return null
        const fields = Array.from(document.querySelectorAll('input,textarea,select'), (el) => [
          el.value,
          el.checked
        ])
        const body = document.body.innerHTML + JSON.stringify(fields)
        let hash = 2166136261
        for (let i = 0; i < body.length; i++) hash = Math.imul(hash ^ body.charCodeAt(i), 16777619)
        return hash
      })
    const initial = await readState()
    const first = await shot()
    const updated = async () =>
      (initial === null || initial !== (await readState())) && !(await shot()).equals(first)
    if (saveScreenshot) saveScreenshot(first)
    let changed = false,
      failedAction,
      complete = true
    try {
      for (const action of actions) {
        failedAction = action
        if (action.startsWith('click:')) await frame.locator(action.slice(6)).click({ timeout: 1200 })
        else {
          await frame.evaluate(() => window.focus())
          await page.keyboard.press(action)
        }
        await page.waitForTimeout(130)
        await page.mouse.move(1099, 779)
        if (await updated()) changed = true
        failedAction = undefined
      }
    } catch {
      complete = false
    }
    let matched = false
    if (expected && complete) {
      const target = frame.locator(expected.selector)
      for (let i = 0; i < 10; i++) {
        if (
          (await target.count()) === 1 &&
          (await target.isVisible()) &&
          (await target.innerText({ timeout: 400 }).catch(() => null))?.trim() === expected.text
        ) {
          matched = true
          break
        }
        await page.waitForTimeout(100)
      }
      if (await updated()) changed = true
    }
    await page.setViewportSize({ width: 390, height: 800 })
    await page.waitForTimeout(180)
    const mobile = await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2)
    const flags = [visible, errors === 0, mobile, complete && changed]
    if (expected) flags.push(matched)
    const criteria = webCriteria(expected)
    return {
      passed: flags.every(Boolean),
      ...(failedAction ? { failedAction } : {}),
      count: criteria.length,
      failures: criteria.filter((_, i) => !flags[i]),
      version: createHash('sha256').update(site).digest('hex')
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', close)
    await close()
  }
}
