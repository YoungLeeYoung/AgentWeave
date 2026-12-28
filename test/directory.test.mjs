import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { join, parse, sep } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  readdirSync
} from 'node:fs'
import { desktop, openFolder } from '../dsh/weave.mjs'
import { createDocument, suggestDocument } from '../src/document-workspace.mjs'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'weave directory ')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'source')
  mkdirSync(dir)
  writeFileSync(join(dir, 'one.js'), 'export const one=1')
  const service = { listProviders: () => [{ id: 'demo' }], listModels: () => [{ id: 'test' }] }
  return { root, dir, service }
}

test('absolute temporary paths preserve project identity across save and load', async (t) => {
  const { root, service } = fixture(t)
  // Exercise the runner's DOS spelling when available. On volumes with 8.3
  // creation disabled, ShortPath returns the original directory.
  const base =
    process.platform === 'win32'
      ? execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '[Console]::OutputEncoding=[Text.Encoding]::UTF8; (New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:WEAVE_TEST_DIR).ShortPath'
          ],
          { env: { ...process.env, WEAVE_TEST_DIR: root }, encoding: 'utf8', windowsHide: true }
        ).trim()
      : root
  const dir = join(base, 'source')
  const name = await suggestDocument(dir, 'notes.txt', '.txt')
  assert.equal(await createDocument(dir, name, '.txt', 'first', () => true), join(dir, name))
  assert.equal(await suggestDocument(join(root, 'source'), name, '.txt'), 'notes-2.txt')
  await assert.rejects(
    createDocument(dir, name, '.txt', 'second', () => true),
    { code: 'EEXIST' }
  )
  const path = dir.split(sep).join('/')
  assert.deepEqual((await openFolder('"' + path + sep + '"')).files, ['one.js'])
  const cmd = desktop(service, { root: base })
  await cmd('a', 'models')
  await cmd('a', 'use 1')
  await cmd('a', 'open ' + path)
  assert.match(await cmd('a', 'save temp'), /已保存/)
  assert.match(await cmd('a', 'preset save temp'), /已保存/)
  assert.match(await cmd('b', 'load temp'), /已加载/)
  assert.match(await cmd('b', 'files one'), /one\.js/)
  for (const bad of [
    parse(root).root,
    'relative',
    '//server/share',
    '\\\\server\\share',
    join(dir, 'one.js')
  ])
    await assert.rejects(openFolder(bad))
})

test('linked directories cannot redirect project discovery or preset writes', async (t) => {
  const { root, dir, service } = fixture(t)
  const link = join(root, 'model-presets')
  const sub = join(dir, 'nested')
  mkdirSync(sub)
  symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(openFolder(link))
  await assert.rejects(openFolder(join(link, 'nested')))
  for (const bad of [
    link,
    join(link, 'nested'),
    parse(root).root,
    'relative',
    dir + sep,
    join(dir, 'one.js')
  ]) {
    await assert.rejects(suggestDocument(bad, 'notes.txt', '.txt'), /directory/)
    await assert.rejects(
      createDocument(bad, 'notes.txt', '.txt', 'blocked', () => true),
      /directory/
    )
  }
  assert.deepEqual(readdirSync(sub), [])
  const cmd = desktop(service, { root })
  await cmd('a', 'models')
  await cmd('a', 'use 1')
  await cmd('a', 'open ' + dir)
  assert.doesNotMatch(await cmd('a', 'preset save temp'), /已保存/)
  assert.doesNotMatch(await cmd('a', 'save temp'), /已保存/)

  assert.deepEqual(readdirSync(dir).sort(), ['nested', 'one.js'])
})
