import {connect,probe} from './probe/client.mjs'
import {fileURLToPath} from 'node:url'
import {realpathSync} from 'node:fs'

const [platform,...tags]=process.argv.slice(2)
const cwd=realpathSync(process.cwd())
const mock=fileURLToPath(new URL('./probe/fake-agent.mjs',import.meta.url))
function launch() {
  if (tags.length && (tags.length!==2 || tags.some(v=>!/^[a-f0-9]{12}$/.test(v)) || tags[0]===tags[1]))
    throw new Error('请提供两个不同的 12 位短码，或省略短码列出目录')
  if (platform==='mock') return connect(process.execPath,[mock],cwd)
  if (platform!=='dsh' && platform!=='opencode')
    throw new Error('用法  node probe.mjs <mock|dsh|opencode> [短码A 短码B]')
  const cmd=platform==='dsh'? ['dsh','--profile','acp']:['opencode','acp']
  // Windows npm installs often provide .cmd shims. Only fixed command strings go to cmd.
  return process.platform==='win32'
    ? connect(process.env.ComSpec || 'cmd.exe',['/d','/s','/c',cmd.join(' ')],cwd)
    : connect(cmd[0],cmd.slice(1),cwd)
}

let rpc
try {
  rpc=launch()
  const report=await probe(rpc,cwd,tags,platform==='mock'?0:2000)
  console.log(platform==='mock'?'模拟目录':'本机 Agent 返回的初始目录','| * 初始选中')
  for (const row of report.initial)
    console.log(row.current?'*':' ',row.tag,JSON.stringify(row.name))
  if (!report.initial.length) throw new Error('模型目录为空，请核对所用 profile 的供应商配置')
  if (report.verified.length) console.log('已按顺序确认设置',...report.verified)
  console.log('未提交任务。设置回执无法证明供应商已实际处理推理请求。')
} catch (e) {
  console.error(e.message)
  process.exitCode=1
} finally {
  try {await rpc?.disconnect()} catch (e) {console.error(e.message);process.exitCode=1}
}
