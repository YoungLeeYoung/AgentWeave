import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'
import { readFileSync, writeFileSync, existsSync, renameSync, lstatSync, unlinkSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'

// The profile receives a standalone module, without the repository's relative imports.
const directoryModule = readFileSync(new URL('../src/checked-directory.mjs', import.meta.url), 'utf8')
const source = Buffer.from(
  readFileSync(new URL('./weave.mjs', import.meta.url), 'utf8').replace(
    "import { checkedDirectory } from '../src/checked-directory.mjs'",
    () => directoryModule
  )
)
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
  const legacy = [
    start,
    '- insert:',
    '    - id: agentweave-readonly',
    '      name: ' + JSON.stringify(pathToFileURL(plugin).href),
    '      config:',
    '        root: ' + JSON.stringify(root),
    end,
    ''
  ].join('\n')
  const sidebar = pathToFileURL(fileURLToPath(new URL('./desktop/host.mjs', import.meta.url))).href
  const canonical = legacy.replace(
    end,
    '    - id: agentweave-sidebar\n      name: ' + JSON.stringify(sidebar) + '\n' + end
  )
  // DSH may insert an empty line before the closing comment on settings save.
  const spaced = canonical.replace(end, '\n' + end)
  const block = before.includes('\n' + spaced) ? spaced : canonical
  const oldLocation = legacy.replace(
    JSON.stringify(root),
    JSON.stringify(join(root, '..', 'agent-stage-starter', 'agent-stage-starter', '.agentweave'))
  )
  const priorBlock = before.includes('\n' + legacy) ? legacy : oldLocation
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
      'c424f7c4103277deca14c8a129407c12c9513df5c04ba799eaa68e328a7de4f5',
      '4c6b64c43c88bcb3f49cb527be5c9890257572adfc0ef7d15aadf8b1fad2393a',
      'c27510a91c6ed3d8d2e3c55a34d00fdbee0e0b50fe4910bb22217f2fd7900ba3',
      '1ba6c68241417d3261deb3866b5f7d6fe54669c647c33444feb44197afc99dfa',
      'cc5fefc9ca73228861ce2e1dc4cf4c6d7e5c0d74016ac00196e93b510369d6d5',
      '16853b01f51210e0882317506b084c396cff733fe9b566936b7373bc5ee51c73',
      '5baf62800bce0f4a69d2ca09d7297be51cf737fcb5b1152110ddb18c1ae295ca',
      '97157ee9e6e52ad77cc27613a5aef4179a2699bbe87be8c75331cc7a1c27887f',
      '7afe0c6c700d1949901b985ef86a30c530a11e515c92bc8871d4fab0df92f29a',
      '8dd779f7654c373c27d898fa69423efc6ae1e39e3b340da0c1a58ef913cc009a',
      'f31d3c5f35f2aeeac17dde80d3f7d580a6619f338496a18ed126d3fdd15babb2',
      '3da3bb5f01ad200a643b75e7e0be3f9462d46ed2f9e65b3803cb3ce89708eba3',
      'f23a123ef08449d93fd2fd60dcfc01d3aa23dc301b0c6b6e6d8ea67e9bfebd34',
      '1a4b1d855c8bbaec25f7adae4cb056e1904d2c7ea02b9b427c8e6d8e4d09304b',
      'fe5f0d566382594a069a275043c68835f57363f4fff26764705958125426024f',
      'fd67a2ea54d8e8faa5691b9fe219986b1f0d5e550c512544a023f738e4c545c9',
      'd8470e25fc672ede88ae8fc8ea020e01fd52ff25f678e9b21c6475ecf775bda0',
      '3e532ede7fbd2d695a474c36b2b8ee85b81dec98354b5d63e41d5b8325b79b79',
      'd0db7d71533f25f85e73f1932535d8998a70afa2add15d392ef10ff38c2cb368',
      'a052be91dfc0ffd85cbfc29fa4b2f66c91755e4a0ec2769ae7a7b22b86f48db2',
      'a7c2f8083a78f101ecfe8be42cd146c18aba11e120905cd0741d5443f087f4b7',
      '4704d380c777df11e387ed20c6f01e093c97d0bc5fba613beef2c48a79b9d660',
      '5bb7ddd7f4017167f7f6eb18b6172a08f598e3cb8ef138dda394dee65c3d16cc',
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
