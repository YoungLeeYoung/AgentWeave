// Offline comparison with fictional fixtures. No provider discovery or execution.
import { modelCatalog } from '../src/model-catalog.ts'
import { projectPlanner } from '../src/project-planner.ts'
import { loadProject } from '../src/project.ts'
import { localLimits } from '../src/local.ts'

const source = { kind: 'manual' as const, updatedAtMs: 1, method: 'fictional offline demo' }
function fixture(model: string, capabilities: string[], rate: string) {
  return {
    target: { platform: 'fixture', provider: 'demo', model, binding: model },
    capabilities,
    source,
    contextWindow: 8192,
    maxOutputTokens: 1536,
    configured: true,
    available: true,
    price: {
      currency: 'USD',
      inputPerMillion: rate,
      outputPerMillion: rate,
      source,
      validUntilMs: 1000000
    }
  }
}
const profiles = [
  fixture('general', ['plan', 'code', 'repair', 'review'], '2'),
  fixture('analysis', ['plan', 'review'], '1'),
  fixture('developer', ['code', 'repair', 'javascript', 'multi-file'], '3')
]
const project = loadProject('examples/invoice.json')
const planner = projectPlanner(
  modelCatalog(profiles),
  () => profiles.map((p) => p.target),
  localLimits,
  () => 100
)
console.log('离线样例 · 虚构模型和单价 · 不执行推理')
for (const mode of ['single', 'auto'] as const) {
  for (const preference of ['cost', 'coverage'] as const) {
    const result = planner.preview(project, { mode, preference, budget: '0.06', currency: 'USD' })
    if (!result.ok) throw Error(result.reason)
    console.log(mode, preference, 'USD', result.amount, '匹配项', result.hits)
    console.table(
      result.choices.map(({ stage, target, input, output, amount }) => ({
        stage,
        model: target.model,
        input,
        output,
        amount
      }))
    )
  }
}
