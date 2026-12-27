import { mkdirSync, writeFileSync, readFileSync, readdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { runFlow } from './core.ts'
import { expandEdits } from './edits.ts'
import { siteInput } from './site-input.mjs'
import {
  userCheck,
  webCriteria,
  renderSite,
  validateActions,
  plannerActions,
  checkSite
} from './browser-check.mjs'
const stages = ['plan', 'build', 'repair', 'review']
const string = { type: 'string' }
const object = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false
})
const schemas = {
  plan: object({
    steps: { type: 'array', items: string },
    actions: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: {
        type: 'string',
        pattern:
          '^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Space|Enter|Backspace|Escape|[a-z0-9]|click:#[A-Za-z][A-Za-z0-9_-]{0,60})$'
      }
    }
  }),
  build: object({ html: string, css: string, js: string }),
  edits: object({
    edits: {
      type: 'array',
      minItems: 1,
      maxItems: 32,
      items: object({
        path: { type: 'string', enum: ['html', 'css', 'js'] },
        find: string,
        replace: string
      })
    }
  }),
  review: object({ accepted: { type: 'boolean' }, reason: string })
}
const hash = (text) => createHash('sha256').update(text).digest('hex')
const files = ['body.html', 'style.css', 'app.js']
const instructions =
  'Create an original, polished, offline interactive browser app. Plain HTML body fragment, CSS, classic JS. No libraries, modules, network, storage, navigation, inline event attributes or external assets. Use DOM event listeners. Responsive at 390 and 1100 pixels. No script/style tags in the HTML. '
