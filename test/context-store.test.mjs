import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { contextStore, beginDelivery } from '../src/context-store.ts'
import { createTask } from '../src/task-context.ts'
import { runtime } from '../src/runtime.ts'
import { loadProject } from '../src/project.ts'

function temp(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aw-history-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
const identity = { schemaVersion: 1, taskId: 'task', runId: 'run' }
const task = createTask({
  ...identity,
  origin: { userId: 'u', atMs: 1 },
  originalRequest: 'double',
  acceptance: ['double(2)=4'],
  constraints: { budget: null, deadlineMs: null, preference: null, requirements: [] }
})
const delta = {
  ...identity,
  commandId: 'first',
  baseRevision: 0,
  baseHash: task.headHash,
  change: { kind: 'decision', decision: 'double', rationale: 'request' }
}
const producer = { kind: 'host', stage: 'build', actorId: 'host', atMs: 2, attemptId: 'a', target: null }

test('SQLite rollback, durable command deduplication and event integrity', (t) => {
  const path = join(temp(t), 'runs.db')
  let db = new DatabaseSync(path)
  try {
    const head = contextStore(db).create(task)
    db.exec(
      "CREATE TEMP TRIGGER fault BEFORE UPDATE ON context_heads BEGIN SELECT RAISE(ABORT,'forced'); END"
    )
    assert.throws(() => head.commit(delta, producer), /forced/)
    assert.deepEqual(head.read(), task)
    db.exec('DROP TRIGGER fault')
    const saved = head.commit(delta, producer)
    db.close()
    db = new DatabaseSync(path)
    const store = contextStore(db)
    assert.deepEqual(store.commit(delta, producer), saved)
    assert.throws(() => store.commit(delta, { ...producer, actorId: 'other' }), /command_conflict/)
    db.exec("UPDATE context_events SET event_id='bad'")
    assert.throws(() => store.load('run'), /integrity_conflict/)
  } finally {
    db.close()
  }
})

test('two SQLite writers racing on one revision commit only once', async (t) => {
  const file = join(temp(t), 'runs.db')
  const db = new DatabaseSync(file)
  try {
    const store = contextStore(db)
    store.create(task)
    const code = `
 import {DatabaseSync} from 'node:sqlite'
 import {parentPort,workerData as data} from 'node:worker_threads'
 const {contextStore}=await import(data.url)
 const db=new DatabaseSync(data.file)
 const store=contextStore(db)
 store.load('run')
 parentPort.once('message',()=>{
 let result
 try{result=store.commit(data.command,data.producer).revision}catch(e){result=e.message}
 db.close()
 parentPort.postMessage(result)
 })
 parentPort.postMessage('ready')`
    const workers = ['a', 'b'].map(
      (commandId) =>
        new Worker(new URL('data:text/javascript,' + encodeURIComponent(code)), {
          workerData: {
            url: new URL('../src/context-store.ts', import.meta.url).href,
            file,
            command: { ...delta, commandId },
            producer
          }
        })
    )
    t.after(() => Promise.all(workers.map((w) => w.terminate())))
    await Promise.all(workers.map((w) => once(w, 'message')))
    const results = workers.map((w) => once(w, 'message'))
    workers.forEach((w) => w.postMessage('go'))
    assert.deepEqual((await Promise.all(results)).flat().sort(), [1, 'revision_conflict'])
    assert.equal(store.load('run').revision, 1)
  } finally {
    db.close()
  }
})

const crash = `
 import {runFlow} from './src/core.ts'
 import {contextStore} from './src/context-store.ts'
 import {inferenceAdapter} from './src/inference.ts'
 import {loadProject,projectWorkspace} from './src/project.ts'
 import {DatabaseSync} from 'node:sqlite'
 import {join} from 'node:path'
 import {appendFileSync} from 'node:fs'
 const {root,id,phase}=JSON.parse(process.env.AW_CASE)
 const p=loadProject(join(root,'project.json'))
 const ws=projectWorkspace(p,join(root,id),id)
 const run={id,spec:p.spec,started:Date.now(),owner:process.pid,status:'queued',events:[],project:'project.json',base:ws.snapshot().version}
 const db=new DatabaseSync(join(root,'runs.db'))
 const store={createContext:contextStore(db).create,save(r){db.prepare("INSERT OR REPLACE INTO records VALUES('run',?,?)").run(id,JSON.stringify(r))}}
 const adapter=inferenceAdapter(p,[{platform:'fixture',binding:'x',model:'m',provider:'local'}],async(_,prompt,schema,signal,stage)=>({
 model:'m',content:JSON.stringify(stage==='plan'?{steps:['double']}:{'calc.js':'export function double(n){return n*2}'})
 }))
 const wrapped={...ws,write(...args){
 if(phase==='before') process.exit(79)
 const v=ws.write(...args)
 appendFileSync(join(root,'writes'),'1')
 if(phase==='after') process.exit(79)
 return v
 },check(){process.exit(79)}}
 await runFlow(run,adapter,wrapped,wrapped,store,new AbortController().signal,undefined,ws.definition)
 console.error(JSON.stringify(run))
`
for (const phase of ['before', 'after', 'check'])
  test('process loss at ' + phase + ' never replays a project write', async (t) => {
    const root = temp(t),
      id = randomUUID()
    await runtime(root).close()
    mkdirSync(join(root, 'src'))
    const file = join(root, 'project.json')
    writeFileSync(join(root, 'src', 'calc.js'), 'export function double(n){return n}')
    writeFileSync(
      file,
      JSON.stringify({
        root: 'src',
        read: [],
        write: ['calc.js'],
        checks: [{ name: 'double', file: 'calc.js', fn: 'double', args: [2], expected: 4 }],
        spec: {
          task: 'double the input',
          maxRepairs: 0,
          routes: Object.fromEntries(
            ['plan', 'build', 'review'].map((s) => [s, { platform: 'fixture', binding: 'x' }])
          )
        }
      })
    )
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', crash], {
      env: { ...process.env, AW_CASE: JSON.stringify({ root, id, phase }) },
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true
    })
    assert.equal(child.status, 79, child.stderr)
    const p = loadProject(file)
    let revision
    for (let i = 0; i < 2; i++) {
      const app = runtime(root)
      try {
        const point = app.checkpoint(id)
        assert.equal(point.pendingWrite, phase !== 'check')
        assert.equal(app.list()[0].status, phase === 'check' ? 'verification_error' : 'reconcile')
        if (i) assert.equal(point.revision, revision)
        else if (phase === 'check') {
          await assert.rejects(app.recheck(id, { ...p, checks: [] }), /scope_changed/)
          assert.equal((await app.recheck(id, p)).passed, true)
          assert.equal(app.checkpoint(id).kind, 'test')
        } else {
          assert.equal(point.status, 'unknown')
          assert.throws(
            () => app.resolveArtifact(id, point.headHash, { id: 'workspace', sha256: point.version }),
            /reconciliation_required/
          )
          await assert.rejects(app.recheck(id, p), /reconciliation_required/)
          await assert.rejects(app.recover(id, 'project.json', p), /reconciliation_required/)
        }
        revision = app.checkpoint(id).revision
      } finally {
        await app.close()
      }
    }
    const marker = join(root, 'writes')
    if (phase === 'before') assert.equal(existsSync(marker), false)
    else assert.equal(readFileSync(marker, 'utf8'), '1')
  })

test('unacknowledged worktree delivery cannot be reserved again', async (t) => {
  const root = temp(t)
  beginDelivery(root, 'run', 'base', 'next').close()
  const app = runtime(root)
  try {
    assert.equal(app.deliveryStatus('run').status, 'pending')
    assert.throws(() => beginDelivery(root, 'run', 'base', 'next'), /inspect_worktree/)
  } finally {
    await app.close()
  }
})
