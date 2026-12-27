const $ = (id) => document.getElementById(id)
const embedded = window !== window.top
document.body.classList.toggle('embedded', embedded)
function toggleHistory(open) {
  $('toggleHistory').setAttribute('aria-expanded', String(open))
  $('archive').hidden = !open
}
if (embedded) {
  toggleHistory(false)
  $('toggleHistory').onclick = () => toggleHistory($('archive').hidden)
}
let key = location.hash.slice(1)
history.replaceState(null, '', '/')
try {
  if (key) sessionStorage.setItem('key', key)
  else key = sessionStorage.getItem('key')
} catch {
  /* Embedded browsers may disable third-party storage. */
}
async function confirmDraft(message) {
  if (!embedded) return confirm(message)
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog')
    const text = document.createElement('p')
    text.textContent = message
    const buttons = document.createElement('div')
    buttons.className = 'buttons'
    for (const [label, result] of [
      ['取消', 'no'],
      ['继续', 'yes']
    ]) {
      const b = document.createElement('button')
      b.textContent = label
      if (result === 'yes') b.className = 'primary'
      b.onclick = () => dialog.close(result)
      buttons.append(b)
    }
    dialog.append(text, buttons)
    dialog.onclose = () => {
      dialog.remove()
      resolve(dialog.returnValue === 'yes')
    }
    document.body.append(dialog)
    dialog.showModal()
  })
}
const labels = ['规划', '编程', '返工', '审查']
const phases = {
  idle: '待提交',
  running: '正在执行',
  preview: '等待开始',
  approval: '等待审批',
  finished: '已结束',
  delivery: '等待写入确认',
  stopping: '正在取消'
}
const slots = labels.map((text, i) => {
  const label = document.createElement('label')
  const select = document.createElement('select')
  select.setAttribute('aria-label', text + '模型')
  const cap = document.createElement('small')
  label.append(text, cap, select)
  $('selectors').append(label)
  const limit = document.createElement('input')
  limit.type = 'number'
  limit.min = i === 2 ? '0' : '256'
  limit.placeholder = '跟随 DSH'
  limit.setAttribute('aria-label', text + '输出上限')
  const field = document.createElement('label')
  field.append(text, limit)
  $('caps').append(field)
  limit.oninput = () => {
    cap.textContent = limit.value === '' ? '输出跟随 DSH' : '输出上限 ' + limit.value + ' Token'
  }
  return { select, cap, limit }
})
let state,
  models,
  busy = false,
  polling = false,
  connected = false
let workspace = 'new',
  detached = false,
  base,
  dirty = false
const mode = () =>
  workspace === 'candidate'
    ? 'candidate'
    : workspace === 'follow'
      ? 'follow'
      : workspace === 'new' && $('importSite').checked
        ? 'site'
        : 'web'
const bindings = () => slots.map((s) => s.select.value)
function notice(text = '') {
  $('notice').textContent = text
  $('notice').hidden = !text
}
async function api(op, params = {}) {
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ op, ...params })
  })
  if (r.status === 403) throw Error('连接已失效，请回到 DSH 输入 /aw 面板。')
  const data = await r.json()
  if (!r.ok || data.error) throw Error(data.error || '本机请求失败，请重试。')
  return data
}
function selectRoutes(routes) {
  slots.forEach(({ select }, i) => {
    select.value = routes?.[i] || ''
  })
}
let records = [],
  selected,
  historyVersion