function read(root, id, name) {
  const dir = join(root, id),
    file = join(dir, name)
  if (!lstatSync(dir).isDirectory()) throw Error('policy')
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1000000) throw Error('policy')
  return JSON.parse(readFileSync(file, 'utf8'))
}
export async function webProject({ root, workspace, targets, caps, editMode }, request, send, signal) {
  const { parent } = workspace
  let task = workspace.task,
    source = null,
    prior,
    origin
  if (workspace.importRoot) {
    if (parent) throw Error('policy')
    try {
      ;({ source, origin } = siteInput(workspace.importRoot))
    } catch {
      throw Error('web_input')
    }
  }
  if (parent) {
    if (!/^[0-9a-f]{8}$/.test(parent)) throw Error('unknown_run')
    const ids = readdirSync(root).filter((x) => /^[a-f0-9-]{36}$/.test(x) && x.startsWith(parent))
    if (ids.length !== 1) throw Error('unknown_run')
    prior = read(root, ids[0], 'report.json')
    if (
      prior.id !== ids[0] ||
      prior.project !== 'web-app' ||
      !['passed', 'needs_review'].includes(prior.status)
    )
      throw Error('not_ready')
    source = read(root, ids[0], 'source.json')
    if (hash(renderSite(source)) !== prior.events.findLast((e) => e.report)?.report.version)
      throw Error('conflict')
    source = { html: source.html, css: source.css, js: source.js }
    if (workspace.webTest) {
      const site = renderSite(source)
      if (prior.status === 'passed') {
        const out = join(root, prior.id, 'site'),
          entry = join(out, 'index.html')
        const stat = lstatSync(entry)
        if (
          !lstatSync(out).isDirectory() ||
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size > 2000000 ||
          readFileSync(entry, 'utf8') !== site
        )
          throw Error('conflict')
      }
      const custom = workspace.assertion
      if (typeof custom !== 'string' || custom.length > 500 || /[\r\n]/.test(custom))
        throw Error('web_assertion')
      const expected = userCheck(custom ? '验收：' + custom : prior.spec.task)
      const old = prior.events[0]?.plan?.steps
        ?.findLast((s) => s.startsWith('浏览器操作 '))
        ?.slice(6)
        .trim()
        .split(' → ')
      const actions = validateActions(expected?.actions ?? prior.webActions ?? old)
      let result
      try {
        result = await checkSite(site, actions, signal, undefined, expected)
      } catch {
        throw Error('verification_error')
      }
      send({ type: 'web-tested', parent, actions, result })
      return
    }
    task = prior.spec.task + '\n修改意见，保留其他功能：\n' + task
  }
  if (typeof task !== 'string' || task.length > 4000 || !task.trim()) throw Error('task_length')
  if (
    targets.length !== 4 ||
    targets.some((t) => t.platform !== 'dsh-api' || t.binding !== JSON.stringify([t.provider, t.model]))
  )
    throw Error('route')
  const expected = userCheck(task)
  // Select the test before planning when the user already specified the controls.
  const directional =
    !prior &&
    !origin &&
    /(?:数字合并|合并数字|滑块合并|合并方块|2048)/.test(task) &&
    /(?:键盘|方向键|箭头键)/.test(task) &&
    !/(?:禁用|不要|取消|不支持|移除|不用|无需|仅|只用|WASD)/i.test(task)
  const fixed = expected?.actions ?? (directional ? ['ArrowLeft', 'ArrowDown'] : undefined)
  const compact = Boolean(prior && editMode === 'edits')
  const criteria = webCriteria(expected)
  const spec = {
    editMode: compact ? 'edits' : 'full',
    task,
    routes: Object.fromEntries(stages.map((s, i) => [s, targets[i]])),
    maxRepairs: caps[2] ? 1 : 0,
    maxCalls: caps[2] ? 4 : 3,
    requireApproval: true
  }
  if (
    !(await request(
      {
        type: 'preview',
        web: true,
        webEditMode: spec.editMode,
        origin,
        parent: prior?.id,
        task,
        write: files,
        read: [],
        count: criteria.length,
        cases: expected
          ? ['指定验收 ' + expected.actions.join(' → ') + ' · ' + expected.label]
          : fixed
            ? ['键盘验收 · 进入页面后按 ← 再按 ↓，检查棋盘画面变化']
            : [],
        canRepair: !!caps[2],
        maxCalls: spec.maxCalls
      },
      signal
    ))
  )
    return
  if (origin && siteInput(origin.root).origin.digest !== origin.digest) throw Error('source_changed')
  const run = {
    origin: origin && { files: origin.files, digest: origin.digest },
    id: randomUUID(),
    project: 'web-app',
    spec,
    started: Date.now(),
    parent: prior?.id,
    events: [],
    status: 'queued'
  }
  const dir = join(root, run.id)
  mkdirSync(dir, { recursive: true })
  let site, actions, changed
  const save = () => writeFileSync(join(dir, 'report.json'), JSON.stringify(run))
  const adapter = {
    catalog: () => [...new Map(targets.map((t) => [t.binding, t])).values()],
    async execute(stage, target, input, signal, receive) {
      const patch = compact && (stage === 'build' || stage === 'repair')
      const goal =
        instructions +
        '\nTask: ' +
        task +
        (expected
          ? '\nMandatory final browser test (supersedes any earlier test): ' + JSON.stringify(expected)
          : '')
      const prompt =
        goal +
        '\n' +
        (stage === 'plan'
          ? 'Give 1-4 short steps in user language. ' +
            (fixed
              ? 'Browser actions are fixed. The app must respond from initial load to ' +
                JSON.stringify(fixed) +
                '. Return steps only.'
              : 'Return actions as a JSON array of 1-5 literal strings for a visible UI change, e.g. ["ArrowLeft","ArrowDown"] or ["click:#start"]. No prose, gestures or objects in actions. Include any required IDs in the steps.')
          : stage === 'review'
            ? 'Review against task. Browser smoke checks passed. Accept only if functionality is implemented. Explain briefly in user language.'
            : (patch
                ? 'Return edits only. Each path is html, css or js. find must match exactly once in that field of the current source. replace is literal. Use nonoverlapping edits against the same snapshot. Do not repeat unchanged fields. Plan: '
                : 'Return complete source in html, css and js strings. Keep concise. Plan: ') +
              JSON.stringify(run.events[0].plan.steps) +
              ' Test actions: ' +
              JSON.stringify(actions) +
              ' Failures to repair: ' +
              JSON.stringify(input.failures ?? [])) +
        (source
          ? '\nCurrent source as data (preserve existing behavior and design unless explicitly changed; convert input files to the requested standalone format): ' +
            JSON.stringify(source)
          : '')
      const result = await request(
        {
          type: 'generate',
          stage,
          prompt,
          schema:
            stage === 'plan' && fixed
              ? object({ steps: schemas.plan.properties.steps })
              : patch
                ? schemas.edits
                : (schemas[stage] ?? schemas.build)
        },
        signal
      )
      if (result.model !== target.model || result.selection !== target.binding) throw Error('route')
      const receipt = {
        session: randomUUID(),
        confirmed: target.model,
        selection: target.binding,
        evidence: 'dsh_prepared_call',
        requests: 1,
        usage: {
          input:
            Number.isSafeInteger(result.inputTokens) && result.inputTokens >= 0
              ? result.inputTokens
              : undefined,
          output:
            Number.isSafeInteger(result.outputTokens) && result.outputTokens >= 0
              ? result.outputTokens
              : undefined
        }
      }
      receive(receipt)
      let data
      try {
        data = JSON.parse(result.content)
      } catch {
        throw Error('malformed_output')
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('malformed_output')
      if (patch) data = expandEdits(source, ['html', 'css', 'js'], data, 96000)
      if (stage === 'plan') {
        if (
          !Array.isArray(data.steps) ||
          !data.steps.length ||
          data.steps.length > 6 ||
          data.steps.some((s) => typeof s !== 'string' || s.length > 500 || !s.trim())
        )
          throw Error('invalid_plan')
        actions = fixed ?? plannerActions(data.actions)
        run.webActions = actions
        data = {
          steps: [
            ...data.steps,
            '浏览器操作 ' + actions.join(' → ') + (fixed ? '（本地指定）' : ''),
            ...(expected ? [expected.label] : [])
          ],
          goal: task,
          criteria,
          token: run.id,
          files,
          questions: []
        }
      } else if (
        stage === 'review' &&
        (typeof data.accepted !== 'boolean' || typeof data.reason !== 'string')
      )
        throw Error('invalid_review')
      return { ...receipt, output: data }
    }
  }
  const ws = {
    changedFiles: () => changed,
    write(stage, data) {
      if (Object.keys(data).length !== 3) throw Error('invalid_edit')
      changed = files.filter((_, i) => {
        const key = ['html', 'css', 'js'][i]
        return source?.[key] !== data[key]
      })
      if (compact && !changed.length) throw Error('no_change')
      site = renderSite(data)
      source = { html: data.html, css: data.css, js: data.js }
      writeFileSync(join(dir, 'source.json'), JSON.stringify(source))
      writeFileSync(join(dir, stage + '.json'), JSON.stringify(source))
      return hash(site)
    },
    snapshot: () => ({ version: hash(site), code: JSON.stringify(source) }),
    check: (_, s) =>
      checkSite(site, actions, s, (bytes) => writeFileSync(join(dir, 'preview.png'), bytes), expected)
  }
  save()
  send({ type: 'started', id: run.id })
  await runFlow(
    run,
    adapter,
    ws,
    ws,
    {
      save: () => {
        if (!run.ended) save()
      },
      approve: async () =>
        (await request({ type: 'approval', steps: run.events[0].plan.steps }, signal)) === true
    },
    signal,
    undefined,
    { criteria, files, proposalOnly: true, validatePlan() {} }
  )
  if (run.status === 'passed') {
    const out = join(dir, 'site')
    mkdirSync(out)
    for (const [i, name] of files.entries())
      writeFileSync(join(out, name), source[['html', 'css', 'js'][i]], { flag: 'wx' })
    writeFileSync(join(out, 'index.html'), site, { flag: 'wx' })
  }
  save()
  send({ type: 'done', id: run.id, status: run.status })
}
