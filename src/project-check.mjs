import { getQuickJS } from 'quickjs-emscripten'
import { isDeepStrictEqual } from 'node:util'
import { localModule } from './module-path.mjs'
let raw = ''
process.stdin.setEncoding('utf8')
for await (const part of process.stdin) raw += part
const { files, checks } = JSON.parse(raw)
const visible = new Set(Object.keys(files))
const diagnostics = Object.keys(files).some((f) => f.endsWith('.ts')) ? await typecheck(files) : []
const wasm = await getQuickJS()
function evaluate(c) {
  const vm = wasm.newContext()
  const runtime = vm.runtime
  runtime.setMemoryLimit(16 * 1024 * 1024)
  runtime.setMaxStackSize(512 * 1024)
  const deadline = Date.now() + 120
  let interrupted = false
  runtime.setInterruptHandler(() => {
    if (Date.now() > deadline) interrupted = true
    return interrupted
  })
  let phase = 'input'
  runtime.setModuleLoader(
    (name) => (Object.hasOwn(files, name) ? files[name] : { error: new Error('denied') }),
    (from, specifier) => localModule(from, specifier, visible) ?? { error: new Error('denied') }
  )
  const handles = []
  function keep(handle) {
    handles.push(handle)
    return handle
  }
  function unwrap(result) {
    if (result.error) {
      result.error.dispose()
      throw Error('guest_error')
    }
    return keep(result.value)
  }
  try {
    const stringify = unwrap(
      vm.evalCode(`(()=>{
      const encode=JSON.stringify,finite=Number.isFinite,proto=Object.getPrototypeOf,
        plain=Object.prototype,array=Array.isArray
      return value=>encode(value,(_,v)=>{
        if(v===null || typeof v==='string'||typeof v==='boolean'||finite(v))return v
        if(typeof v==='object'&&(array(v)||proto(v)===plain||proto(v)===null))return v
        throw 'invalid result'
      })
    })()`)
    )
    const args = c.args.map((a) =>
      unwrap(vm.evalCode('JSON.parse(' + JSON.stringify(JSON.stringify(a)) + ')'))
    )
    phase = 'module'
    const namespace = unwrap(
      vm.evalCode('export {' + c.fn + ' as checked} from "./' + c.file + '"', 'entry.mjs', {
        type: 'module'
      })
    )
    const fn = keep(vm.getProp(namespace, 'checked'))
    if (vm.typeof(fn) !== 'function') return 'not_callable'
    phase = 'threw'
    let actual = unwrap(vm.callFunction(fn, vm.undefined, ...args))
    if (c.async === true) {
      // Only drain guest microtasks. Never bridge a thenable to a host Promise.
      phase = 'async_limit'
      const drained = runtime.executePendingJobs(128)
      if (drained.error) {
        drained.error.dispose()
        return interrupted ? 'timeout' : 'rejected_promise'
      }
      if (runtime.hasPendingJob()) return phase
      const state = vm.getPromiseState(actual)
      if (state.type === 'pending') return 'pending_promise'
      if (state.type === 'rejected') {
        state.error.dispose()
        return 'rejected_promise'
      }
      if (state.notAPromise) return 'expected_promise'
      actual = keep(state.value)
    }
    phase = 'mutated_input'
    for (const [i, arg] of args.entries()) {
      const after = unwrap(vm.callFunction(stringify, vm.undefined, arg))
      if (!isDeepStrictEqual(JSON.parse(vm.getString(after)), c.args[i])) return phase
    }
    phase = 'invalid_result'
    const json = unwrap(vm.callFunction(stringify, vm.undefined, actual))
    if (vm.typeof(json) !== 'string') return phase
    const text = vm.getString(json)
    if (text.length > 32000) return 'result_size'
    return isDeepStrictEqual(JSON.parse(text), c.expected) ? null : 'mismatch'
  } catch {
    return interrupted ? 'timeout' : phase
  } finally {
    for (const h of handles.reverse()) h.dispose()
    vm.dispose()
  }
}
const failures = [],
  reasons = []
for (const c of checks) {
  const reason = diagnostics.length ? 'typecheck' : evaluate(c)
  if (reason) {
    failures.push(c.name)
    reasons.push(reason)
  }
}
console.log(
  JSON.stringify({
    passed: !failures.length,
    count: checks.length,
    failures,
    ...(reasons.length ? { reasons } : {}),
    ...(diagnostics.length ? { diagnostics } : {})
  })
)

// A virtual project sees only supplied modules and the bundled compiler's standard library.
async function typecheck(files) {
  const { default: ts } = await import('typescript')
  const { dirname, join } = await import('node:path')
  const { readFileSync, readdirSync } = await import('node:fs')
  const options = {
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    types: [],
    lib: ['lib.es2022.d.ts']
  }
  const libDir = dirname(ts.getDefaultLibFilePath(options))
  const libs = new Set(readdirSync(libDir).filter((f) => /^lib\.[a-z0-9.]+\.d\.ts$/.test(f)))
  const sources = new Map(Object.entries(files).map(([k, v]) => ['/app/' + k, v]))
  const library = (f) => f.startsWith('/lib/') && libs.has(f.slice(5))
  const readFile = (f) => (library(f) ? readFileSync(join(libDir, f.slice(5)), 'utf8') : sources.get(f))
  const host = {
    getSourceFile(f, version) {
      const source = readFile(f)
      return source === undefined ? undefined : ts.createSourceFile(f, source, version)
    },
    getDefaultLibFileName: () => '/lib/lib.es2022.d.ts',
    getCurrentDirectory: () => '/app',
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (f) => sources.has(f) || library(f),
    readFile,
    writeFile() {
      throw Error('read only')
    }
  }
  for (const source of sources.values())
    if (/@ts-(?:ignore|nocheck|expect-error)/i.test(source)) return ['type suppression denied']
  const program = ts.createProgram([...sources.keys()], options, host)
  const errors = ts.getPreEmitDiagnostics(program)
  if (errors.length)
    return errors.slice(0, 5).map((d) => {
      const line = d.file && d.start != null ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0
      return (d.file?.fileName ?? 'project') + ':' + line + ' TS' + d.code
    })
  for (const [name, source] of Object.entries(files)) {
    files[name] = ts.transpileModule(source, {
      compilerOptions: { module: options.module, target: options.target },
      fileName: name
    }).outputText
  }
  return []
}
