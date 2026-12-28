import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  requestedName,
  documentName,
  documentPrompt,
  suggestDocument,
  createDocument
} from '../src/document-workspace.mjs'
import {
  createHandoff,
  advanceHandoff,
  handoffText,
  projectRoute,
  runProject
} from '../src/agent-handoff.mjs'

test('project review stops on invalid output and bounds repeated repair', async () => {
  const state = {
    message: '需求',
    executor: { model: 'build' },
    repair: { model: 'repair' },
    reviewer: { model: 'review' }
  }
  for (const passed of [true, false, 'false']) {
    const calls = []
    let final
    await runProject(state, {
      valid: () => true,
      execute: async (route, message) => {
        calls.push(route.model)
        if (route === state.repair) assert.match(message, /具体意见/)
        return { report: '本轮结果' }
      },
      review: async (route, request) => {
        calls.push(route.model)
        assert.match(request.prompt, /本轮结果/)
        return JSON.stringify({ passed, feedback: '具体意见' })
      },
      update: (status, detail, done) => {
        if (done) final = status
      }
    })
    assert.deepEqual(
      calls,
      passed === false
        ? ['build', 'review', 'repair', 'review', 'repair', 'review']
        : ['build', 'review']
    )
    assert.equal(
      final,
      passed === true ? '审查通过' : passed === false ? '返工已达上限，需人工检查' : '审查中止'
    )
  }
})

test('native review distinguishes reports from tool evidence and never replays uncertain repair', async () => {
  const state = {
    task: 'fix',
    message: 'approved fix',
    plan: { steps: ['implement'], checks: ['verify'] },
    executor: { model: 'build' },
    repair: { model: 'repair' },
    reviewer: { model: 'review' }
  }
  const calls = []
  let final
  await runProject(state, {
    valid: () => true,
    execute: async (route, message) => {
      calls.push(route.model)
      if (route === state.executor) return { report: 'report only', secret: 'private' }
      assert.match(message, /approved fix/)
      assert.match(message, /missing change/)
      throw Error('interrupted')
    },
    review: async (route, request) => {
      calls.push(route.model)
      const data = JSON.parse(request.prompt.split('\n').at(-1))
      assert.deepEqual(data.acceptance, ['verify'])
      assert.equal(data.originalRequest, 'fix')
      assert.equal(data.evidence[0].toolChanges, 'not_observed')
      assert.equal(data.independentVerification, 'not_observed')
      assert.ok(!request.prompt.includes('private'))
      return JSON.stringify({ passed: false, feedback: 'missing change' })
    },
    update: (_, detail, done) => {
      if (done) final = detail
    }
  })
  assert.deepEqual(calls, ['build', 'review', 'repair'])
  assert.match(final, /写入状态待核对/)
})
test('project routing distinguishes document creation, edits and mixed-language work', () => {
  for (const task of [
    '修改 README.md',
    '检查 app.py',
    '更新 notes.txt',
    '新建 docs/guide.md',
    '修改 index.js 和 readme.md',
    '创建 demo.json',
    'read existing report.txt'
  ])
    assert.equal(projectRoute(task), 'native', task)
  for (const task of ['新建一个.txt', '创建会议记录.md', 'Create a new notes.txt file'])
    assert.equal(projectRoute(task), 'document', task)
  for (const task of [
    '修改 index.js',
    '修复 src/price.ts',
    '说明 https://example.com 中的需求',
    '完善工程'
  ])
    assert.equal(projectRoute(task), 'project', task)
})

test('document prompt is content driven, explicit names take precedence', () => {
  assert.doesNotMatch(JSON.stringify(documentPrompt('写一份周报', '.txt')), /hello/i)
  for (const [task, name] of [
    ['请创建一个 .txt 文件', undefined],
    ['新建一个.txt，内容不限', undefined],
    ['请在工作区创建一个.txt，内容不限', undefined],
    ['创建 “上半年 总结.txt”', '上半年 总结.txt'],
    ['生成日报.txt', '日报.txt'],
    ['创建一个名为事项.txt的文件', '事项.txt'],
    ['Create weekly.notes.txt for updates', 'weekly.notes.txt']
  ])
    assert.equal(requestedName(task, '.txt'), name)
  for (const name of [
    '../notes.txt',
    'file.txt:other',
    'NUL.txt',
    'nul.log.txt',
    'A.md',
    'foo\\bar.txt',
    '.env.txt',
    'aa.txt\n',
    'D:hi.txt',
    'COM¹.txt'
  ])
    assert.throws(() => documentName(name, '.txt'))
})

test('numbered suggestions never overwrite files, including concurrent creation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-naming-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const n of ['会议.md', '会议-2.md']) writeFileSync(join(dir, n), 'original')
  const name = await suggestDocument(dir, '会议.md', '.md')
  assert.equal(name, '会议-3.md')
  const create = (text, valid = () => true) => createDocument(dir, name, '.md', text, valid)
  await assert.rejects(create('blocked', () => false))
  const writes = await Promise.allSettled([create('first'), create('second')])
  assert.equal(writes.filter((x) => x.status === 'fulfilled').length, 1)
  assert.equal(writes.find((x) => x.status === 'rejected').reason.code, 'EEXIST')
  assert.equal(readFileSync(join(dir, '会议.md'), 'utf8'), 'original')
  assert.match(readFileSync(join(dir, name), 'utf8'), /^(first|second)$/)
})

test('portable handoff previews exact text, refuses context changes and duplicate approvals', async () => {
  const route = { provider: 'fixture', model: 'sample' }
  const state = createHandoff({
    planner: route,
    executor: route,
    workspace: 'project',
    task: '检查项目'
  })
  const sent = []
  let current = true,
    stamp = 0
  const run = (op) =>
    advanceHandoff(state, op, {
      revision: () => ++stamp,
      record() {},
      valid: () => current,
      plan: async () => JSON.stringify({ steps: ['核对入口'], checks: ['说明结果'] }),
      send: async (text) => {
        sent.push(text)
        return { accepted: true }
      }
    })
  assert.ok((await run('approve')).error)
  await run('start')
  const preview = state.detail
  assert.equal(sent.length, 0)
  current = false
  assert.ok((await run('approve')).error)
  current = true
  await Promise.all([run('approve'), run('approve')])
  assert.equal(sent.length, 1)
  assert.ok(preview.endsWith(sent[0]))
  assert.match(sent[0], /核对入口/)
  assert.throws(() => handoffText('request', '{"steps":[],"checks":[]}'))
})
