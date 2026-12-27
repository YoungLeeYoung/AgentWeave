// DSH client module. Tab state belongs to the current Session slot.
window.__ModuleLoader__.load({
  id: 'agentweave-sidebar',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const launchers = new Map()
    function Composer({ sessionId }) {
      return h(
        'button',
        {
          type: 'button',
          title: 'AgentWeave · 当前工作区',
          style: {
            border: 0,
            padding: '5px 9px',
            fontSize: 13,
            color: 'inherit',
            background: 'transparent',
            cursor: 'pointer'
          },
          onClick: (e) => launchers.get(sessionId)?.(e.currentTarget.getBoundingClientRect())
        },
        'AgentWeave'
      )
    }
    function Conversation({ sessionId, useInput, inputActions }) {
      return h(Task, { key: sessionId, sessionId, input: useInput((s) => s), inputActions })
    }
    function Task({ sessionId, input, inputActions }) {
      const box = React.useRef(null)
      const previewDraft = React.useRef(null)
      const [folded, fold] = React.useState(false)
      const [patch, showPatch] = React.useState('')
      const [pending, pendingOp] = React.useState('')
      const [state, set] = React.useState(null)
      const [models, list] = React.useState(null)
      const [routes, choose] = React.useState([])
      const [notice, tell] = React.useState('')
      const [busy, lock] = React.useState(false)
      const [opened, toggle] = React.useState(false)
      const [mode, change] = React.useState('project')
      const [picker, pick] = React.useState(null)
      const [entry, selectEntry] = React.useState('')
      const [filter, search] = React.useState('')
      const stages = ['规划', '编程', '返工', '审查']
      const request = async (op, extra = {}) => {
        const r = await fetch('/agentweave/launch', {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'X-AgentWeave-Session': sessionId,
            'X-AgentWeave-Composer': '1',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ op, stamp: state?.stamp, ...extra })
        })
        if (!r.ok) throw Error()
        return r.json()
      }
      async function run(op) {
        if (busy) return
        lock(true)
        pendingOp(op)
        try {
          let outcome
          if (op === 'models') {
            const m = await request(op)
            list(m.menu)
            choose(m.selected ?? Array(4).fill(m.native ?? ''))
            tell('')
          } else if (op === 'download') {
            const r = await request('download', {
              cwd: state.cwd,
              base: state.current,
              version: state.playable.version
            })
            if (!r.html) {
              tell(r.error || '未获取到已验收的网页。')
              return
            }
            const link = document.createElement('a')
            link.href = URL.createObjectURL(new Blob([r.html], { type: 'text/html;charset=utf-8' }))
            link.download =
              'AgentWeave-' + state.current + (state.playable.candidate ? '-candidate' : '') + '.html'
            link.click()
            setTimeout(() => URL.revokeObjectURL(link.href), 30000)
            return
          } else if (op === 'diff') {
            if (patch) {
              showPatch('')
              return
            }
            const r = await request(op, { cwd: state.cwd, base: state.current })
            showPatch(r.message || '')
            tell(r.error || '')
            return
          } else if (op !== 'state') {
            const r = await request(
              op,
              op === 'preview'
                ? {
                    mode,
                    task: input.draft,
                    routes,
                    cwd: state.cwd,
                    entry: state.entries && mode === 'project' ? entry : undefined
                  }
                : {
                    cwd: state.cwd,
                    base: state.current,
                    digest: state.digest,
                    task: op === 'follow' ? input.draft : undefined
                  }
            )
            outcome = r
          }
          let next = await request('state')
          if (next.refresh) next = await request('state')
          if (next.stamp !== state?.stamp) {
            if (!next.refresh) {
              showPatch('')
              fold(false)
            }
            selectEntry('')
            search('')
          }
          if (['preview', 'follow'].includes(op) && next.phase === 'preview' && !outcome?.error) {
            previewDraft.current = { rev: input.draftRev, stamp: next.stamp }
            box.current?.hidePopover()
          }
          if (
            op === 'start' &&
            !outcome?.error &&
            ['approval', 'running', 'finished'].includes(next.phase) &&
            previewDraft.current?.stamp === state.stamp &&
            inputActions.captureInsertion().draftRev === previewDraft.current.rev
          ) {
            inputActions.setDraft('')
            previewDraft.current = null
          }
          if (outcome) tell(outcome.error || (next.stamp === state?.stamp ? outcome.message : '') || '')
          if (!next.refresh) set(next)
          else tell('任务正在切换，请刷新核对进度。')
        } catch {
          tell('连接中断，请重新打开核对任务进度。')
          set(null)
        } finally {
          lock(false)
          pendingOp('')
        }
      }
      React.useEffect(() => {
        const open = (rect) => {
          const el = box.current
          el.style.left = Math.max(8, Math.min(rect.left, innerWidth - 408)) + 'px'
          el.style.bottom = innerHeight - rect.top + 8 + 'px'
          el.togglePopover()
        }
        launchers.set(sessionId, open)
        run('state')
        return () => {
          if (launchers.get(sessionId) === open) launchers.delete(sessionId)
        }
      }, [sessionId])
      React.useEffect(() => {
        if (busy || !['running', 'stopping'].includes(state?.phase)) return
        const timer = setTimeout(() => run('state'), 1800)
        return () => clearTimeout(timer)
      }, [opened, busy, state])
      const style = {
        border: '1px solid #8886',
        borderRadius: 8,
        padding: '5px 9px',
        color: 'inherit',
        background: 'transparent',
        cursor: 'pointer',
        fontSize: 13
      }
      const button = (label, op, disabled = false) =>
        h('button', { type: 'button', style, disabled: busy || disabled, onClick: () => run(op) }, label)
      const ready = ['idle', 'finished'].includes(state?.phase)
      const plain =
        input.phase === 'plain' &&
        !input.attachmentIds.length &&
        !input.draft.trimStart().startsWith('/')
      return h(
        React.Fragment,
        null,
        !opened &&
          ((state && state.phase !== 'idle' && !state.entries) || notice) &&
          h(
            'section',
            {
              'aria-label': 'AgentWeave 任务',
              style: {
                padding: '10px 14px',
                border: '1px solid var(--dsw-alias-border-l1,#8885)',
                borderRadius: 14,
                background: 'var(--dsw-alias-bg-module-platform,Canvas)',
                color: 'var(--dsw-alias-label-primary,CanvasText)',
                fontSize: 13,
                lineHeight: 1.6,
                width: '100%',
                boxSizing: 'border-box',
                minWidth: 0
              }
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('strong', null, 'AgentWeave'),
              h(
                'span',
                { 'aria-live': 'polite' },
                {
                  start: '正在规划',
                  approve: '正在开发',
                  follow: '正在准备续改',
                  apply: '复测中',
                  confirm: '正在写入',
                  diff: '读取差异'
                }[pending] ||
                  { preview: '待启动', approval: '待审批', delivery: '待确认写入' }[state?.phase] ||
                  state?.status ||
                  '请刷新'
              ),
              h('span', { style: { opacity: 0.65, flex: 1 } }, state?.id),
              button('刷新', 'state'),
              h(
                'button',
                { type: 'button', style, onClick: () => fold(!folded) },
                folded ? '展开' : '收起'
              )
            ),
            !folded &&
              h(
                React.Fragment,
                null,
                !!state?.history.length &&
                  h(
                    'div',
                    {
                      style: {
                        display: 'flex',
                        gap: 12,
                        overflowX: 'auto',
                        whiteSpace: 'nowrap',
                        padding: '4px 0'
                      }
                    },
                    state.history.map((e, i) =>
                      h(
                        'span',
                        { key: i, title: [e.model, e.tokens].filter(Boolean).join(' · ') },
                        e.label + ' ' + (e.result || e.state)
                      )
                    )
                  ),
                h(
                  'div',
                  {
                    key: patch ? 'patch' : state?.stamp,
                    style: {
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                      maxHeight: '23vh',
                      overflowY: 'auto',
                      margin: '6px 0'
                    }
                  },
                  !patch && state?.detail,
                  notice && notice !== state?.detail && h('div', { role: 'status' }, notice),
                  patch && h('pre', { style: { whiteSpace: 'pre-wrap' } }, patch)
                ),
                h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
                  state?.phase === 'preview' && button('开始规划 · 可能计费', 'start'),
                  state?.phase === 'approval' && button('批准开发 · 可能计费', 'approve'),
                  state?.phase === 'approval' && button('拒绝', 'reject'),
                  (['preview', 'running'].includes(state?.phase) || state?.digest) &&
                    button('取消任务', 'cancel'),
                  state?.canApply && button(patch ? '返回结果' : '查看差异', 'diff'),
                  state?.follow &&
                    state.playable &&
                    button(state.playable.candidate ? '下载候选网页' : '下载网页', 'download'),
                  state?.canApply && button('复测并预览写入', 'apply'),
                  state?.digest && button('确认写入本机文件', 'confirm'),
                  state?.follow && button('继续开发', 'follow', !plain || !input.draft.trim()),
                  state?.follow && h('span', null, '在下方输入修改意见，再点「继续开发」')
                )
              )
          ),
        h(
          'section',
          {
            popover: 'auto',
            ref: box,
            onToggle: (e) => {
              const open = e.currentTarget.matches(':popover-open')
              toggle(open)
              pick(null)
              if (open) run('models')
            },
            style: {
              position: 'fixed',
              inset: 'auto',
              margin: 0,
              width: 'min(400px,94vw)',
              boxSizing: 'border-box',
              maxHeight: '56vh',
              overflow: 'auto',
              padding: 16,
              borderRadius: 15,
              border: '1px solid #8885',
              boxShadow: '0 8px 32px #0003',
              fontSize: 13,
              lineHeight: 1.6,
              overflowWrap: 'anywhere',
              background: 'var(--dsw-alias-bg-module-platform, Canvas)',
              color: 'var(--dsw-alias-label-primary, CanvasText)'
            }
          },
          h('strong', null, 'AgentWeave · 当前工作区'),
          h('div', null, state?.cwd ?? (busy ? '正在连接…' : '请打开本机项目')),
          ready &&
            models &&
            h(
              'div',
              null,
              h(
                'div',
                { style: { display: 'flex', gap: 5, marginTop: 8 } },
                [
                  ['project', '当前工程'],
                  ['site', '当前网页'],
                  ['web', '新建网页']
                ].map(([id, label]) =>
                  h(
                    'button',
                    {
                      key: id,
                      type: 'button',
                      'aria-pressed': mode === id,
                      style: {
                        ...style,
                        background:
                          mode === id ? 'var(--dsw-alias-interactive-bg-hover,#8884)' : 'transparent',
                        fontWeight: mode === id ? 600 : 400
                      },
                      onClick: () => {
                        change(id)
                        pick(null)
                        tell('')
                      }
                    },
                    label
                  )
                )
              ),
              mode === 'web' && h('div', null, '生成独立网页，可试玩和下载，不覆盖工作区。'),
              mode === 'project' &&
                state.entries &&
                h(
                  'div',
                  { style: { marginTop: 8 } },
                  h(
                    'div',
                    null,
                    state.entries.length
                      ? '未确定入口，选择要修改的文件或新建模块。'
                      : '未找到可用的 JS/TS 文件。制作网页或小游戏请选择「新建网页」，也可以新建模块。'
                  ),
                  state.entries.length > 0 &&
                    h('input', {
                      style: { ...style, width: '100%', cursor: 'text' },
                      placeholder: '搜索工程文件',
                      value: filter,
                      onChange: (e) => search(e.target.value)
                    }),
                  h(
                    'div',
                    { style: { maxHeight: 100, overflow: 'auto' } },
                    state.entries
                      .filter((f) => f.toLowerCase().includes(filter.toLowerCase()))
                      .map((f) =>
                        h(
                          'button',
                          {
                            key: f,
                            type: 'button',
                            style: { ...style, display: 'block', border: 0 },
                            onClick: () => selectEntry(f)
                          },
                          (entry === f ? '✓ ' : '') + f
                        )
                      )
                  ),
                  h('input', {
                    style: { ...style, width: '100%', cursor: 'text' },
                    placeholder: '新建模块，例如 src/main.js',
                    value: entry.startsWith('+') ? entry.slice(1) : '',
                    onChange: (e) => selectEntry(e.target.value ? '+' + e.target.value : '')
                  }),
                  entry &&
                    h('button', { type: 'button', style, onClick: () => selectEntry('') }, entry + ' ×')
                ),
              h(
                'div',
                { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, margin: '10px 0' } },
                stages.map((label, i) =>
                  h(
                    'label',
                    { key: i, style: { minWidth: 0 } },
                    label,
                    h(
                      'button',
                      {
                        type: 'button',
                        'aria-label': label + '模型',
                        'aria-expanded': picker === i,
                        style: {
                          ...style,
                          width: '100%',
                          textAlign: 'left',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis'
                        },
                        onClick: () => pick(picker === i ? null : i)
                      },
                      '▾ ',
                      models.find((m) => m.binding === routes[i])?.model ?? '请选择模型'
                    )
                  )
                )
              ),
              picker !== null &&
                h(
                  'div',
                  {
                    role: 'group',
                    'aria-label': stages[picker] + '可用模型',
                    style: {
                      maxHeight: 160,
                      overflowY: 'auto',
                      border: '1px solid #8885',
                      borderRadius: 9,
                      marginBottom: 8
                    }
                  },
                  models.map((m) =>
                    h(
                      'button',
                      {
                        type: 'button',
                        key: m.binding,
                        'aria-pressed': routes[picker] === m.binding,
                        style: {
                          ...style,
                          display: 'block',
                          width: '100%',
                          border: 0,
                          textAlign: 'left',
                          background:
                            routes[picker] === m.binding
                              ? 'var(--dsw-alias-interactive-bg-hover,#8884)'
                              : 'transparent'
                        },
                        onClick: () => {
                          choose(routes.map((v, k) => (k === picker ? m.binding : v)))
                          pick(null)
                        }
                      },
                      m.provider + ' / ' + m.model
                    )
                  )
                ),
              h(
                'div',
                null,
                !plain
                  ? '仅支持纯文字需求，请移除命令或附件。'
                  : input.draft.trim()
                    ? '开始规划后清空已提交的草稿。普通发送仍交给 DSH。'
                    : '请在 DSH 输入框写下需求，再打开这里。'
              ),
              button(
                '预览任务',
                'preview',
                !state.cwd ||
                  !plain ||
                  !input.draft.trim() ||
                  routes.some((v) => !models.some((m) => m.binding === v))
              )
            ),
          h(
            'div',
            { style: { whiteSpace: 'pre-wrap', maxHeight: '25vh', overflow: 'auto', margin: '8px 0' } },
            state?.detail || notice
          ),
          state?.detail && notice && notice !== state.detail && h('div', null, notice),
          state?.phase === 'preview' && button('开始规划 · 可能计费', 'start'),
          state?.phase === 'approval' && button('批准开发 · 可能计费', 'approve'),
          state?.phase === 'approval' && button('拒绝', 'reject'),
          ['preview', 'running'].includes(state?.phase) && button('取消任务', 'cancel'),
          button('刷新进度', 'state')
        )
      )
    }
    function Workbench({ sessionId }) {
      const [attempt, retry] = React.useReducer((n) => n + 1, 0)
      const [view, show] = React.useState(null)
      React.useEffect(() => {
        let active = true
        const timer = setTimeout(async () => {
          try {
            if (!sessionId) throw Error()
            const response = await fetch('/agentweave/launch', {
              method: 'POST',
              cache: 'no-store',
              headers: { 'X-AgentWeave-Session': sessionId }
            })
            if (!response.ok) throw Error()
            const { url } = await response.json()
            if (!/^http:\/\/127\.0\.0\.1:\d+\/#\w{64}$/.test(url)) throw Error()
            if (active) show({ sessionId, url })
          } catch {
            if (active) show({ sessionId, error: true })
          }
        }, 50)
        return () => {
          active = false
          clearTimeout(timer)
        }
      }, [sessionId, attempt])
      const current = view?.sessionId === sessionId ? view : null
      const refresh = () => {
        show(null)
        retry()
      }
      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            height: '100%',
            minHeight: 0
          }
        },
        h(
          'div',
          {
            style: {
              padding: '6px 12px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 12
            }
          },
          '当前会话 · 本机工作台',
          h(
            'button',
            {
              onClick: refresh,
              style: {
                cursor: 'pointer',
                border: 0,
                borderRadius: 6,
                padding: '4px 10px',
                background: 'var(--dsw-alias-bg-l1)',
                color: 'inherit',
                font: 'inherit'
              }
            },
            '重新连接'
          )
        ),
        current?.url
          ? h('iframe', {
              src: current.url,
              title: 'AgentWeave 工作台',
              referrerPolicy: 'no-referrer',
              sandbox: 'allow-scripts allow-same-origin allow-downloads allow-modals',
              style: { flex: 1, border: 0, width: '100%', minHeight: 0 }
            })
          : h(
              'p',
              { style: { padding: 16 } },
              current?.error
                ? '请先打开一个本机会话，然后点击重新连接。也可输入 /aw 面板 在浏览器打开。'
                : '正在连接当前会话…'
            )
      )
    }
    return {
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        const dock = 'conversation.input.dock'
        ctx.effect(
          () =>
            ctx.slots.inject(dock, () =>
              ctx.slots.register({ name: dock, id: 'agentweave.task', order: 10 }, Conversation)
            ),
          'agentweave.task'
        )
        const input = 'conversation.input.left'
        ctx.effect(
          () =>
            ctx.slots.inject(input, () =>
              ctx.slots.register({ name: input, id: 'agentweave' }, Composer)
            ),
          'agentweave.composer'
        )
        const id = 'agentweave.workbench'
        const commandId = 'agentweave.open'
        ctx.inject(['shortcuts', 'sidebarRight'], (scope) => {
          const chord = { code: 'KeyJ', modifiers: ['primary', 'alt'] }
          scope.effect(
            () =>
              scope.shortcuts.register({
                id: commandId,
                label: () => '打开 AgentWeave',
                aliases: ['AgentWeave'],
                defaults: { 'desktop:windows': chord, 'web:windows': chord },
                regions: ['page', 'editable'],
                modals: [],
                resolve: ({ target }) => {
                  const where = scope.sidebarRight.commandTarget(target)
                  return where === undefined
                    ? { status: 'blocked', reason: '请先选择一个会话' }
                    : {
                        status: 'handled',
                        run: () => scope.sidebarRight.openTabFromTarget('agentweave', where)
                      }
                }
              }),
            'agentweave.shortcut'
          )
        })
        ctx.effect(
          () =>
            ctx.sidebarRightTabs.register({
              id,
              kind: 'agentweave',
              multiple: false,
              keepMounted: true,
              title: () => 'AgentWeave',
              guide: [
                {
                  id: 'open',
                  commandId,
                  order: 15,
                  title: () => 'AgentWeave',
                  description: () => '模型分工、审批与试玩'
                }
              ]
            }),
          'agentweave.type'
        )
        const name = 'sidebar.right.pane.tab'
        ctx.effect(
          () => ctx.slots.inject(name, () => ctx.slots.register({ name, key: id }, Workbench)),
          'agentweave.body'
        )
      }
    }
  },
  meta: () => ({ stylesheets: {} })
})
