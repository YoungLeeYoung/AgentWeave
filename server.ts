import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { runtime, example } from './src/runtime.ts'
import { choices } from './src/adapter.ts'
import { rules } from './src/rules.ts'
import { exportCsv } from './src/report.ts'
import { labChoices } from './lab/service.mjs'
import { discover } from './lab/discovery.mjs'
import { pathToFileURL } from 'node:url'
import { basename } from 'node:path'
import { loadProject } from './src/project.ts'
import { verifiedPatch } from './src/development.ts'
import { usageReport } from './src/model-usage.ts'
import type { ModelProfile } from './src/model-catalog.ts'
import { projectModels } from './src/gateway.ts'
import { modelCatalog } from './src/model-catalog.ts'
import { projectPlanner } from './src/project-planner.ts'
import { localLimits } from './src/local.ts'

export function serve(
  root = '.agentweave',
  port = 4173,
  projectPaths = [
    'examples/checkout.json',
    'examples/inventory.json',
    'examples/cross-platform.json',
    'examples/budget.json',
    'examples/invoice.json'
  ],
  profiles: ModelProfile[] = []
) {
  const app = runtime(root, profiles)
  const planner = projectPlanner(modelCatalog(profiles), projectModels, localLimits)
  const registered = projectPaths.map((path) => ({ name: basename(path), config: loadProject(path) }))
  if (new Set(registered.map((r) => r.name)).size !== registered.length)
    throw Error('duplicate project names')
  let probe: Promise<unknown> | undefined
  async function refresh() {
    const platforms = [...new Set(labChoices().map((t) => t.platform))]
    return Promise.all(
      platforms.map(async (platform) => {
        try {
          return await discover(platform)
        } catch {
          return { platform, models: [], error: 'unavailable' }
        }
      })
    )
  }
  const state = () => {
    const models = projectModels()
    return JSON.stringify({
      runs: app.list('run', 50).map((r) => {
        if (!r.project) return r
        const { totals, budget, stages } = usageReport(r)
        // Preserve the original dashboard fields. Completeness is explicit in usageTotals.
        const usage = {
          calls: totals.observedRequests + totals.preparedRequests,
          input: totals.knownInput ?? 0,
          output: totals.knownOutput ?? 0,
          gateway: totals.gatewayRequests
        }
        return {
          ...r,
          usage,
          usageTotals: totals,
          ...(budget ? { budgetProgress: budget, comparisons: stages } : {})
        }
      }),
      templates: app.list('template'),
      routings: app.list('routing').filter((item) => registered.some((p) => p.name === item.project)),
      choices: choices(),
      lab: labChoices(),
      models,
      modelCatalog: app.describeModels(models),
      projects: registered.map(({ name, config }) => ({
        name,
        spec: config.spec,
        read: config.read,
        write: config.write,
        checks: config.checks.map((c) => c.name)
      })),
      rules: rules.map(({ name, task }) => ({ name, task })),
      example
    })
  }
  const timers = new Set<ReturnType<typeof setInterval>>()
  const server = createServer(async (req, res) => {
    try {
      const host = '127.0.0.1:' + req.socket.localPort
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host))
        throw Error()
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
      )
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      const url = req.url ?? ''
      const match = /^\/patch\/([0-9a-f-]{36})$/.exec(url)
      if (req.method === 'GET' && match) {
        const run = app.list().find((r) => r.id === match[1] && r.project && r.status === 'passed')
        if (!run) throw Error('unavailable')
        const patch = verifiedPatch(root, run)
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': 'attachment; filename="agentweave-' + run.id + '.patch"'
        })
        res.end(patch)
        return
      }
      if (req.method === 'GET' && url === '/runs.csv') {
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="agentweave-runs.csv"'
        })
        res.end(exportCsv(app.list('run', 50)))
        return
      }
      if (req.method === 'POST') {
        if (
          req.headers['content-type'] !== 'application/json' ||
          req.headers.origin !== 'http://' + host
        )
          throw Error()
        let raw = ''
        req.setEncoding('utf8')
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 16000) throw Error()
        }
        const { spec, name, id, version, accepted, label, policy } = JSON.parse(raw)
        let result = {}
        if (url === '/run') result = { id: app.launch(spec).run.id }
        else if (url === '/allocation' || url === '/allocation/approve') {
          const entry = registered.find((p) => p.name === name)
          if (!entry) throw Error('unknown project')
          if (url === '/allocation') {
            try {
              result = planner.preview(entry.config, policy)
            } catch (error) {
              const reason = error instanceof Error ? error.message : ''
              result = {
                ok: false,
                reason: ['busy', 'project_window', 'unsupported_project'].includes(reason)
                  ? reason
                  : 'invalid'
              }
            }
          } else if (accepted === false) planner.discard(id)
          else {
            const { config, approved } = planner.approve(entry.config, id, accepted)
            result = {
              id: app.project(config, entry.name, undefined, undefined, undefined, approved).run.id
            }
          }
        } else if (url === '/develop' || url === '/routing') {
          const entry = registered.find((p) => p.name === name)
          if (!entry) throw Error('unknown project')
          const config = structuredClone(entry.config)
          config.spec.routes = {}
          for (const stage of ['plan', 'build', 'repair', 'review'] as const) {
            if (
              (stage === 'review' && config.spec.review === false) ||
              (stage === 'repair' && !config.spec.maxRepairs)
            )
              continue
            const { binding, platform } = spec.routes[stage]
            if (!projectModels().some((m) => m.binding === binding && m.platform === platform))
              throw Error('route')
            config.spec.routes[stage] = { platform, binding }
          }
          config.spec.requireApproval =
            spec.requireApproval === true || config.spec.requireApproval === true
          if (url === '/routing') app.routing(name, label, config.spec)
          else result = { id: app.project(config, entry.name).run.id }
        } else if (url === '/catalog') {
          probe ??= refresh().finally(() => {
            probe = undefined
          })
          result = { platforms: await probe }
        } else if (url === '/resume') result = { id: app.resume(id).run.id }
        else if (url === '/artifact') result = { code: app.artifact(id, version) }
        else if (url === '/audit') result = { diff: await app.audit(id, version) }
        else if (url === '/save') app.template(name, spec)
        else if (url === '/cancel') app.cancel(id)
        else if (url === '/decision') app.decide(id, accepted)
        else throw Error()
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
        return
      }
      if (url === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        let last = ''
        const send = () => {
          const data = state()
          if (data !== last) res.write('data: ' + data + '\n\n')
          last = data
        }
        send()
        const timer = setInterval(send, 100)
        timers.add(timer)
        res.on('close', () => {
          clearInterval(timer)
          timers.delete(timer)
        })
        return
      }
      const asset = url === '/' ? 'index.html' : url.slice(1)
      if (
        ![
          'index.html',
          'app.js',
          'style.css',
          'react.production.min.js',
          'react-dom.production.min.js'
        ].includes(asset)
      ) {
        res.writeHead(404).end()
        return
      }
      res.setHeader(
        'Content-Type',
        (asset.endsWith('js') ? 'text/javascript' : asset.endsWith('css') ? 'text/css' : 'text/html') +
          '; charset=utf-8'
      )
      res.end(readFileSync(new URL('./web/' + asset, import.meta.url)))
    } catch {
      res.writeHead(400).end()
    }
  })
  server.once('close', () => {
    for (const timer of timers) clearInterval(timer)
    app.close()
  })
  return server.listen(port, '127.0.0.1')
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  let profiles: ModelProfile[] = []
  if (args[0] === '--catalog') {
    if (!args[1]) throw Error('missing_catalog_file')
    profiles = JSON.parse(readFileSync(args[1], 'utf8'))
    args.splice(0, 2)
  }
  serve('.agentweave', 4173, args.length ? args : undefined, profiles)
  console.log('AgentWeave • http://127.0.0.1:4173')
}
