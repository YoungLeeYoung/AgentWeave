import {readFile} from 'node:fs/promises'
import {runWorkflow} from './workflow.mjs'

const spec = JSON.parse(await readFile(new URL('./examples/game.json',import.meta.url),'utf8'))
const mockBindings = {
  'dsh:planner':'A / 规划模型', 'dsh:coder':'B / 实现模型', 'dsh:reviewer':'A / 审查模型',
  'opencode:reviewer':'C / 审查模型'
}
const host = {
  resolve: r => mockBindings[r.platform + ':' + r.binding],
  perform({stage,target,input}) {
    const done = (summary,output) => ({status:'completed',confirmed:target,summary,output})
    switch (stage) {
      case 'plan': return done('给出两条计分验收条件',{criteria:['接到星星 +10','暂停时 +0']})
      case 'build': return done('模拟提交第一版计分规则',{points:10,freezeWhenPaused:false})
      case 'repair':
        if (input.report.passed) throw new Error('收到了错误的返工请求')
        return done('根据失败用例修复暂停计分',{...input.change,freezeWhenPaused:true})
      case 'review': return done('复核规则和测试结果',{accepted:input.report.passed && input.change.freezeWhenPaused})
    }
  },
  check(change) {
    // A deterministic rule evaluator. No source text is executed.
    const score = paused => paused && change.freezeWhenPaused ? 0 : change.points
    const normal = score(false), paused = score(true)
    return {passed:normal===10 && paused===0, summary:'正常 +' + normal + '，暂停 +' + paused + '（应为 +0）'}
  }
}
console.log('离线示例 | 所有模型输出均为固定样例，仅测试两条计分规则。')
console.log(spec.task)
const result = await runWorkflow(spec,host)
result.trace.forEach((s,i)=>console.log([i+1,s.stage,s.platform,s.target,s.summary].join('  ')))
console.log('结果',result.status)
if (result.status!=='passed') process.exitCode=1
