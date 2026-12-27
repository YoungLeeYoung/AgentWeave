import { randomUUID } from 'node:crypto'
import type { Adapter, Stage, Target, ResponseReceipt } from './core.ts'
import type { Project } from './project.ts'
import { expandEdits } from './edits.ts'

export type Inference = {
  model: string
  content: string
  inputTokens?: number
  outputTokens?: number
  agentRequests?: number
  session?: string
  selection?: string
}
export type Generate = (
  target: Target,
  prompt: string,
  schema: object,
  signal: AbortSignal,
  stage?: Stage
) => Promise<Inference>
function object(properties: Record<string, unknown>) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}
const string = { type: 'string' }
const planSchema = object({ steps: { type: 'array', items: string, minItems: 1, maxItems: 5 } })
const interactiveSchema = object({
  ...planSchema.properties,
  checks: {
    type: 'array',
    minItems: 2,
    maxItems: 4,
    items: object({
      name: string,
      file: string,
      fn: string,
      async: { type: 'boolean' },
      args: { type: 'array', items: {} },
      expected: {}
    })
  }
})
const reviewSchema = object({ accepted: { type: 'boolean' }, reason: string })
export function inferenceAdapter(project: Project, catalog: Target[], generate: Generate): Adapter {
  let runId = ''
  let baseline: Record<string, string> = {}
  return {
    catalog: () => catalog,
    async execute(stage: Stage, target, input: any, signal, receive) {
      const files = project.write
      let prompt: string, schema: object
      const task = project.interactive?.regression
        ? 'Fix regression only. Preserve all later changes in the current source files. Reuse the approved tests. Original task: ' +
          project.spec.task
        : project.spec.task
      const compact =
        project.interactive &&
        project.spec.editMode === 'edits' &&
        (stage === 'build' || stage === 'repair')
      if (stage === 'plan') {
        runId = input.token
        prompt =
          'Plan the code changes in 1 to 3 short concrete steps in English. No code. Task: ' +
          task +
          '\nAllowed files: ' +
          JSON.stringify(files) +
          '\nSource: ' +
          JSON.stringify(input.context.sources) +
          '\nAcceptance: ' +
          JSON.stringify(input.criteria)
        schema = planSchema
        if (project.interactive) {
          schema = interactiveSchema
          prompt = prompt.replace('in English', 'in the language of the task')
          prompt +=
            '\nUse the language of the task for steps and test names. Prefer 2-4 small cases. For number inputs use JSON numbers, e.g. args [2,3] and expected 5, never numeric strings. Avoid unspecified behavior and floating point rounding ambiguities. Match parameter counts exactly. Cover each requested change first. For follow-ups test only new behavior. Design 2-4 NEW concrete JSON input/output examples that test named exports in the writable files. Include edge cases. Each file must be a writable path, fn the exported function identifier, args the argument array, expected a literal JSON value. No scripts. Use unique names. Do not repeat existing inputs. Prior fixed tests: ' +
            JSON.stringify(project.checks)
          prompt =
            prompt +
            '\nSet async to true only for a function that should return a Promise, otherwise false. For async functions expected is the fulfilled JSON result. Preserve synchronous APIs unless explicitly changed. No I/O or timers.'
        }
      } else if (stage === 'review') {
        prompt =
          'Review the solution. All independent checks passed. Accept if it satisfies the task, reject concrete defects. Give a brief reason. Task: ' +
          task +
          '\nFinal files: ' +
          input.snapshot.code +
          '\nPlan: ' +
          JSON.stringify(input.plan.steps ?? [])
        schema = reviewSchema
      } else {
        const sourceSchema = object(Object.fromEntries(files.map((file) => [file, string])))
        if (stage === 'build') {
          const plan = input.plan
          if (project.interactive?.restoredSteps) runId = plan.token
          if (!runId || plan.token !== runId) throw Error('invalid_plan')
          baseline = plan.context.sources
          const context =
            'Plan: ' +
            JSON.stringify(plan.steps) +
            '\nCurrent files: ' +
            JSON.stringify(plan.context.sources)
          prompt =
            'Implement the task in JavaScript ES modules. Return a JSON object mapping each writable filename to its complete new source as a string. No markdown. No tests. Keep exports and existing behavior unless instructed. No dependencies except listed local files.\n' +
            context +
            '\nWritable files: ' +
            JSON.stringify(files) +
            '\nTask: ' +
            task
          schema = sourceSchema
        } else {
          const failures = project.checks
            .filter((c) => input.failures.includes(c.name))
            .map(
              (c) =>
                c.fn +
                '(...' +
                JSON.stringify(c.args) +
                ') should return ' +
                JSON.stringify(c.expected) +
                '. ' +
                c.name +
                (input.reasons?.[input.failures.indexOf(c.name)]
                  ? ' [' + c.file + ': ' + input.reasons[input.failures.indexOf(c.name)] + ']'
                  : '')
            )
          const single = files.length === 1
          prompt =
            'Reimplement this task from the original JavaScript sources using a different algorithm. A previous implementation failed the assertions below. Follow the correction precisely.\n' +
            task +
            '\nRead-only modules: ' +
            JSON.stringify(project.read.map((f) => [f, baseline[f]])) +
            '\n' +
            files.map((f) => f + '\n' + (baseline[f] ?? 'New file.')).join('\n') +
            '\nFailing assertions:\n' +
            failures.join('\n') +
            '\n' +
            (single
              ? 'Return only the entire fixed module in a single javascript code block. No tests or explanations.'
              : 'Return correctedFiles with the complete source of each writable file, and a brief defect label.')
          schema = single ? {} : object({ defect: string, correctedFiles: sourceSchema })
          if (input.reasons?.includes('module'))
            prompt +=
              '\nModule loading failed. Check syntax, named exports, exact relative imports and top-level code. No console or Node APIs.'
          if (input.reasons?.includes('mutated_input'))
            prompt += '\nNever mutate input arrays or objects. Copy before sorting or editing.'
        }
      }
      if (compact) {
        const repair = stage === 'repair'
        const source = repair ? input.code : JSON.stringify(baseline)
        const empty = repair ? [] : files.filter((f) => !baseline[f])
        schema = object({
          edits: {
            type: 'array',
            minItems: 1,
            maxItems: 32,
            items: object({ path: { type: 'string', enum: files }, find: string, replace: string })
          }
        })
        prompt = [
          'Edit JavaScript ES modules. Return JSON edits only. Each edit has path, find, replace.',
          'For existing files, find must be an exact unique nonempty substring of the current file. Include context if needed. Return literal replacements. All edits use the same source snapshot and must not overlap. For a new or empty file use find "" and replace with its complete code. Omit unchanged files.',
          'To add an export in an existing file, copy an existing line into find, then repeat that line AND add the new export in replace. Never search for a function that does not exist. Do not emit no-op edits.',
          ...(empty.length
            ? [
                'You MUST create each missing file. Use exactly one edit per new file with empty find. Required new files: ' +
                  JSON.stringify(empty)
              ]
            : []),
          'Task: ' + task,
          'Writable: ' + JSON.stringify(files),
          repair
            ? 'Repair failed checks: ' +
              JSON.stringify(input.failures.map((name: string, i: number) => [name, input.reasons?.[i]]))
            : 'Plan: ' + JSON.stringify(input.plan.steps),
          'Current files: ' + source
        ].join('\n')
      }
      if (project.interactive && stage !== 'plan') {
        prompt +=
          '\nApproved acceptance cases: ' +
          JSON.stringify(project.checks) +
          '\nPreserve existing exports. Use named exports and relative ESM imports with explicit extensions like ./math.js. Output only library definitions, imports and named exports. No console, example calls, test code, require or module.exports. The sandbox has no console. Complete each file. Do not hardcode example outcomes.'
        if (compact) prompt = prompt.replace('Complete each file. ', '')
        if (project.checks.some((c) => c.async))
          prompt +=
            '\nAn async:true case requires an actual Promise resolving to expected. Other cases require synchronous results. Only local microtasks are available. No timers, system access, network, or input mutation.'
        if (stage === 'repair' && !compact) prompt += '\nFailed candidate to correct: ' + input.code
      }
      if (files[0].endsWith('.ts')) {
        prompt = prompt
          .replace('JavaScript ES modules', 'strict TypeScript ES modules')
          .replace('original JavaScript sources', 'original TypeScript sources')
          .replace('single javascript code block', 'single typescript code block')
        prompt +=
          '\nUse explicit parameter types. Preserve existing relative TypeScript import conventions (.ts, .js alias or extensionless). Use .ts for new imports unless the project consistently uses another supported convention. No external libraries.'
        if (input.diagnostics?.length)
          prompt +=
            '\nPrevious implementation and compiler errors: ' +
            (project.interactive ? '' : input.code) +
            '\n' +
            input.diagnostics.join(', ')
      }
      const result = await generate(target, prompt, schema, signal, stage)
      if (result.model !== target.model) throw Error('route')
      // A malformed response can still consume tokens. Keep the route receipt
      // without retaining the response body or the model's reasoning.
      const tokens = (n: unknown) =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
      const receipt: ResponseReceipt = {
        session: result.session ?? randomUUID(),
        confirmed: target.model,
        observed: target.platform === 'dsh-api' ? undefined : result.model,
        requests: 1,
        agentRequests: result.agentRequests,
        selection: result.selection,
        usage: { input: tokens(result.inputTokens), output: tokens(result.outputTokens) },
        evidence:
          target.platform === 'dsh-api'
            ? 'dsh_prepared_call'
            : result.agentRequests
              ? 'acp_local_gateway'
              : 'model_response'
      }
      receive?.(receipt)
      let data: Record<string, any>
      if (!compact && stage === 'repair' && files.length === 1) {
        const source = result.content.trim()
        const block = /^```(?:javascript|js|mjs|typescript|ts)?\s*\n([\s\S]*?)\n```$/i.exec(source)
        if (!block && source.includes('```')) throw Error('malformed_output')
        data = { correctedFiles: { [files[0]]: (block?.[1] ?? source) + '\n' } }
      } else
        try {
          data = JSON.parse(result.content)
        } catch {
          throw Error('malformed_output')
        }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('malformed_output')
      let output
      if (stage === 'plan') {
        output = {
          steps: data.steps,
          ...(project.interactive ? { checks: data.checks } : {}),
          goal: task,
          token: input.token,
          files,
          criteria: input.criteria,
          questions: []
        }
      } else if (stage === 'review') {
        if (typeof data.reason !== 'string' || !data.reason.trim() || typeof data.accepted !== 'boolean')
          throw Error('invalid_review')
        output = { accepted: data.accepted, reason: data.reason }
      } else {
        if (compact)
          data = expandEdits(stage === 'repair' ? JSON.parse(input.code) : baseline, files, data)
        else if (stage === 'repair') data = data.correctedFiles
        if (
          !data ||
          Object.keys(data).length !== files.length ||
          files.some((f) => !Object.hasOwn(data, f))
        )
          throw Error('invalid_edit')
        output = { token: runId, edits: files.map((path) => ({ path, code: data[path] })) }
      }
      return { ...receipt, output }
    }
  }
}