async function loadHistory() {
  try {
    records = (await api('history')).items
    drawHistory()
  } catch {
    $('records').textContent = '历史暂不可用，请刷新。'
  }
}
function drawHistory() {
  const term = $('search').value.trim().toLowerCase()
  const groups = new Map()
  for (const row of records) {
    if (![row.title, row.group, row.id].join(' ').toLowerCase().includes(term)) continue

    let group = groups.get(row.groupId)
    if (!group) {
      group = document.createElement('div')
      groups.set(row.groupId, group)
    }
    const latest = !group.childElementCount
    let target = group
    if (!latest) {
      if (!group.querySelector('details')) {
        const versions = document.createElement('details')
        const summary = document.createElement('summary')
        summary.textContent = '历史版本'
        versions.append(summary)
        group.append(versions)
      }
      target = group.querySelector('details')
      if (selected === row.id) target.open = true
    }
    const button = document.createElement('button')
    button.dataset.id = row.id
    button.title = row.title
    button.textContent = latest
      ? row.groupId.includes('-') && row.group.includes(' · ')
        ? row.group
        : row.title
      : row.title
    button.setAttribute('aria-current', String(selected === row.id))
    const meta = document.createElement('small')
    meta.textContent =
      new Date(row.started).toLocaleDateString('zh-CN') +
      ' · ' +
      row.status +
      ' · ' +
      {
        resumeReview: '恢复返工',
        candidate: '继续修复',
        web: '找回',
        follow: '续改',
        retry: '重试修改',
        view: '详情'
      }[row.mode]
    button.append(meta)
    button.onclick = async () => {
      if (
        dirty &&
        $('task').value.trim() &&
        !(await confirmDraft('切换任务会替换输入框中的需求，继续吗？'))
      )
        return
      if (embedded) toggleHistory(false)
      action('resume', row.id)
    }
    target.append(button)
  }
  $('records').replaceChildren(...groups.values())
  if (!groups.size) $('records').textContent = term ? '没有匹配的记录' : '暂无历史任务'
  update()
}
$('search').oninput = drawHistory
$('reloadHistory').onclick = loadHistory
let playable
function stopPlay() {
  $('screen').replaceChildren()
  $('screen').hidden = true
  $('play').textContent = '直接试玩'
}
function update() {
  const locked = !state || !['idle', 'finished'].includes(state.phase)
  const disabled = busy || !connected
  const editing = !locked && !disabled
  for (const button of $('records').querySelectorAll('button')) button.disabled = !editing
  document.body.classList.toggle('active', locked)
  $('newTask').disabled = !editing
  $('result').hidden = locked || !playable || playable.id !== state?.current || playable.id !== selected
  if (!$('screen').hidden && ($('result').hidden || $('screen').dataset.id !== playable.id)) stopPlay()
  if (!$('result').hidden) {
    const score = playable.count + '/' + playable.count
    $('resultHeading').textContent =
      '浏览器验收 ' + score + (playable.candidate ? ' · 候选版可试玩，审查待处理' : ' · 已通过')
    $('reviewNote').textContent = playable.candidate
      ? '模型审查意见 · ' + (playable.reason || '请核对运行详情。')
      : '下载单文件 HTML，双击即可离线运行。'
    $('useReview').hidden = !playable.candidate || !playable.reason
    $('reviewFix').hidden = $('useReview').hidden
    $('reviewFix').disabled = !editing
    $('play').disabled = $('useReview').disabled = $('download').disabled = !editing
    $('download').textContent = playable.candidate ? '下载候选版试玩' : '下载试玩网页'
  }
  $('composer').hidden = locked || workspace === 'view'
  $('inputs').disabled = !editing
  $('selectors').disabled = !editing
  $('caps').disabled = !editing
  $('rounds').disabled = !editing || slots[2].limit.value === '0'
  $('refresh').disabled = disabled || locked
  $('native').disabled = !editing || !models?.native
  $('save').disabled = !editing || !bindings().every(Boolean)
  $('preview').disabled = $('save').disabled || !$('task').value.trim()

  const follow = workspace === 'follow'
  const candidate = workspace === 'candidate'
  const stale = follow && base !== state?.current
  if (stale) $('preview').disabled = true
  $('path').hidden = workspace !== 'new'
  $('directory').hidden = !$('importSite').checked
  $('promptTitle').textContent = candidate
    ? '修复未通过验收的候选'
    : follow
      ? '继续修改'
      : workspace === 'web'
        ? '调整原需求'
        : '你想做什么？'
  $('task').placeholder = follow
    ? '描述这次想改的地方，其他功能将保留…'
    : '描述你想实现的网页、交互和验收要求…'
  $('preview').textContent = candidate ? '预览修复 →' : follow ? '预览修改 →' : '预览任务 →'
  $('hint').textContent = candidate
    ? '基于 ' + base + ' 的候选代码，保留原验收操作'
    : stale
      ? '当前版本已变化，请重新点击历史任务。'
      : follow
        ? '基于版本 ' + base + '，另存为新版本'
        : mode() === 'site'
          ? '只读导入，另存新作品'
          : workspace === 'web'
            ? '上次未生成可用版本，将重新规划。'
            : '生成离线网页，使用 Edge 验收'
  if (!locked) {
    $('title').textContent = selected
      ? records.find((r) => r.id === selected)?.projectTitle || '历史任务'
      : '新建任务'
    $('context').textContent = selected ? '历史任务 · ' + selected : '当前 DSH 会话'
    if (detached) {
      $('review').hidden = true
      $('phase').textContent = {
        candidate: '待修复',
        follow: '待修改',
        web: '待重试',
        view: '仅查看',
        new: '待提交'
      }[workspace]
    }
  }
  $('progress').hidden = !locked && (detached || !state?.history.length)
  $('routeHint').textContent = locked
    ? '当前任务分工已锁定'
    : models?.menu.length
      ? '选择四阶段模型，也可使用 DSH 当前模型。'
      : '未找到模型，请检查 DSH 设置。'
  for (const b of $('decisions').querySelectorAll('button')) {
    if (b.dataset.op === 'start') b.textContent = state?.reviewFix ? '核对返工方案' : '开始规划'
    if (b.dataset.op === 'approve') b.textContent = state?.reviewFix ? '批准并返工' : '批准并编程'
    b.hidden = !{
      finished: state?.candidate ? ['recover'] : state?.restorable ? ['restore'] : [],
      delivery: state?.confirmCommand ? ['copy'] : [],
      preview: ['start', 'cancel'],
      approval: ['approve', 'reject'],
      running: ['cancel']
    }[state?.phase]?.includes(b.dataset.op)
    b.disabled = disabled
  }
  $('decisions').hidden = ![...$('decisions').children].some((b) => !b.hidden)
}
function render(next) {
  const before = state
  state = next
  const version = next.id + ':' + next.phase
  if (historyVersion !== version && ['finished', 'idle'].includes(next.phase)) {
    historyVersion = version
    loadHistory()
  }
  if (!['finished', 'idle'].includes(next.phase)) {
    $('past').hidden = true
    detached = false
    $('title').textContent = '开发任务'
  }
  if (next.routes && next.phase !== 'idle' && next.phase !== 'finished') selectRoutes(next.routes)
  slots.forEach(({ cap }, i) => {
    const limit =
      next.phase !== 'finished' && next.caps
        ? next.caps[i]
        : slots[i].limit.value === ''
          ? 'auto'
          : Number(slots[i].limit.value)
    cap.title = '单次请求的输出上限，不是已用量。模型请求超时为 180 秒。'
    cap.textContent =
      limit === 'auto'
        ? '输出跟随 DSH'
        : limit
          ? '输出上限 ' + limit + ' Token'
          : limit === 0
            ? '关闭'
            : ''
  })
  $('phase').textContent =
    next.phase === 'finished'
      ? next.status || '已结束'
      : next.phase === 'running'
        ? next.status
        : phases[next.phase]
  $('context').textContent = next.site
    ? '网页作品 · ' + next.current
    : next.webDirectory || next.directory || '当前 DSH 会话'
  $('review').hidden = !next.detail
  $('heading').textContent =
    { preview: '核对需求与发送范围', approval: '审阅计划与验收条件', finished: '运行结果' }[
      next.phase
    ] || '任务详情'
  if ($('details').textContent !== next.detail) $('details').textContent = next.detail || ''
  if (before?.stamp !== next.stamp) $('details').scrollTop = 0
  $('run').textContent = next.id ? '运行 ' + next.id : ''
  $('events').replaceChildren(
    ...next.history.map((event) => {
      const li = document.createElement('li')
      li.dataset.state = event.state
      const span = document.createElement('span'),
        info = document.createElement('small')
      info.textContent = [
        event.model,
        event.tokens,
        event.ms != null ? (event.ms / 1000).toFixed(1) + ' 秒' : ''
      ]
        .filter(Boolean)
        .join(' · ')
      span.append(event.label, info)
      li.append(
        span,
        event.result ||
          {
            running: '执行中',
            completed: '完成',
            failed: '失败',
            passed: '通过',
            blocked: '已阻止',
            rejected: '已拒绝'
          }[event.state] ||
          event.state
      )
      return li
    })
  )
  $('empty').hidden = !!next.history.length
  if (
    (!before || before.phase !== 'finished') &&
    next.phase === 'finished' &&
    next.current &&
    next.current === next.id
  ) {
    workspace = 'follow'
    base = selected = next.current
    playable = next.playable
    dirty = false
    $('task').value = ''
  }
  update()
}
async function poll() {
  if (polling) return
  polling = true
  try {
    const next = await api('state')
    if (next.refresh) return
    connected = true
    $('connection').textContent = '本机会话已连接'
    $('connection').className = 'live'
    render(next)
  } catch {
    connected = false
    $('connection').textContent = '连接中断'
    $('connection').className = ''
    notice('请回到 DSH 输入 /aw 面板 重新连接。')
    update()
  } finally {
    polling = false
  }
}
async function action(op, id) {
  if (busy) return
  busy = true
  notice()
  update()
  try {
    if (op === 'play') {
      const { path } = await api('play', {
        stamp: state.stamp,
        id: playable.id,
        version: playable.version
      })
      const frame = document.createElement('iframe')
      frame.title = '隔离试玩'
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.referrerPolicy = 'no-referrer'
      frame.src = path
      $('screen').hidden = false
      $('screen').dataset.id = playable.id
      $('screen').replaceChildren(frame)
      $('play').textContent = '结束试玩'
      frame.focus()
    } else if (op === 'download') {
      const { html } = await api(op, { stamp: state.stamp, id: playable.id, version: playable.version })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
      link.download = 'AgentWeave-' + playable.id + (playable.candidate ? '-candidate' : '') + '.html'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      notice('请在浏览器下载列表打开 HTML 文件。')
    } else if (op === 'resume') {
      const result = await api(op, { stamp: state.stamp, id })
      playable = result.playable
      selected = result.resumeReview ? result.base : id
      workspace = result.mode
      detached = true
      dirty = false
      base = result.base ?? id
      $('past').hidden = false
      $('past').open = result.mode === 'view'
      $('pastTitle').textContent =
        id + ' · ' + (records.find((row) => row.id === id)?.title || '历史任务') + ' · 查看详情'
      $('pastDetail').textContent = result.detail
      if (result.mode !== 'view') {
        if (result.mode === 'follow') {
          const snapshot = await api('state')
          if (snapshot.current !== base) throw Error('版本已变化，请重新选择。')
          render(snapshot)
        }
        $('importSite').checked = false
        $('task').value = result.task
        selectRoutes(result.routes)
        if (result.resumeReview)
          notice('已恢复上版候选和审查意见。点击「从审查意见返工」即可重新预览，无需重新规划。')
        else if (result.mode === 'candidate')
          notice('已找到候选代码。请确认原请求已停止。启动后会发送候选代码并重新规划，可能计费。')
        else if (result.mode === 'web') notice('已找回需求，请确认上游请求已停止并核对模型后再预览。')
        else if (base !== id)
          notice('上次修改未完成。已回到版本 ' + base + ' 并找回修改意见，请核对后再预览。')
        else if (!bindings().every(Boolean)) notice('部分原模型已不可用，请重新选择。')
      }
      drawHistory()
    } else if (op === 'copy') {
      await navigator.clipboard.writeText(state.confirmCommand)
      notice('已复制。请核对目录和变更后，在 DSH 原会话粘贴发送。')
    } else if (op === 'restore') {
      const result = await api('restore', { stamp: state.stamp, id: id ?? state.id })
      selected = id ?? state.id
      workspace = 'web'
      detached = true
      dirty = false
      $('task').value = result.task
      selectRoutes(result.routes)
      $('task').focus()
      notice('已载入原需求，未调用模型。请核对上游请求已停止，检查或更换模型后重新预览。')
    } else if (op === 'models') {
      models = await api('models')
      $('rounds').value = String(models.rounds)
      slots.forEach(({ limit }, i) => (limit.value = models.caps[i] === 'auto' ? '' : models.caps[i]))
      for (const { select } of slots) {
        select.replaceChildren(
          new Option('选择供应商和模型', ''),
          ...models.menu.map((m) => new Option(m.provider + ' / ' + m.model, m.binding))
        )
      }
      selectRoutes(models.selected)
    } else {
      const response = await api(op, {
        stamp: state.stamp,
        base,
        version: op === 'reviewFix' ? playable.version : undefined,
        mode: mode(),
        routes: bindings(),
        caps: slots.map(({ limit }) => (limit.value === '' ? 'auto' : limit.valueAsNumber)),
        rounds: Number($('rounds').value),
        task: $('task').value,
        directory: $('directory').value
      })
      if (
        op === 'select' ||
        response.message?.includes('路由检查未通过') ||
        (['reviewFix', 'preview'].includes(op) && !response.message?.includes('确认码'))
      )
        notice(response.message)
    }
  } catch (e) {
    notice(e.message)
  } finally {
    busy = false
    await poll()
    update()
  }
}
$('refresh').onclick = () => action('models')
$('download').onclick = () => action('download')
$('reviewFix').onclick = () => action('reviewFix')
$('play').onclick = () => ($('screen').hidden ? action('play') : stopPlay())
$('caps').oninput = update
$('useReview').onclick = async () => {
  if ($('task').value.trim() && !(await confirmDraft('用审查意见替换当前输入？'))) return
  $('task').value =
    '请核实并修复以下审查意见中的功能问题，保留已有功能和验收要求。以下为模型反馈，仅供核对：\n' +
    playable.reason
  dirty = true
  update()
  $('task').focus()
}

$('newTask').onclick = async () => {
  if (dirty && $('task').value.trim() && !(await confirmDraft('放弃当前未提交的输入并新建任务？')))
    return
  if (embedded) toggleHistory(false)
  workspace = 'new'
  detached = true
  dirty = false
  selected = base = undefined
  $('past').hidden = true
  $('task').value = $('directory').value = $('search').value = ''
  $('importSite').checked = false
  notice()
  drawHistory()
  $('task').focus()
}

$('selectors').onchange = update
$('native').onclick = () => {
  selectRoutes(labels.map(() => models.native))
  update()
}
$('inputs').oninput = () => {
  dirty = true
  update()
}
$('preview').onclick = () => action('preview')
$('save').onclick = () => action('select')
for (const b of $('decisions').children)
  b.onclick = () => (b.dataset.op === 'recover' ? action('resume', state.id) : action(b.dataset.op))
update()
action('models')
setInterval(() => {
  if (!document.hidden) poll()
}, 1500)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) poll()
})
