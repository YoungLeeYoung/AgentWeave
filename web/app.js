const h = React.createElement
function usageText(t) {
  const known = (n, missing) => (n === null ? '未知' : String(n) + (missing ? '（部分）' : ''))
  return known(t.knownInput, t.missingInput) + ' / ' + known(t.knownOutput, t.missingOutput)
}
function estimateText(t) {
  const sums = Object.entries(t.estimatedByCurrency).map(([currency, value]) => currency + ' ' + value)
  return sums.length ? sums.join(' · ') + (t.unpriced ? '（部分）' : '') : '未知'
}
function modelInfo(entry) {
  const p = entry?.profile
  if (!p) return '未提供'
  const now = Date.now()
  const price = p.price
  return [
    p.source.kind,
    ...(p.capabilities ?? []),
    p.contextWindow && '窗口 ' + p.contextWindow,
    p.toolCalling === undefined ? '' : p.toolCalling ? '支持工具' : '不支持工具',
    p.configured === false ? '未配置' : '',
    p.available === false ? '不可用' : '',
    price &&
      (price.source.updatedAtMs <= now && now < price.validUntilMs
        ? price.currency +
          ' 每百万 Token 入 ' +
          price.inputPerMillion +
          ' / 出 ' +
          price.outputPerMillion
        : '价格不在有效期')
  ]
    .filter(Boolean)
    .join(' · ')
}
const checkReasons = {
  module: '模块加载失败，核对语法、导入和导出',
  threw: '函数执行异常',
  timeout: '执行超时',
  mutated_input: '修改了输入参数',
  expected_promise: '应返回 Promise，实际为同步结果',
  pending_promise: 'Promise 未完成',
  rejected_promise: 'Promise 被拒绝或异步任务异常',
  async_limit: '异步任务超过 128 个微任务',
  invalid_result: '返回值不是有效 JSON',
  not_callable: '导出项不是函数',
  result_size: '返回值过大',
  mismatch: '返回值不符合预期',
  input: '参数解析失败'
}
const { useState, useEffect } = React
const stages = { plan: '规划', build: '编程', check: '验收', repair: '返工', review: '审查' }
const labels = {
  queued: '排队中',
  awaiting_approval: '等待确认计划',
  rejected: '未批准',
  passed: '通过',
  running: '执行中',
  completed: '完成',
  failed: '失败',
  needs_review: '需人工检查',
  reconcile: '需核对工作区',
  cancelled: '已确认停止',
  blocked: '已阻止',
  verification_error: '验证环境异常',
  error: '运行异常'
}
function select(value, options, onChange, title) {
  return h(
    'select',
    { value, onChange: (e) => onChange(e.target.value), 'aria-label': title },
    options.map(([key, name]) => h('option', { key, value: key }, name))
  )
}
const button = (text, onClick, active = false, disabled = false) =>
  h('button', { onClick, className: active ? 'primary' : '', disabled }, text)
