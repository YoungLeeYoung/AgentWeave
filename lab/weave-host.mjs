import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
export const name = 'weave-smoke',
  inject = ['commands', 'llm']
export function apply(ctx) {
  const timer = setInterval(async () => {
    const def = ctx.commands.find({}, 'weave')
    if (!def) return
    clearInterval(timer)
    try {
      const shortcut = ctx.commands.find({}, 'aw')
      assert.ok(shortcut)
      await testFlow(def, shortcut)
      console.log('WEAVE_COMMAND_success')
      process.exit(0)
    } catch (e) {
      console.error('SMOKE', e.message.slice(-500))
      process.exit(1)
    }
  }, 200)
}
async function testFlow(def, shortcut) {
  const seen = []
  const inputs = [],
    urls = []
  const source = JSON.parse(readFileSync(process.env.WEAVE_FIXTURE, 'utf8')).files['src/pricing.js']
  const outputs = [
    JSON.stringify({ steps: ['Preserve subtotal and implement total'] }),
    JSON.stringify({ 'src/pricing.js': 'export function total(){return 0}' }),
    source,
    JSON.stringify({ accepted: true, reason: 'approved' })
  ]
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const { model } = JSON.parse(raw)
    inputs.push(raw)
    urls.push(req.url)
    const text = outputs[seen.length]
    seen.push(model)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const [delta, finish_reason] of [
      [{ role: 'assistant', content: text }, null],
      [{}, 'stop']
    ]) {
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, delta, finish_reason }]
          }) +
          '\n\n'
      )
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(Number(process.env.WEAVE_PORT), '127.0.0.1')
  await once(server, 'listening')
  const cmd = async (rawInput, id = 'smoke') => {
    if (!rawInput.startsWith('status')) console.log('fixture_step_' + rawInput.split(' ')[0])
    return (await def.handler({ rawInput, agent: { session: { id } } })).text
  }
  assert.match(await cmd('help'), /weave latest/)
  const current = await shortcut.handler({
    rawInput: ' 当前模型',
    agent: {
      session: { id: 'native' },
      model: { current: () => ({ provider: 'sample', model: 'plan-demo' }) }
    }
  })
  assert.match(current.text, /设置四个阶段/)
  assert.match(await cmd('', 'native'), /sample \/ plan-demo/)
  const quick = await shortcut.handler({
    rawInput: ' 用当前模型 新建网页 做一个按钮',
    agent: {
      session: { id: 'native-quick' },
      model: { current: () => ({ provider: 'sample', model: 'plan-demo' }) }
    }
  })
  assert.match(quick.text, /新建独立网页作品/)
  assert.match(quick.text, /审查 · sample \/ plan-demo/)
  assert.equal(seen.length, 0)
  await cmd('取消 ' + quick.text.match(/确认码 ([a-f0-9]{8})/)[1], 'native-quick')
  const menu = await cmd('models')
  const choices = ['plan-demo', 'build-demo', 'repair-demo', 'review-demo']
  const ids = choices.map(
    (m) =>
      menu
        .split('\n')
        .find((l) => l.endsWith(' / ' + m))
        ?.split(' ')[0]
  )
  assert.ok(ids.every(Boolean), menu)
  assert.match(await cmd('模型 critic-not-configured'), /无匹配模型/)
  assert.match(
    await cmd('分工 规划=' + ids[0] + ' 编程=' + ids[1] + ' 返工=' + ids[2] + ' 审查=' + ids[3]),
    /审查 · second/
  )
  assert.match(await cmd('路由'), /编程 · second \/ build-demo · 目录匹配/)
  assert.equal(seen.length, 0)
  const preview = await cmd('run checkout ' + ids.join(' '))
  const key = preview.match(/确认码 ([a-f0-9]{8})/)?.[1]
  assert.ok(key, preview)
  assert.equal(seen.length, 0)
  assert.match(await cmd('开始 ' + key), /审批编号/)
  async function until(pattern) {
    let text
    for (let i = 0; i < 90; i++) {
      await wait(100)
      text = await cmd('status')
      if (pattern.test(text)) return text
    }
    throw Error(text)
  }
  const approval = await until(/审批编号/)
  const token = approval.match(/审批编号 ([a-f0-9]{8})/)[1]
  await cmd('approve ' + token, 'wrong-session')
  assert.deepEqual(seen, ['plan-demo'])
  assert.match(await cmd('批准 ' + token), /补丁摘要匹配/)
  const done = await until(/补丁摘要匹配/)
  assert.match(done, /8\/8/)
  assert.deepEqual(seen, choices)
  assert.match(await cmd('projects'), /local-test/)
  const cancelledPreview = await cmd('run local-test ' + ids[0])
  assert.match(cancelledPreview, /src\/pricing.js/)
  const cancel = cancelledPreview.match(/确认码 ([a-f0-9]{8})/)[1]
  assert.match(await cmd('cancel ' + cancel), /已提交取消/)
  await wait(350)
  assert.deepEqual(seen, choices)
  outputs.push(
    JSON.stringify({ steps: ['Add two integers'] }),
    JSON.stringify({
      'src/index.js': 'export async function add(a,b){return await Promise.resolve(a+b)}'
    }),
    JSON.stringify({ accepted: true, reason: 'works' })
  )
  assert.match(await cmd('use ' + ids.join(' ')), /已选定/)
  assert.match(await cmd('limits 1024 4096 0 1024'), /返工 关闭/)
  assert.match(await cmd('limits', 'different'), /规划 4096/)
  assert.match(await cmd('preset save daily'), /已保存/)
  assert.match(await cmd('查看模板 daily'), /当前分工不变/)
  assert.match(await cmd('stage 审查 ' + ids[0]), /审查 · .*plan-demo/)
  assert.match(await cmd('preset load daily'), /审查 · .*review-demo/)
  assert.match(await cmd('task async:add 异步返回两个整数之和'), /异步/)
  await cmd('case [2,3] => 5')
  await cmd('case [-6,2] => -4')
  const preview2 = await cmd('preview')
  assert.match(preview2, /返回两个整数/)
  await cmd('start ' + preview2.match(/确认码 ([a-f0-9]{8})/)[1])
  const approve2 = await until(/审批编号/)
  await cmd('approve ' + approve2.match(/审批编号 ([a-f0-9]{8})/)[1])
  assert.match(await until(/补丁摘要匹配/), /2\/2/)
  const comparison = await cmd('对比 ' + token + ' ' + approve2.match(/审批编号 ([a-f0-9]{8})/)[1])
  assert.match(comparison, /返工阶段 1 次[\s\S]*返工阶段 0 次/)
  assert.match(comparison, /费用未知/)
  assert.match(await cmd('code ' + approve2.match(/审批编号 ([a-f0-9]{8})/)[1]), /function add/)
  assert.deepEqual(seen, [...choices, choices[0], choices[1], choices[3]])
  assert.deepEqual(
    inputs.slice(4, 7).map((raw) => {
      const req = JSON.parse(raw)
      return req.max_tokens ?? req.max_completion_tokens
    }),
    [1024, 4096, 1024]
  )
  await cmd('limits reset')
  const root = process.env.WEAVE_ISOLATED_ROOT
  const project = join(root, 'existing project')
  mkdirSync(join(project, 'src'), { recursive: true })
  const initial = "import './limit.js'; export const plusOne = x => x + 1"
  writeFileSync(join(project, 'src/calc.js'), initial)
  writeFileSync(join(project, 'src/limit.js'), 'export const cap = 20')
  writeFileSync(join(project, 'src/rules.js'), 'export const minFloor = 0')
  writeFileSync(join(project, '.env'), 'NEVER_SEND_ME')
  writeFileSync(join(project, 'private.js'), 'UNSELECTED_CODE')
  const item = (name, n, expected) => ({ name, file: 'src/calc.js', fn: 'twice', args: [n], expected })
  const helper = "import {cap} from './limit.js'; export const bounded = n => Math.min(cap,n)"
  const v1 = initial + "\nimport {bounded} from './bound.js'; export const twice = n => bounded(2*n)"
  const v2 = v1.replace('bounded(2*n)', 'bounded(Math.max(0,2*n))')
  const solution = (code) => JSON.stringify({ 'src/calc.js': code, 'src/bound.js': helper })
  const review = JSON.stringify({ accepted: true, reason: 'Verified' })
  outputs.push(
    JSON.stringify({
      steps: ['新增 bound.js，保留旧接口'],
      checks: [item('基础翻倍', 2, 5), item('超过上界', 30, 20)]
    }),
    JSON.stringify({ 'not-in-scope.js': 'no' }),
    solution(v1),
    JSON.stringify({ accepted: 'not a verdict' }),
    review,
    JSON.stringify({ steps: ['限制下界'], checks: [item('低于零', -1, 0), item('等于零', 0, 0)] }),
    JSON.stringify({ edits: [{ path: 'src/calc.js', find: 'bounded(2*n)', replace: 'bounded(0)' }] }),
    JSON.stringify({
      edits: [{ path: 'src/calc.js', find: 'bounded(0)', replace: 'bounded(Math.max(0,2*n))' }]
    }),
    review
  )
  await wait(300)
  const files = await cmd('open ' + project)
  assert.match(files, /2  src\/calc.js/)
  assert.doesNotMatch(files, /\.env/)
  const map = await cmd('工程地图')
  assert.match(map, /src\/calc\.js · 导出 plusOne · 引用 3/)
  assert.match(map, /src\/limit\.js · 导出 cap · 被引用于 2/)
  assert.doesNotMatch(map, /UNSELECTED_CODE|NEVER_SEND_ME|x =>/)
  assert.match(await cmd('查找 plusOne'), /匹配 1 个模块/)
  assert.match(await cmd('scope 2 @3 +src/bound.js'), /只读 src\/limit.js/)
  assert.match(await cmd('scope 2 +src/bound.js auto'), /自动补全/)
  async function execute(line, expectedChecks) {
    const proposal = await cmd(line)
    if (line.startsWith('extend')) {
      assert.match(proposal, /局部替换/)
      assert.match(proposal, /增加只读 src\/rules.js/)
    }
    assert.match(proposal, /只读 src\/limit.js/)
    const key = proposal.match(/确认码 ([a-f0-9]{8})/)?.[1]
    assert.ok(key, proposal)
    await cmd('start ' + key)
    const plan = await until(/审批编号/)
    assert.match(plan, /基础翻倍/)
    assert.match(plan, /超过上界/)
    let id = plan.match(/审批编号 ([a-f0-9]{8})/)[1]
    if (plan.includes('低于零')) {
      assert.match(await cmd('revise ' + id + ' 1 [2] => 5'), /只能修改/)
      assert.match(await cmd('异步 ' + id + ' 1'), /只能修改/)
      assert.match(plan, /沿用.*手动/)
      assert.match(await cmd('unexpect ' + id), /没有可撤销/)
    } else {
      assert.match(await cmd('revise ' + id + ' 1 [30] => 4'), /重复/)
      assert.match(await cmd('revise ' + id + ' 1 [2] => 4'), /已更正/)
      assert.match(await cmd('异步 ' + id + ' 1'), /\[异步\] twice/)
      assert.doesNotMatch(await cmd('同步 ' + id + ' 2'), /\[异步\] twice/)
      assert.match(await cmd('expect ' + id + ' src/limit.js plusOne [2] => 3'), /可写文件/)
      assert.match(await cmd('expect ' + id + ' src/calc.js twice [2] => 4'), /重复/)
      const example = 'expect ' + id + ' src/calc.js plusOne [2] => 3'
      assert.match(await cmd(example), /已补充/)
      assert.match(await cmd('unexpect ' + id), /已撤销/)
      assert.match(await cmd(example), /已补充/)
    }
    await cmd('approve ' + id)
    if (line.startsWith('do ')) {
      const invalid = await until(/weave redo /)
      assert.match(invalid, /invalid_edit/)
      await wait(300)
      const count = seen.length
      const redo = await cmd('redo ' + id)
      assert.match(redo, /复用已批准计划/)
      await cmd('start ' + redo.match(/确认码 ([a-f0-9]{8})/)[1])
      const restored = await until(/审批编号/)
      assert.match(restored, /锁定原验收/)
      assert.equal(seen.length, count)
      id = restored.match(/审批编号 ([a-f0-9]{8})/)[1]
      await cmd('approve ' + id)
      const failed = await until(/weave review /)
      assert.match(failed, /invalid_review/)
      await wait(300)
      const retry = await cmd('review ' + id)
      assert.match(retry, /最多 1 次模型请求/)
      const before = seen.length
      await cmd('start ' + retry.match(/确认码 ([a-f0-9]{8})/)[1])
      await until(/补丁摘要匹配/)
      assert.deepEqual(seen.slice(before), ['review-demo'])
    }
    const result = await until(/补丁摘要匹配/)
    assert.match(result, expectedChecks)
    const full = result.match(/运行编号 ([a-f0-9-]{36})/)[1]
    await wait(300)
    return { id: full.slice(0, 8), full, patch: readFileSync(join(root, full, 'changes.patch'), 'utf8') }
  }
  assert.match(await cmd('files calc'), /2  src\/calc.js/)
  assert.match(await cmd('ask 增加一个新功能'), /未调用模型/)
  assert.match(await cmd('choose 2', 'other-session'), /先 .*open/)
  const choice = await cmd('choose 2 auto')
  assert.match(choice, /增加一个新功能/)
  await cmd('cancel ' + choice.match(/确认码 ([a-f0-9]{8})/)[1])
  await wait(300)
  assert.match(await cmd('save 工程'), /已保存工作区/)
  assert.match(await cmd('load 工程', 'returning'), /review-demo/)
  const inferred = await cmd('保留 plusOne，新增 src/bound.js')
  assert.match(await cmd('进度'), /等待启动/)
  assert.match(inferred, /导出名称/)
  assert.match(inferred, /只读 src\/limit.js/)
  assert.match(inferred, /新增 src\/bound.js/)
  await cmd('cancel ' + inferred.match(/确认码 ([a-f0-9]{8})/)[1])
  await wait(300)
  assert.equal(seen.length, 7)
  const first = await execute(
    'do src/calc.js +src/bound.js auto -- 增加 twice 函数，返回两倍并限制上限为 20，保留原接口。',
    /3\/3/
  )
  await cmd('mode edits')
  assert.doesNotMatch(inputs.join(''), /minFloor/)
  const second = await execute('extend ' + first.id + ' @src/rules.js -- 负数时返回零', /5\/5/)
  assert.ok(inputs[12].includes('minFloor'))
  assert.ok(inputs[13].includes('exact unique'))
  assert.ok(inputs[14].includes('bounded(0)'))
  assert.ok(inputs[12].includes('bounded(2*n)'))
  assert.ok(inputs[14].includes('基础翻倍'))
  assert.match(second.patch, /Math.max/)
  assert.match(second.patch, /new file mode/)
  assert.notEqual(first.full, second.full)
  const history = await cmd('history ' + second.id)
  assert.ok(history.includes(first.id) && history.includes(second.id))
  const delta = await cmd('delta ' + second.id)
  assert.match(delta, /Math.max/)
  assert.doesNotMatch(delta, /new file mode/)
  assert.equal(readFileSync(join(root, first.full, 'changes.patch'), 'utf8'), first.patch)
  assert.equal(readFileSync(join(project, 'src/calc.js'), 'utf8'), initial)
  assert.ok(!existsSync(join(project, 'src/bound.js')))
  assert.doesNotMatch(inputs.join(''), /NEVER_SEND_ME|UNSELECTED_CODE/)
  assert.equal(seen.length, 16)
  assert.ok(
    seen.every(
      (model, i) => urls[i].startsWith('/other/') === ['build-demo', 'review-demo'].includes(model)
    )
  )
  assert.match(await cmd('verify ' + second.id), /尚未写入/)
  await wait(300)
  const outdated = (await cmd('apply ' + second.id)).match(/weave confirm ([a-f0-9]{8})/)[1]
  assert.match(await cmd('confirm ' + outdated, 'another-session'), /原会话/)
  writeFileSync(join(project, 'src/calc.js'), 'changed while waiting')
  assert.match(await cmd('confirm ' + outdated), /源文件已变化/)
  assert.equal(readFileSync(join(project, 'src/calc.js'), 'utf8'), 'changed while waiting')
  assert.ok(!existsSync(join(project, 'src/bound.js')))
  writeFileSync(join(project, 'src/calc.js'), initial)
  await wait(300)
  const deliveryPreview = await cmd('apply ' + second.id)
  assert.match(deliveryPreview, /新增 src\/bound.js/)
  const confirm = deliveryPreview.match(/weave confirm ([a-f0-9]{8})/)[1]
  assert.match(await cmd('start ' + confirm), /不支持/)
  assert.ok(!existsSync(join(project, 'src/bound.js')))
  assert.match(await cmd('confirm ' + confirm), /已写入并核对/)
  assert.match(await cmd('status'), /已写入并核对/)
  assert.equal(readFileSync(join(project, 'src/calc.js'), 'utf8'), v2)
  assert.equal(readFileSync(join(project, 'src/bound.js'), 'utf8'), helper)
  await wait(300)
  assert.match(await cmd('test ' + second.id), /当前磁盘复测 · 5\/5 · 与验收版一致/)
  assert.match(await cmd('apply ' + second.id), /无需重复写入/)
  await wait(300)
  writeFileSync(join(project, 'src/calc.js'), 'external edit')
  assert.match(await cmd('test ' + second.id), /当前磁盘复测 · 0\/5 · 文件与验收版不同/)
  assert.match(await cmd('verify ' + second.id), /calc.js · 另有修改/)
  await wait(300)
  assert.match(await cmd('feedback ' + second.id + ' 下一轮'), /源文件已变化/)
  assert.equal(seen.length, 16)
  await wait(300)
  const later = v2.replace('bounded(Math.max(0,2*n))', 'bounded(0)') + '\nexport const laterFeature=42'
  writeFileSync(join(project, 'src/calc.js'), later)
  outputs.push(
    JSON.stringify({
      edits: [{ path: 'src/calc.js', find: 'bounded(0)', replace: 'bounded(Math.max(0,2*n))' }]
    }),
    review
  )
  const fix = await cmd('fix ' + second.id)
  assert.match(fix, /回归修复 · 使用当前磁盘版本/)
  const count = seen.length
  await cmd('start ' + fix.match(/确认码 ([a-f0-9]{8})/)[1])
  const plan = await until(/审批编号 /)
  assert.equal(seen.length, count)
  const fixId = plan.match(/审批编号 ([a-f0-9]{8})/)[1]
  await cmd('approve ' + fixId)
  const fixed = await until(/补丁摘要匹配/)
  assert.match(fixed, /5\/5/)
  assert.deepEqual(seen.slice(count), ['build-demo', 'review-demo'])
  assert.match(await cmd('diff ' + fixId), /laterFeature=42/)
  assert.equal(readFileSync(join(project, 'src/calc.js'), 'utf8'), later)
  assert.ok(inputs[count].includes('Fix regression only'))
  const recent = await cmd('recent', 'fresh')
  assert.ok(recent.includes(fixId) && recent.includes('existing project'))
  assert.doesNotMatch(recent, /laterFeature|UNSELECTED_CODE|NEVER_SEND_ME/)
  assert.match(await cmd('reopen ' + fixId, 'fresh'), /src\/bound.js/)
  assert.match(await cmd('files calc', 'fresh'), /src\/calc.js/)
  assert.match(await cmd('差异', 'fresh'), /laterFeature/)
  assert.match(await cmd('历史', 'fresh'), /上游版本/)
  assert.match(await cmd('继续 再增加测试', 'returning'), /没有可继续/)
  assert.match(await cmd('差异'), /laterFeature/)
  const continuation = await cmd('继续 保留新功能，补充边界条件')
  assert.ok(continuation.includes('沿用上一版 ' + fixId), continuation)
  assert.match(continuation, /保留新功能，补充边界条件/)
  assert.match(await cmd('取消 ' + continuation.match(/确认码 ([0-9a-f]{8})/)[1]), /已提交取消/)
  await wait(300)
  assert.equal(seen.length, count + 2)
  if (process.env.WEAVE_GAME) {
    const read = (name) => readFileSync(join(process.env.WEAVE_GAME, name), 'utf8')
    outputs.push(
      JSON.stringify({ steps: ['制作星核棋盘'], actions: ['ArrowLeft', 'ArrowDown'] }),
      JSON.stringify({ html: read('body.html'), css: read('style.css'), js: read('app.js') }),
      JSON.stringify({ accepted: true, reason: 'game ok' })
    )
    assert.match(await cmd('打开网页 ' + process.env.WEAVE_GAME), /尚未发送源码/)
    const preview = await cmd('保留数字合并小游戏的键盘操作；验收：ArrowLeft => #state = 第 1 步')
    assert.match(preview, /只读导入/)
    assert.match(preview, /新建独立网页作品/)
    assert.match(preview, /\/aw 开始/)
    assert.doesNotMatch(preview, /weave start/)
    await cmd('开始')
    const gamePlan = await until(/审批编号/)
    const gameId = gamePlan.match(/审批编号 ([a-f0-9]{8})/)[1]
    assert.match(gamePlan, /\/aw 批准/)
    assert.match(await cmd('批准', 'empty-session'), /没有可操作/)
    await cmd('批准')
    await until(/index.html/)
    assert.match(await cmd('试玩'), /5\/5/)
    assert.match(await cmd('保存 游戏'), /已保存/)
    assert.match(await cmd('加载 游戏', 'web-new'), /已打开作品/)
    assert.match(await cmd('进度', 'web-new'), /5\/5/)
    const resume = await cmd('修改按钮颜色', 'web-new')
    assert.ok(resume.includes('沿用上一版 ' + gameId))
    await cmd('取消 ' + resume.match(/确认码 ([a-f0-9]{8})/)[1], 'web-new')
    await wait(300)
    assert.ok((await cmd('作品', 'fresh')).includes(gameId))
    assert.deepEqual(seen.slice(count + 2), ['plan-demo', 'build-demo', 'review-demo'])
  }
  console.log('DSH model routing verified', seen)
  server.close()
}
