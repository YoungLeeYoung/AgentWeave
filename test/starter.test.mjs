import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {readFile} from 'node:fs/promises'
import {connect,catalog,probe} from '../probe/client.mjs'
import {runWorkflow} from '../workflow.mjs'

const spec=JSON.parse(await readFile(new URL('../examples/game.json',import.meta.url),'utf8'))
const fixture=fileURLToPath(new URL('../probe/fake-agent.mjs',import.meta.url))
const tags=['77c4e276e122','3c9e9544c76c']
async function simulate(mode,selected=tags) {
  const rpc=connect(process.execPath,[fixture,mode],process.cwd(),3000)
  try {
    assert.throws(()=>rpc.request('session/prompt',{}),/不允许/)
    return await probe(rpc,process.cwd(),selected,mode==='delayed'?250:0)
  } finally {await rpc.disconnect()}
}

test('能展平分组目录，保留原始取值并按次序切换两次',async()=>{
  const result=await simulate('normal')
  assert.equal(result.initial[0].value,'["provider-A","plan"]')
  assert.deepEqual(result.verified,tags)
})
test('能识别异步到达的模型目录',async()=>{
  assert.deepEqual((await simulate('delayed')).verified,tags)
})
test('返回值与设置不一致时停止',async()=>assert.rejects(simulate('mismatch'),/不一致/))
test('无对应模型时停止',async()=>assert.rejects(simulate('normal',[tags[0],'000000000000']),/不在/))
test('支持平铺选项和非标准选择器名称',()=>{
  const state=catalog([{id:'engine',category:'model',type:'select',currentValue:'p/m',options:[{value:'p/m',name:'M'}]}])
  assert.equal(state.configId,'engine')
  assert.equal(state.choices[0].current,true)
  assert.throws(()=>catalog([]),/没有发现/)
})
function mockHost(results){
  return {
    resolve:route=>route.binding,
    perform:({stage,target})=>({status:'completed',confirmed:target,
      output:stage==='plan'?{criteria:['x']}:stage==='review'?{accepted:true}:{}}),
    check:()=>({passed:results.shift()})
  }
}
test('首轮通过时跳过修复',async()=>{
  const result=await runWorkflow(spec,mockHost([true]))
  assert.equal(result.status,'passed')
  assert.deepEqual(result.trace.map(r=>r.stage),['plan','build','check','review'])
})
test('测试失败后只返工一次并复测',async()=>{
  const result=await runWorkflow(spec,mockHost([false,true]))
  assert.deepEqual(result.trace.map(r=>r.stage),['plan','build','check','repair','check','review'])
  assert.equal(result.trace[0].target,'planner')
  assert.equal(result.trace[1].target,'coder')
})
test('超过次数后转人工，不进入最终审查',async()=>{
  const result=await runWorkflow(spec,mockHost([false,false]))
  assert.equal(result.status,'needs_review')
  assert.equal(result.trace.filter(r=>r.stage==='repair').length,1)
  assert.equal(result.trace.at(-1).stage,'check')
})
test('无效计划不能进入编程阶段',async()=>{
  const h=mockHost([])
  h.perform=({target})=>({status:'completed',confirmed:target,output:{criteria:[]}})
  await assert.rejects(runWorkflow(spec,h),/验收条件/)
})
test('预检查时阻止缺失的模型绑定',async()=>{
  const h=mockHost([])
  h.resolve=r=>r.binding==='reviewer'?null:r.binding
  h.perform=()=>assert.fail('不应开始任何阶段')
  await assert.rejects(runWorkflow(spec,h),/无法绑定/)
})
test('阶段未完成或模型不匹配时停止',async()=>{
  for (const reply of [{status:'cancelled',confirmed:'planner'},{status:'completed',confirmed:'wrong'}]) {
    const h=mockHost([])
    h.perform=()=>reply
    await assert.rejects(runWorkflow(spec,h),/未确认/)
  }
})