function table(head, rows) {
  return h(
    'div',
    { className: 'scroll' },
    h(
      'table',
      null,
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          head.map((x) => h('th', { key: x }, x))
        )
      ),
      h(
        'tbody',
        null,
        rows.map((row, i) =>
          h(
            'tr',
            { key: i },
            row.map((x, j) => h('td', { key: j }, x))
          )
        )
      )
    )
  )
}
const rejectLabels = {
  ambiguous_binding: '绑定不唯一',
  metadata: '缺少有效资料',
  policy: '名单限制',
  unavailable: '未配置或不可用',
  capability: '缺少能力',
  tools: '不支持工具',
  window: '窗口或输出不足',
  unknown_price: '无报价',
  inactive_price: '报价失效',
  currency: '币种不符'
}
function AllocationPanel({ project, post, start }) {
  const [policy, setPolicy] = useState({ mode: 'auto', preference: 'cost', budget: '', currency: 'CNY' })
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  function change(key, value) {
    setPolicy({ ...policy, [key]: value })
    setPreview(null)
  }
  const field = (key, label) =>
    h(
      'label',
      null,
      label,
      h('input', {
        value: policy[key],
        disabled: busy,
        onChange: (e) => change(key, key === 'currency' ? e.target.value.toUpperCase() : e.target.value)
      })
    )
  async function propose() {
    setBusy(true)
    const result = await post('/allocation', { name: project.name, policy })
    setPreview(result ?? { ok: false, reason: 'invalid' })
    setBusy(false)
  }
  async function decide(accepted) {
    setBusy(true)
    const result = await post('/allocation/approve', { name: project.name, id: preview.id, accepted })
    setPreview(result ? null : { ok: false, reason: 'stale' })
    setBusy(false)
    if (accepted && result?.id) start(result.id)
  }
  const failed = {
    busy: '待审批方案已满，请等待旧方案到期。',
    project_window: '预计输入和预留输出超出本地窗口或工程输入上限，请缩小工程范围。',
    unsupported_project: '当前工程流程不支持自动分配。',
    no_candidate:
      '缺少合格模型的阶段为 ' +
      preview?.unavailable?.map((s) => stages[s]).join('、') +
      '。请检查已加载的模型、能力和报价。',
    no_single_model: '没有一个模型能承担全部阶段。',
    over_budget: '超过预算，最低估算 ' + policy.currency + ' ' + preview?.minimum,
    invalid: '请核对金额、模型配置和工程窗口。',
    stale: '方案已失效或启动失败，请核对运行记录后重新预览。'
  }
  return h(
    'div',
    null,
    h(
      'p',
      null,
      '预览不调用模型。' +
        (project.spec.maxRepairs ? '费用包含一次返工预留。' : '此工程不允许返工。') +
        '按配置价格估算，实际费用以账单为准。批准分配后仍需核对开发计划。'
    ),
    h(
      'fieldset',
      { disabled: busy, className: 'bar' },
      select(
        policy.mode,
        [
          ['auto', '自动多模型'],
          ['single', '同一模型完成全部阶段']
        ],
        (v) => change('mode', v),
        '模型模式'
      ),
      select(
        policy.preference,
        [
          ['cost', '费用优先'],
          ['coverage', '预算内优先匹配任务标签']
        ],
        (v) => change('preference', v),
        '偏好'
      ),
      field('currency', '币种'),
      field('budget', '预算上限'),
      button('预览分配', propose, true, !policy.budget || busy)
    ),
    preview && !preview.ok && h('p', { role: 'alert' }, failed[preview.reason]),
    preview?.ok &&
      h(
        'div',
        { className: 'capabilities' },
        h(
          'strong',
          null,
          '预计 ' +
            preview.policy.currency +
            ' ' +
            preview.amount +
            ' · 余额 ' +
            preview.remaining +
            ' · 最低可行费用 ' +
            preview.minimum
        ),
        h(
          'p',
          null,
          '任务标签 ' +
            preview.signals.join('、') +
            ' · 匹配 ' +
            preview.hits +
            ' 项次 · 有效至 ' +
            new Date(preview.expires).toLocaleTimeString()
        ),
        h(
          'p',
          null,
          (preview.policy.mode === 'single' ? '限定同一绑定。' : '允许跨模型分工。') +
            (preview.policy.preference === 'cost'
              ? '选择总费用最低的可行组合，同价时优先匹配更多任务标签。'
              : '优先覆盖更多阶段任务标签，匹配数相同时选择费用更低的组合。')
        ),
        table(
          [
            '阶段',
            '平台 / 供应商 / 模型 / 绑定',
            '必需能力',
            '匹配标签',
            '预计输入 / 输出 Token',
            '每百万输入 / 输出单价',
            '估算'
          ],
          preview.choices.map((c) => [
            stages[c.stage],
            [c.target.platform, c.target.provider, c.target.model, c.target.binding].join(' / '),
            c.required.join('、'),
            c.matched.join('、') || '—',
            c.input + ' / ' + c.output,
            c.inputPerMillion + ' / ' + c.outputPerMillion,
            c.amount
          ])
        ),
        button('批准分配并开始规划', () => decide(true), true, busy),
        button('放弃方案', () => decide(false), false, busy)
      ),
    preview?.excluded &&
      h(
        'details',
        { open: !preview.ok },
        h('summary', null, '各阶段排除原因'),
        ...Object.entries(preview.excluded).map(([stage, counts]) =>
          h(
            'p',
            { key: stage },
            stages[stage] +
              ' · ' +
              (Object.entries(counts)
                .map(([k, n]) => rejectLabels[k] + ' ' + n)
                .join('、') || '无排除项或无已加载模型')
          )
        )
      )
  )
}
function BudgetProgress({ run, post }) {
  const p = run.budgetProgress
  if (!p) return null
  const statuses = {
    within: '预算内',
    pending: '等待用量回执',
    unknown: '用量或价格未确认',
    near: '已使用至少 80%',
    exhausted: '预算已用完',
    over: '已超过预算'
  }
  return h(
    'div',
    { className: 'capabilities' },
    h(
      'strong',
      null,
      statuses[p.status] +
        ' · ' +
        p.currency +
        ' · 预算 ' +
        p.budget +
        ' · 原方案 ' +
        p.original +
        ' · 已知用量折算 ' +
        p.known +
        ' · 余额 ' +
        (p.remaining ?? '未知')
    ),
    h(
      'p',
      null,
      '偏差为用量折算减去预计费用，负数表示低于预估。折算金额不代表实付。' +
        (p.finalDifference === null ? '' : ' 整次运行相对原方案偏差 ' + p.finalDifference)
    ),
    table(
      ['阶段 / 模型', '预计输入 / 输出', '回执输入 / 输出', '预计费用', '用量折算', '偏差'],
      run.comparisons.map((r) => [
        stages[r.stage] + ' / ' + r.target.model,
        r.forecast ? r.forecast.input + ' / ' + r.forecast.output : '—',
        (r.input ?? '—') + ' / ' + (r.output ?? '—'),
        r.forecast?.amount ?? '—',
        r.estimate.amount ?? '未知',
        r.difference ?? '—'
      ])
    ),
    ...(run.replans ?? []).map((r) => {
      const pending = r.status === 'pending' && run.status === 'awaiting_approval'
      const reason =
        {
          stale_plan: '原模型不可用或报价已失效',
          budget: '原方案超出剩余预算',
          model_unavailable: '请求发出前模型不可用'
        }[r.reason] ?? '阶段输出校验失败'
      const label = {
        pending: '待审批',
        approved: '已批准',
        rejected: '已拒绝或超时',
        invalidated: '已失效'
      }[r.status]
      const route = (t) => [t.platform, t.provider, t.model, t.binding].join(' / ')
      return h(
        'div',
        { key: r.id },
        h('b', null, '重新分配 · ' + label + ' · ' + reason),
        h(
          'p',
          null,
          '已发生 ' +
            r.spent +
            ' · 剩余预算 ' +
            r.proposal.policy.budget +
            ' · 后续预计 ' +
            r.proposal.amount +
            ' · 预计余额 ' +
            r.proposal.remaining
        ),
        table(
          ['阶段', '原绑定', '新绑定', '原费用', '新费用'],
          r.proposal.choices.map((c, i) => [
            stages[c.stage],
            route(r.previous[i].target),
            route(c.target),
            r.previous[i].amount,
            c.amount
          ])
        ),
        pending &&
          h(
            'div',
            null,
            h(
              'p',
              null,
              '请在 ' + new Date(r.expires).toLocaleTimeString() + ' 前确认。已完成阶段不会重跑。'
            ),
            button('批准重新分配', () => post('/decision', { id: r.id, accepted: true }), true),
            button('拒绝并停止', () => post('/decision', { id: r.id, accepted: false }))
          )
      )
    })
  )
}
function App() {
  const [automatic, setAutomatic] = useState(false)
  const [projectIndex, chooseProject] = useState(0)
  const [overrides, bind] = useState({})
  const [approval, askFirst] = useState(false)
  const [sending, send] = useState(false)
  const [routeName, setRouteName] = useState('')
  const [mode, filterMode] = useState('all')
  const [discovery, setDiscovery] = useState(null),
    [generation, refresh] = useState(0)
  const [snapshot, show] = useState(null)
  const [data, set] = useState(null),
    [spec, edit] = useState(null),
    [page, go] = useState(3)
  const [name, rename] = useState(''),
    [id, pick] = useState(''),
    [notice, say] = useState(''),
    [stopping, stop] = useState('')
  useEffect(() => {
    const stream = new EventSource('/events')
    stream.onmessage = (e) => {
      const d = JSON.parse(e.data)
      set(d)
      edit((old) => old || d.example)
    }
    stream.onerror = () => say('本地连接中断，正在重连')
    return () => stream.close()
  }, [])
  useEffect(() => {
    if (!spec?.lab) return
    let valid = true
    setDiscovery(null)
    fetch('/catalog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then((r) => r.json())
      .then((result) => {
        if (valid) setDiscovery(result.platforms ?? [])
      })
      .catch(() => {
        if (valid) setDiscovery([])
      })
    return () => {
      valid = false
    }
  }, [spec?.lab, generation])
  if (!data || !spec) return notice || '正在加载模型目录…'
  const { example, runs, templates } = data
  const choices = spec.lab
    ? data.lab.filter((t) =>
        discovery?.some(
          (p) =>
            p.platform === t.platform &&
            p.models.some((m) => m.provider === t.provider && m.model === t.model)
        )
      )
    : data.choices
  const presets = [
    { name: '完整开发', spec: example },
    { name: '快速修改', spec: { ...example, quick: true, review: false } },
    ...templates
  ]
  const update = (patch) => edit({ ...spec, ...patch })
  const post = async (path, body) => {
    try {
      const r = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
      if (!r.ok) throw Error()
      return await r.json()
    } catch {
      say('请求失败，请检查配置与本地服务')
    }
  }
  const active = (r) => ['queued', 'running', 'awaiting_approval'].includes(r.status)
  const current = runs.find((r) => r.id === id) || (!id && runs[0])
  const developmentPlan = current?.events.find((e) => e.plan)?.plan
  const enabled = Object.keys(stages).filter(
    (s) =>
      !(
        (s === 'plan' && spec.quick) ||
        (s === 'review' && spec.review === false) ||
        (s === 'repair' && !spec.maxRepairs)
      )
  )
  let missing = false
  const rows = enabled.map((s) => {
    if (s === 'check') return ['验收', '本地', '独立测试器', '3 项用例', '只读']
    const route = spec.routes[s] || {}
    const change = (t) =>
      update({ routes: { ...spec.routes, [s]: { platform: t.platform, binding: t.binding } } })
    const models = choices.filter((t) => t.platform === route.platform)
    const selected = models.find((t) => t.binding === route.binding)
    if (!selected) missing = true
    const platforms = [...new Set(choices.map((t) => t.platform))]
    return [
      stages[s],
      select(
        route.platform,
        [
          ...(!platforms.includes(route.platform) ? [['', '不可用']] : []),
          ...platforms.map((p) => [p, p === 'dsh' ? 'DSH' : 'OpenCode'])
        ],
        (p) =>
          change(
            choices.find((t) => t.platform === p && t.binding === route.binding) || { platform: p }
          ),
        s + ' 平台'
      ),
      selected?.provider || '目录缺失',
      select(
        selected?.binding || '',
        [
          ...(!selected ? [['', '请选择']] : []),
          ...models.map((t) => [
            t.binding,
            spec.lab ? t.model + ' · ' + t.binding : t.provider + ' / ' + t.binding
          ])
        ],
        (b) => {
          if (b) change(models.find((t) => t.binding === b))
        },
        s + ' 模型'
      ),
      ['build', 'repair'].includes(s) ? '限计分模块' : '只读'
    ]
  })
  labels.budget_reached = '已达到调用上限'
  const title = ['模拟配置', '执行时间线', '结果对比', '工程开发']
  const tabs = h(
    'nav',
    null,
    h('strong', null, '⧉  AgentWeave'),
    ...title.map((t, i) =>
      button(
        t,
        () => {
          go(i)
          say('')
        },
        page === i
      )
    ),
    h('small', null, '●  本机服务')
  )
  const toggle = (label, checked, change) =>
    h(
      'label',
      null,
      h('input', { type: 'checkbox', checked, onChange: (e) => change(e.target.checked) }),
      label
    )
  const config = h(
    'section',
    null,
    h(
      'div',
      { className: 'bar' },
      ...presets.map((t, i) =>
        button(t.name, () => {
          edit({ ...t.spec, lab: i < 2 ? spec.lab : t.spec.lab, task: spec.task, rule: spec.rule })
          say('已载入 ' + t.name)
        })
      )
    ),
    h(
      'p',
      null,
      toggle('使用项目内真实 CLI 和本地模拟供应商', !!spec.lab, (v) => update({ lab: v }))
    ),
    spec.lab &&
      h('p', null, '只运行内置计分题。每个阶段独立启动 CLI，平台会在临时配置中保存会话。没有付费推理。'),
    spec.lab &&
      h(
        'div',
        { className: 'capabilities' },
        button(
          discovery ? '刷新模型目录' : '正在核对模型回执…',
          () => refresh(generation + 1),
          false,
          !discovery
        ),
        discovery?.length === 0 && h('p', null, '没有检测到项目内 CLI，请查看 docs/compatibility.md。'),
        ...(discovery ?? []).map((p) =>
          h(
            'div',
            { key: p.platform },
            h('b', null, p.platform === 'dsh' ? 'DSH' : 'OpenCode'),
            h('span', null, p.error ? '无法读取目录' : p.models.map((m) => m.model).join(' / ')),
            h(
              'small',
              null,
              p.error
                ? '需检查安装'
                : p.models.some((m) => m.efforts.length)
                  ? '提供推理强度选项'
                  : '未提供推理强度选项'
            )
          )
        )
      ),
    spec.lab &&
      (spec.task !== example.task || (spec.rule ?? 'classic') !== 'classic') &&
      button('载入内置计分题', () => update({ task: example.task, rule: 'classic' })),
    !spec.lab &&
      h(
        'label',
        null,
        '计分规则 ',
        select(
          spec.rule ?? 'classic',
          data.rules.map((r) => [r.name, r.task]),
          (rule) => {
            const description = data.rules.find((r) => r.name === rule).task
            update({
              rule,
              task: rule === 'classic' ? example.task : description + '，暂停不加分，重开清零。'
            })
          },
          '计分规则'
        )
      ),
    h('h3', null, '任务需求'),
    h('textarea', {
      value: spec.task,
      readOnly: !!spec.lab,
      onChange: (e) => update({ task: e.target.value })
    }),
    h('p', null, '本页演练网页计分模块。文字传给规划阶段，计分规则决定代码模板与独立验收用例。'),
    h(
      'div',
      { className: 'bar' },
      h('h3', null, '阶段与模型'),
      toggle('规划', !spec.quick, (v) => update({ quick: !v, requireApproval: false })),
      !spec.quick &&
        toggle('编程前确认计划', !!spec.requireApproval, (v) => update({ requireApproval: v })),
      toggle('允许一次返工', !!spec.maxRepairs, (v) => update({ maxRepairs: Number(v) })),
      toggle('独立审查', spec.review !== false, (v) => update({ review: v }))
    ),
    table(['阶段', '平台', '供应商', '模型绑定', '权限'], rows),
    h(
      'label',
      null,
      '单次运行最多执行 ',
      select(
        spec.maxCalls || 4,
        [1, 2, 3, 4].map((n) => [n, n + ' 个模型阶段']),
        (v) => update({ maxCalls: Number(v) }),
        '调用上限'
      )
    ),
    h(
      'footer',
      null,
      h('input', { placeholder: '自定义模板名', value: name, onChange: (e) => rename(e.target.value) }),
      button(
        '保存模板',
        async () => {
          if (await post('/save', { name, spec })) say('模板已保存')
        },
        false,
        !name.trim() || missing
      ),
      button(
        spec.lab ? '启动 CLI 验证  →' : '开始模拟  →',
        async () => {
          const result = await post('/run', { spec })
          if (result) {
            pick(result.id)
            go(1)
            say('')
          }
        },
        true,
        missing ||
          !spec.task.trim() ||
          (spec.lab && (spec.task !== example.task || (spec.rule ?? 'classic') !== 'classic'))
      )
    )
  )
  const project = data.projects?.[projectIndex]
  const routeFor = (s) => overrides[s] ?? project.spec.routes[s] ?? project.spec.routes.build
  const projectStages = project
    ? ['plan', 'build', 'repair', 'review'].filter(
        (s) =>
          !(
            (s === 'review' && project.spec.review === false) ||
            (s === 'repair' && !project.spec.maxRepairs)
          )
      )
    : []
  const routes = Object.fromEntries(projectStages.map((s) => [s, routeFor(s)]))
  const routeExists = (r) =>
    data.models.some((m) => m.binding === r.binding && m.platform === r.platform)
  const available = project && Object.values(routes).every(routeExists)
  const platforms = [...new Set((data.models ?? []).map((m) => m.platform))]
  function chooseRoute(s, part) {
    bind({ ...overrides, [s]: { ...routeFor(s), ...part } })
  }
  const development = project
    ? h(
        'section',
        null,
        h(
          'div',
          { className: 'bar' },
          h('h3', null, '本地工程'),
          select(
            projectIndex,
            data.projects.map((p, i) => [i, p.name]),
            (v) => {
              chooseProject(Number(v))
              bind({})
              askFirst(false)
              setRouteName('')
              say('')
            },
            '工程配置'
          )
        ),
        h('p', null, project.spec.task),
        h(
          'div',
          { className: 'capabilities' },
          h('b', null, '原目录保持不变'),
          h('div', null, '允许生成或修改　' + project.write.join('、')),
          project.read.length > 0 && h('div', null, '只读参考　' + project.read.join('、')),
          h('div', null, '代码在独立目录生成，测试在 QuickJS 中执行。验收通过后可下载 Git 补丁。')
        ),
        h(
          'details',
          null,
          h('summary', null, project.checks.length + ' 项独立验收条件'),
          h('ol', null, ...project.checks.map((c) => h('li', { key: c }, c)))
        ),
        h('h3', null, '模型协作'),
        select(
          automatic ? 'auto' : 'manual',
          [
            ['manual', '手动分配'],
            ['auto', '按预算生成方案']
          ],
          (v) => setAutomatic(v === 'auto'),
          '分配方式'
        ),
        automatic
          ? h(AllocationPanel, {
              key: project.name,
              project,
              post,
              start: (id) => {
                pick(id)
                go(1)
                say('')
              }
            })
          : h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'bar' },
                button('恢复工程默认', () => {
                  bind({})
                  askFirst(false)
                  setRouteName('')
                  say('')
                }),
                ...(data.routings ?? [])
                  .filter((r) => r.project === project.name)
                  .map((r) =>
                    button(r.label, () => {
                      bind(r.routes)
                      askFirst(!!r.requireApproval)
                      setRouteName(r.label)
                      say('已载入 ' + r.label)
                    })
                  )
              ),
              table(
                ['阶段', '执行平台', '本机模型', '能力与参考价', '输入'],
                projectStages.map((s) => [
                  stages[s],
                  select(
                    routes[s].platform,
                    [
                      ...(!platforms.includes(routes[s].platform)
                        ? [[routes[s].platform, '缺少平台']]
                        : []),
                      ...platforms.map((p) => [p, p])
                    ],
                    (platform) => chooseRoute(s, { platform }),
                    stages[s] + '执行平台'
                  ),
                  select(
                    routes[s].binding,
                    [
                      ...(!routeExists(routes[s])
                        ? [[routes[s].binding, '缺少模型 ' + routes[s].binding]]
                        : []),
                      ...data.models
                        .filter((m) => m.platform === routes[s].platform)
                        .map((m) => [m.binding, m.model])
                    ],
                    (binding) => chooseRoute(s, { binding }),
                    stages[s] + '本机模型'
                  ),
                  modelInfo(
                    data.modelCatalog?.find(
                      ({ target }) =>
                        target.platform === routes[s].platform && target.binding === routes[s].binding
                    )
                  ),
                  {
                    plan: '需求、源码、验收条件',
                    build: '已验证的计划和源码',
                    repair: '失败项和待修源码',
                    review: '需求、计划、候选版本'
                  }[s]
                ])
              ),
              !available && h('p', null, '未找到所需模型，请按 docs/projects.md 安装或更换绑定。'),
              h(
                'div',
                { className: 'bar' },
                h('input', {
                  placeholder: '工程协作模板名',
                  maxLength: 50,
                  value: routeName,
                  onChange: (e) => setRouteName(e.target.value)
                }),
                button(
                  (data.routings ?? []).some(
                    (r) => r.project === project.name && r.label === routeName.trim()
                  )
                    ? '更新协作模板'
                    : '保存协作模板',
                  async () => {
                    if (
                      await post('/routing', {
                        name: project.name,
                        label: routeName,
                        spec: { routes, requireApproval: approval }
                      })
                    )
                      say('已保存 ' + routeName.trim())
                  },
                  false,
                  !available || !routeName.trim()
                )
              ),
              h(
                'footer',
                null,
                project.spec.requireApproval
                  ? '此工程要求批准计划'
                  : toggle('编程前确认计划', approval, askFirst),
                button(
                  sending ? '正在启动…' : '开始本地开发  →',
                  async () => {
                    send(true)
                    const result = await post('/develop', {
                      name: project.name,
                      spec: { routes, requireApproval: approval }
                    })
                    send(false)
                    if (result) {
                      pick(result.id)
                      go(1)
                      say('')
                    }
                  },
                  true,
                  !available || sending
                )
              )
            )
      )
    : h('p', null, '当前服务没有已登记的工程。')
  const timeline = current
    ? h(
        'section',
        null,
        select(
          current.id,
          runs.map((r) => [r.id, new Date(r.started).toLocaleString() + ' · ' + r.id.slice(0, 8)]),
          pick,
          '运行记录'
        ),
        h('h3', null, current.spec.task),
        current.allocation && h(BudgetProgress, { run: current, post }),
        current.allocationError &&
          h(
            'p',
            { role: 'alert' },
            {
              budget: '剩余预算不足',
              unknown_usage: '上次用量不完整',
              no_alternative: '没有符合预算和能力要求的替代方案，或已达重规划上限',
              replan_rejected: '重新分配未获批准',
              stale_plan: '工程、模型或报价已变化'
            }[current.allocationError] || '当前方案无法继续'
          ),
        h(
          'p',
          null,
          current.project
            ? current.project +
                (current.spec.routes?.plan?.platform === 'dsh-api'
                  ? ' · DSH API · 在原 DSH 会话审批和取消 · '
                  : ' · 本地推理 · ')
            : current.spec.lab
              ? '真实 CLI · 模拟供应商 · '
              : '模拟 · ',
          labels[current.status],
          ' · ',
          current.id
        ),
        current.parent &&
          runs.some((r) => r.id === current.parent) &&
          button('上一版 ' + current.parent.slice(0, 8), () => pick(current.parent)),
        ...runs
          .filter((r) => r.parent === current.id)
          .map((r) =>
            h(
              'span',
              { key: r.id },
              button('续改 ' + r.id.slice(0, 8), () => pick(r.id))
            )
          ),
        current.project &&
          developmentPlan?.steps &&
          h(
            'div',
            { className: 'capabilities' },
            h('b', null, '规划模型交接内容'),
            h('ol', null, ...developmentPlan.steps.map((step, i) => h('li', { key: i }, step)))
          ),
        current.spec.routes?.plan?.platform !== 'dsh-api' &&
          current.status === 'awaiting_approval' &&
          !current.replans?.some((r) => r.status === 'pending') &&
          developmentPlan &&
          h(
            'div',
            { className: 'capabilities' },
            h('b', null, '请在 15 分钟内确认计划'),
            h(
              'p',
              null,
              '写入独立目录中的 ' +
                developmentPlan.files.join('、') +
                '。验收条件包括' +
                developmentPlan.criteria.join('、') +
                '。'
            ),
            h(
              'div',
              null,
              button('批准并编程', () => post('/decision', { id: current.id, accepted: true }), true),
              button('拒绝计划', () => post('/decision', { id: current.id, accepted: false }))
            )
          ),
        current.spec.routes?.plan?.platform !== 'dsh-api' &&
          active(current) &&
          button(
            stopping === current.id ? '已提交取消' : '取消执行',
            async () => {
              if (await post('/cancel', { id: current.id })) stop(current.id)
            },
            false,
            stopping === current.id
          ),
        !current.project &&
          ['verification_error', 'cancelled', 'needs_review'].includes(current.status) &&
          current.events.at(-1)?.stage === 'check' &&
          button('核对版本并重新验收', async () => {
            const result = await post('/resume', { id: current.id })
            if (result) {
              pick(result.id)
              say('已在独立目录恢复')
            }
          }),
        table(
          [
            '阶段',
            '目标',
            '确认',
            '观测',
            ...(current.project ? ['网关请求', '模型推理'] : ['请求数']),
            '耗时',
            '结果',
            ...(current.project ? ['输入 Token', '输出 Token'] : ['模拟估算', '实付'])
          ],
          current.events.map((e) => [
            stages[e.stage] || (e.stage === 'approval' ? '确认计划' : '恢复'),
            e.target
              ? (e.target.platform === 'dsh-api'
                  ? e.target.provider + '/'
                  : current.spec.lab || current.project
                    ? e.target.platform + '/'
                    : '') + e.target.model
              : '本地',
            e.confirmed ? (e.evidence === 'dsh_prepared_call' ? 'DSH 路由已确认' : '已确认') : '—',
            e.observed || '—',
            ...(current.project ? [e.agentRequests ?? '—'] : []),
            e.requests ?? '—',
            e.ms == null ? '—' : e.ms + ' ms',
            e.errorCode || labels[e.state],
            ...(current.project
              ? [e.usage?.input ?? '—', e.usage?.output ?? '—']
              : [e.estimate ?? '—', '未知'])
          ])
        ),
        ...current.events
          .filter((e) => e.report?.failures.length)
          .map((e, i) =>
            h('p', { key: i }, '第 ' + (i + 1) + ' 次验收未通过 · ' + e.report.failures.join('、'))
          ),
        current.project &&
          current.events.at(-1)?.reason &&
          h('p', null, '审查意见 · ' + current.events.at(-1).reason),
        current.project &&
          current.events
            .filter((e) => e.report)
            .map((e, i) =>
              h(
                'div',
                { key: 'test' + i },
                h(
                  'p',
                  null,
                  '第 ' +
                    (i + 1) +
                    ' 次验收 · ' +
                    (e.report.count - e.report.failures.length) +
                    ' / ' +
                    e.report.count +
                    ' 通过'
                ),
                e.report.diagnostics
                  ? h('pre', null, '类型检查未通过，行为用例未执行\n' + e.report.diagnostics.join('\n'))
                  : e.report.failures.length > 0 &&
                      h(
                        'ul',
                        null,
                        ...e.report.failures.map((f, i) =>
                          h(
                            'li',
                            { key: f },
                            [f, checkReasons[e.report.reasons?.[i]]].filter(Boolean).join(' · ')
                          )
                        )
                      )
              )
            ),
        current.project &&
          current.status === 'passed' &&
          h(
            'p',
            null,
            current.patchSha256
              ? h('a', { href: '/patch/' + current.id, download: true }, '下载通过验收的补丁 ↓')
              : '历史记录没有补丁摘要，请重新运行后下载',
            current.patchSha256 &&
              '　先在工程根目录执行 git -c core.autocrlf=false apply --check -p2 补丁路径'
          ),
        current.receipts?.length > 0 &&
          h(
            'details',
            null,
            h('summary', null, '本机供应商接收记录 · ' + current.receipts.length + ' 次请求'),
            table(
              ['时间', '阶段', '供应商', '模型'],
              current.receipts.map((r) => [
                new Date(r.at).toLocaleTimeString(),
                stages[r.stage],
                r.provider,
                r.model
              ])
            )
          ),
        h('h3', null, '模块快照'),
        h(
          'div',
          { className: 'bar' },
          ...current.events
            .filter((e) => e.version)
            .map((e) =>
              button(
                (e.diff === 'added'
                  ? '新增'
                  : e.diff === 'modified'
                    ? '修改'
                    : e.diff === 'unchanged'
                      ? '未变更'
                      : '恢复') +
                  ' ' +
                  (current.project ? e.files?.join('、') || '相同版本' : 'score.mjs') +
                  ' · ' +
                  e.version.slice(0, 10),
                async () => {
                  const result = await post('/artifact', { id: current.id, version: e.version })
                  if (result) show({ id: current.id, version: e.version, code: result.code })
                },
                snapshot?.version === e.version
              )
            )
        ),
        snapshot?.id === current.id &&
          h(
            'div',
            null,
            current.project
              ? Object.entries(JSON.parse(snapshot.code)).map(([file, code]) =>
                  h('div', { key: file }, h('h4', null, file), h('pre', null, code))
                )
              : h('pre', null, snapshot.code),
            button('查看 Git 差异', async () => {
              const result = await post('/audit', { id: current.id, version: snapshot.version })
              if (result) show({ ...snapshot, diff: result.diff })
              else say('无法读取差异，请检查 Git 和快照版本')
            }),
            snapshot.diff !== undefined &&
              h(
                'pre',
                null,
                ...(snapshot.diff || '无变更').split('\n').map((line, i) =>
                  h(
                    'span',
                    {
                      key: i,
                      className: line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : ''
                    },
                    line + '\n'
                  )
                )
              )
          )
      )
    : h('p', null, '等待首次运行')
  const filtered = runs.filter(
    (r) => mode === 'all' || (mode === 'simulation' ? !r.project : r.project === mode)
  )
  const completed = filtered.filter((r) => !active(r))
  const passed = completed.filter((r) => r.status === 'passed')
  const totals = [
    ['已结束', completed.length],
    ['通过率', completed.length ? Math.round((100 * passed.length) / completed.length) + '%' : '—'],
    [
      '返工次数',
      completed.reduce((sum, r) => sum + r.events.filter((e) => e.stage === 'repair').length, 0)
    ],
    ['已观测推理', completed.reduce((sum, r) => sum + (r.usageTotals?.observedRequests || 0), 0)]
  ]
  const compare = h(
    'section',
    null,
    h(
      'div',
      { className: 'bar' },
      h('h3', null, '统计范围'),
      select(
        mode,
        [
          ['all', '全部运行'],
          ['simulation', '模拟供应商'],
          ...[...new Set(runs.filter((r) => r.project).map((r) => r.project))].map((p) => [p, p])
        ],
        filterMode,
        '按工程筛选'
      )
    ),
    h(
      'div',
      { className: 'metrics' },
      ...totals.map(([text, value]) =>
        h('div', { key: text }, h('span', null, text), h('strong', null, value))
      )
    ),
    h(
      'div',
      { className: 'bar' },
      h('p', null, '最近 50 次运行 · 模拟估算使用虚拟单位，包含失败与返工。点击编号查看时间线。'),
      h('a', { href: '/runs.csv', download: 'agentweave-runs.csv' }, '导出阶段 CSV ↓')
    ),
    table(
      [
        '运行',
        '任务',
        '状态',
        '模式',
        '耗时',
        ...Object.values(stages),
        '观测 / DSH 路由 / 网关',
        '输入 / 输出 Token',
        '估算',
        '实付'
      ],
      filtered.map((r) => [
        button(r.id.slice(0, 8), () => {
          pick(r.id)
          go(1)
        }),
        h('span', { title: r.spec.task }, r.spec.task.slice(0, 14)),
        labels[r.status],
        r.project
          ? r.spec.routes?.plan?.platform === 'dsh-api'
            ? 'DSH API'
            : '本地推理'
          : r.spec.lab
            ? 'CLI'
            : '模拟',
        r.ended ? ((r.ended - r.started) / 1000).toFixed(2) + ' s' : '—',
        ...Object.keys(stages).map((s) => r.events.filter((e) => e.stage === s).length),
        r.usageTotals
          ? [
              r.usageTotals.observedRequests,
              r.usageTotals.preparedRequests,
              r.usageTotals.gatewayRequests
            ].join(' / ')
          : '—',
        r.usageTotals ? usageText(r.usageTotals) : '—',
        r.usageTotals
          ? estimateText(r.usageTotals)
          : r.project || r.spec.lab
            ? '未知'
            : r.events.reduce((v, e) => v + (e.estimate || 0), 0).toFixed(2),
        '未知'
      ])
    )
  )
  return h(
    'main',
    null,
    tabs,
    h('h1', null, title[page]),
    notice && h('p', { role: 'status' }, notice),
    [config, timeline, compare, development][page]
  )
}
ReactDOM.createRoot(document.getElementById('app')).render(h(App))
