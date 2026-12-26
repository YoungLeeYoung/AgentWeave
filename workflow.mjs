// Offline reference. The host decides when to advance. Bindings are user preferences.
export async function runWorkflow(spec, host) {
  const { task, routes, maxRepairs } = spec
  if (typeof task !== 'string' || !task.trim() || !Number.isSafeInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > 3)
    throw new Error('任务或返工次数无效，示例支持 0–3 次返工')
  const stages = ['plan','build','review']
  if (maxRepairs) stages.push('repair')
  const resolved = {}
  for (const id of stages) {
    const route = routes[id]
    if (!route?.platform || !route.binding) throw new Error('缺少阶段配置 ' + id)
    const target = await host.resolve(route)
    if (!target) throw new Error('无法绑定模型 ' + route.binding)
    resolved[id] = target
  }

  const trace = []
  async function ask(stage, input) {
    const target = resolved[stage]
    const result = await host.perform({stage, target, input:structuredClone(input)})
    if (result?.confirmed !== target || result?.status !== 'completed')
      throw new Error('模型未确认或阶段未成功 ' + stage)
    trace.push({stage, platform: routes[stage].platform, target, summary:result.summary})
    return result.output
  }

  const plan = await ask('plan', {task})
  if (!Array.isArray(plan?.criteria) || plan.criteria.length === 0 ||
      plan.criteria.some(s => typeof s !== 'string' || !s.trim()))
    throw new Error('缺少有效验收条件，停止执行')
  let change = await ask('build', {task, plan})
  for (let attempt=0; ; attempt++) {
    const report = await host.check(change)
    if (typeof report?.passed !== 'boolean') throw new Error('测试结果无效')
    trace.push({stage:'check',platform:'local',target:'—',summary:report.summary})
    if (report.passed) {
      const verdict = await ask('review', {task, plan, change, report})
      if (typeof verdict?.accepted !== 'boolean') throw new Error('审查结果无效')
      return {status:verdict.accepted ? 'passed' : 'needs_review', trace}
    }
    if (attempt >= maxRepairs) return {status:'needs_review', trace}
    change = await ask('repair', {task, plan, change, report})
  }
}
