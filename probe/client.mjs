// Small ACP v1 diagnostic only. Outgoing requests deliberately exclude session/prompt.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {createHash} from 'node:crypto'

const methods = new Set(['initialize','session/new','session/set_config_option','session/close'])
export function connect(executable,args,cwd,timeoutMs=30000,env=process.env) {
  const child = spawn(executable,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']})
  const pending = new Map()
  const updates = new Map()
  let seq = 0, failure
  const closed = new Promise(resolve => child.once('close',()=>resolve(true)))
  function fail(error) {
    failure ??= error
    for (const slot of pending.values()) slot.end(failure)
  }
  child.once('error', e=>fail(new Error('无法启动 Agent，请核对安装和 PATH（' + e.code + '）')))
  child.stdin.on('error',()=>fail(new Error('Agent 输入流已关闭')))
  child.stdout.on('error',()=>fail(new Error('Agent 输出流异常')))
  child.once('close',()=>fail(new Error('Agent 已退出，请核对安装、版本和运行配置')))
  const send = msg => child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')
  const lines = createInterface({input:child.stdout,crlfDelay:Infinity})
  lines.on('error',()=>fail(new Error('无法读取 ACP 消息')))
  lines.on('line', line=>{
    if (failure || !line.trim()) return
    let packet
    try {packet=JSON.parse(line)} catch {return fail(new Error('Agent stdout 有非 JSON 内容'))}
    if (packet?.jsonrpc !== '2.0') return fail(new Error('非 JSON-RPC 2.0 消息'))
    const {method,id,params,error,result} = packet
    if (method) {
      if (id !== undefined) {
        if (method==='session/request_permission') send({id,result:{outcome:{outcome:'cancelled'}}})
        else send({id,error:{code:-32601,message:'Unsupported by probe'}})
      } else if (method==='session/update' && params?.update?.sessionUpdate==='config_option_update') {
        updates.set(params.sessionId,params.update.configOptions)
      }
      return
    }
    const slot=pending.get(id)
    if (!slot) return
    slot.end(error ? new Error(slot.method + ' 失败，RPC 错误码 ' + Number(error.code)) : null,result)
  })
  return {
    updates,
    request(method,params) {
      if (!methods.has(method)) throw new Error('诊断程序不允许该请求')
      if (failure) throw failure
      return new Promise((resolve,reject)=>{
        const id=++seq
        const timer=setTimeout(()=>fail(new Error('等待 ' + method + ' 超时')),timeoutMs)
        pending.set(id,{method,end(error,result) {
          clearTimeout(timer)
          pending.delete(id)
          if (error) reject(error)
          else resolve(result)
        }})
        send({id,method,params})
      })
    },
    async disconnect() {
      child.stdin.end()
      if (!await Promise.race([closed,delay(3500,false,{ref:false})])) {
        child.kill()
        if (!await Promise.race([closed,delay(1200,false,{ref:false})])) {
          child.kill('SIGKILL')
          child.stdout.destroy()
          child.stdin.destroy()
          throw new Error('Agent 未能正常关闭，请检查残留进程')
        }
      }
    }
  }
}

export function catalog(options) {
  if (!Array.isArray(options)) throw new Error('此会话未公开配置选项')
  const opt = options.find(o=>o.id==='model' && o.type==='select')
    ?? options.find(o=>o.category==='model' && o.type==='select')
  if (!opt || !Array.isArray(opt.options)) throw new Error('没有发现可选择的模型')
  const rows=opt.options.flatMap(group=>Array.isArray(group.options)
    ? group.options.map(item=>({...item,name:group.name+' / '+item.name}))
    : [group])
  const choices = rows.map(({value,name})=>{
    if (typeof value!=='string' || typeof name!=='string') throw new Error('无效的模型选项')
    // A local display tag simplifies Windows copy/paste. The opaque value is sent unchanged.
    const tag=createHash('sha256').update(value).digest('hex').slice(0,12)
    return {tag,value,name,current:value===opt.currentValue}
  })
  if (new Set(choices.map(x=>x.tag)).size!==choices.length) throw new Error('模型标识重复，请手动核对')
  return {configId:opt.id,choices}
}

export async function probe(rpc,cwd,tags=[],settleMs=1500) {
  const init=await rpc.request('initialize',{protocolVersion:1,clientCapabilities:{},
    clientInfo:{name:'stage-probe',version:'0.1.0'}})
  if (init?.protocolVersion!==1) throw new Error('本程序仅验证 ACP v1')
  const {sessionId,configOptions}=await rpc.request('session/new',{cwd,mcpServers:[]})
  if (!sessionId) throw new Error('缺少会话 ID')
  try {
    // Some providers advertise their catalogs asynchronously on cold launch.
    if (settleMs) await delay(settleMs)
    let state=catalog(rpc.updates.get(sessionId)??configOptions)
    const initial=state.choices
    const verified=[]
    if (tags.length && (tags.length!==2 || tags[0]===tags[1]))
      throw new Error('请传入两个不同的模型短码')
    if (tags.some(t=>!initial.some(c=>c.tag===t))) throw new Error('目标不在当前目录，请重新列出模型')
    for (const tag of tags) {
      const item=state.choices.find(c=>c.tag===tag)
      if (!item) throw new Error('模型目录已变化，停止切换')
      const {configId}=state
      const reply=await rpc.request('session/set_config_option',{sessionId,configId,value:item.value})
      state=catalog(reply.configOptions)
      if (state.configId!==configId || !state.choices.some(c=>c.current && c.value===item.value))
        throw new Error('返回的模型与选择不一致，停止切换')
      verified.push(item.tag)
    }
    return {initial,verified}
  } finally {
    if (init.agentCapabilities?.sessionCapabilities?.close)
      await rpc.request('session/close',{sessionId})
  }
}
