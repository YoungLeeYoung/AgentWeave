import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const source = readFileSync(process.argv[2])
if (createHash('sha256').update(source).digest('hex') !== process.argv[4])
  throw Error('version mismatch')
const { score } = await import('data:text/javascript;base64,' + source.toString('base64'))
// Expected outputs are independent of the renderer and of the agent.
const inputs = [0, 10, 20, 30, 50]
const expected = {
  classic: [10, 20, 30, 40, 60],
  cap: [10, 20, 30, 40, 50],
  bonus: [10, 20, 30, 50, 70],
  double: [10, 20, 40, 60, 100],
  combo: [10, 20, 35, 40, 65],
  slow: [10, 20, 25, 35, 55]
}[process.argv[3]]
const cases = [
  ['正常加分', inputs.every((n, i) => score(n, 'catch') === expected[i] && score(n, 'miss') === n)],
  ['暂停不加分', score(20, 'catch', true) === 20],
  ['重开清零', score(30, 'restart', true) === 0]
]
const failures = cases.filter(([, ok]) => !ok).map(([name]) => name)
console.log(JSON.stringify({ count: cases.length, failures, passed: !failures.length }))
