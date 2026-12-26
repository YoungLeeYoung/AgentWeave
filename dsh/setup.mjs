import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { readFileSync, writeFileSync, existsSync, renameSync, lstatSync, unlinkSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'

const source = readFileSync(new URL('./weave.mjs', import.meta.url))
const root = fileURLToPath(new URL('../.agentweave', import.meta.url))
const start = '# BEGIN AgentWeave readonly'
const end = '# END AgentWeave readonly'
export function setup(profile, action) {
  if (!['install', 'remove', 'check'].includes(action)) throw Error('Use install, remove or check')
  const config = join(profile, 'cordis.patch.yml')
  const plugin = join(profile, 'agentweave-readonly.mjs')
  const stat = lstatSync(config)
  if (!stat.isFile() || stat.nlink !== 1 || lstatSync(profile).isSymbolicLink())
    throw Error('Unsafe profile')
  const bytes = readFileSync(config)
  const before = bytes.toString('utf8')
  if (!Buffer.from(before).equals(bytes)) throw Error('Invalid encoding')
  const block = [
    start,
    '- insert:',
    '    - id: agentweave-readonly',
    '      name: ' + JSON.stringify(pathToFileURL(plugin).href),
    '      config:',
    '        root: ' + JSON.stringify(root),
    end,
    ''
  ].join('\n')
  const priorBlock = block.replace(
    JSON.stringify(root),
    JSON.stringify(join(root, '..', 'agent-stage-starter', 'agent-stage-starter', '.agentweave'))
  )
  const relocating = before.includes('\n' + priorBlock)
  const installed = before.includes('\n' + block) || relocating
  if (!installed && (before.includes(start) || before.includes('agentweave-readonly')))
    throw Error('Existing custom entry, no change')
  const present = existsSync(plugin)
  if (
    installed &&
    present &&
    lstatSync(plugin).isFile() &&
    [
      '0d3b3f9052225429e1086cd29f7d4941a5b2d0a818cb2ca93a80013d3fca4831',
      '0467813db9a667c52080e4e70b8eb76ae9622d9759355d15703ceeeff2195aee',
      '871b41f426a94c294143c24615c9e1b7e068e392a4f545f8e527994cfb57b3d8',
      '8efe29237ae36a2612c9d2b274fd7e21a86d916e0d173b2a1c130f835e0daeaa',
      '1947ddeed83aa08f45b7dec4bdbcc3ee5074f21f939dd9e45fb781a2fe310120',
      '031ec47286fab01de7cbd7774e47470fb695ae3d74e4a3c4af41a3b1cb0cb644',
      '792ff1e610ca64256bd891fdd36d6cf311d069645d1d2a86ee1bf03822feaad5'
    ].includes(createHash('sha256').update(readFileSync(plugin)).digest('hex'))
  ) {
    if (action === 'check') return 'upgrade available'
    if (action === 'install') {
      const temp = join(profile, '.weave-' + randomUUID() + '.tmp')
      writeFileSync(temp, source, { flag: 'wx' })
      renameSync(temp, plugin)
      if (!relocating) return 'DSH model commands installed; profile configuration unchanged'
    }
  }
  if (present && (!lstatSync(plugin).isFile() || !readFileSync(plugin).equals(source)))
    throw Error('Unrecognized plugin file')
  if (action === 'check')
    return relocating ? 'migration required' : installed && present ? 'installed' : 'not installed'
  if (action === 'install' && installed && present && !relocating) return 'already installed'
  if (action === 'remove' && !installed) return 'nothing to remove'
  if (!/^\s*-\s+(id|insert):/m.test(before) && before.trim() !== '')
    throw Error('Expected a YAML patch list')
  const [prefix, suffix] = before.split('\n' + (relocating ? priorBlock : block))
  const next =
    action === 'remove'
      ? prefix + (prefix && !prefix.endsWith('\n') && suffix ? '\n' : '') + suffix
      : relocating
        ? before.replace(priorBlock, block)
        : installed
          ? before
          : before + '\n' + block
  const scratch = join(profile, '.weave-' + randomUUID() + '.tmp')
  if (action === 'install' && !present) writeFileSync(plugin, source, { flag: 'wx' })
  writeFileSync(scratch, next, { flag: 'wx', mode: stat.mode })
  if (!readFileSync(config).equals(bytes)) {
    unlinkSync(scratch)
    throw Error('Profile changed, please retry')
  }
  renameSync(scratch, config)
  if (action === 'remove' && present && readFileSync(plugin).equals(source)) unlinkSync(plugin)
  const restored = action === 'remove' ? next : next.replace('\n' + block, '')
  return {
    action,
    originalSettingsPreserved: installed || restored === before,
    sha256: createHash('sha256').update(source).digest('hex')
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(setup(join(homedir(), '.dsh', 'profiles', 'desktop'), process.argv[2]))
}
