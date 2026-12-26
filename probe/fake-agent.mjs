// Closed, deterministic fixture for the configuration subset of ACP v1.
import {createInterface} from 'node:readline'
import {isAbsolute} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

const mode=process.argv[2]
const ids=['["provider-A","plan"]','provider-B/build-1']
let index=0, active=false
function options() {
  return {configOptions:[{type:'select',id:'model',name:'Model',category:'model',
    currentValue:ids[index],options:ids.map((value,i)=>({
      group:'group-'+i,name:i?'B':'A',options:[{name:i?'编程':'分析',value}]
    }))}]}
}
const write = obj=>console.log(JSON.stringify({jsonrpc:'2.0',...obj}))
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params}=JSON.parse(line)
  const ok=result=>write({id,result})
  const error=()=>write({id,error:{code:-32602,message:'unexpected request'}})
  if (method==='initialize') {
    ok({protocolVersion:1,agentCapabilities:{sessionCapabilities:{close:{}}}})
  } else if (method==='session/new' && isAbsolute(params.cwd) && !active) {
    active=true
    ok({sessionId:'fixture',...(mode==='delayed'?{configOptions:[]}:options())})
    if (mode==='delayed') {
      await delay(15)
      write({method:'session/update',params:{sessionId:'fixture',update:{sessionUpdate:'config_option_update',...options()}}})
    }
  } else if (active && params.sessionId==='fixture' && method==='session/set_config_option' &&
             params.configId==='model' && ids.includes(params.value)) {
    index=ids.indexOf(params.value)
    if (mode==='mismatch') index=1-index
    ok(options())
  } else if (active && method==='session/close' && params.sessionId==='fixture') {
    active=false
    ok({})
  } else error()
}
