import test from 'node:test'
import assert from 'node:assert/strict'
import { checkModules } from '../src/project.ts'
import { localModule } from '../src/module-path.mjs'

test('shared TS resolution refuses ambiguous or out-of-scope imports', () => {
  const visible = new Set([
    'src/model.ts',
    'src/model/index.ts',
    'src/fn.js',
    'src/fn.ts',
    'lib/index.ts',
    'src/math.ts'
  ])
  const get = (specifier) => localModule('src/api.ts', specifier, visible)
  assert.equal(get('./math.js'), 'src/math.ts')
  assert.equal(get('./math'), 'src/math.ts')
  assert.equal(get('../lib'), 'lib/index.ts')
  for (const specifier of [
    './model',
    './fn.js',
    '../../src/math',
    'lib',
    'node:fs',
    './math?raw',
    './math#1'
  ])
    assert.equal(get(specifier), undefined)
  assert.equal(localModule('src/a.js', './math', visible), undefined)
})
test('virtual TypeScript resolves aliases, bare extensions and directory indexes once', async () => {
  const files = {
    'main.ts':
      "import {next} from './lib'; import {step} from './state.js'; export function go(){return [next(),step()]}",
    'lib/index.ts': "export {step as next} from '../state'",
    'state.ts': 'let counter=0;export function step(){return ++counter}'
  }
  const checks = [
    { file: 'main.ts', fn: 'go', name: 'shared module instance', args: [], expected: [1, 2] }
  ]
  const result = await checkModules(files, checks, new AbortController().signal)
  assert.equal(result.passed, true, JSON.stringify(result))
})

const signal = new AbortController().signal
test('async acceptance distinguishes rejected, pending, wrong contract, mutation, and job limits', async () => {
  const files = {
    'logic.js': `
 export async function twice(n){await Promise.resolve();return n*2}
 export function sync(n){return n*2}
 export async function rejected(){throw new Error('SECRET_DETAIL')}
 export function pending(){return new Promise(()=>{})}
 export async function delayed(n){await 0;n.a=1;return 4}
 export async function flood(){for(let i=0;i<300;i++)await i;return 4}
 export async function invalid(){return undefined}
 export function thenable(){return {then:r=>r(4)}}
 `
  }
  const checks = ['twice', 'sync', 'rejected', 'pending', 'delayed', 'flood', 'invalid', 'thenable'].map(
    (fn) => ({
      file: 'logic.js',
      fn,
      name: fn,
      args: fn === 'delayed' ? [{}] : [2],
      async: true,
      expected: 4
    })
  )
  const result = await checkModules(files, checks, signal)
  assert.deepEqual(
    result.failures,
    checks.slice(1).map((c) => c.name)
  )
  assert.deepEqual(result.reasons, [
    'expected_promise',
    'rejected_promise',
    'pending_promise',
    'mutated_input',
    'async_limit',
    'invalid_result',
    'expected_promise'
  ])
  assert.ok(!JSON.stringify(result).includes('SECRET_DETAIL'))
})
test('async TypeScript works through multiple local modules with a synchronous sibling', async () => {
  const files = {
    'main.ts':
      "import {twice} from './helper.ts';export async function sum(x:number){return (await twice(x))+1};export const sync=(x:number)=>x+1",
    'helper.ts': 'export async function twice(x:number):Promise<number>{return x*2}'
  }
  const checks = [
    { file: 'main.ts', fn: 'sum', name: 'async', args: [2], async: true, expected: 5 },
    { file: 'main.ts', fn: 'sync', name: 'sync', args: [3], expected: 4 }
  ]
  assert.equal((await checkModules(files, checks, signal)).passed, true)
})
