import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expandEdits } from '../src/edits.ts'
const source = { 'a.js': 'export const a = 1\r\nexport const b = 2\r\n', 'c.js': 'export const c = 3' }
const edit = (find, replace, path = 'a.js') => ({ find, replace, path })
test('exact edits preserve untouched files, CRLF and literal dollar patterns', () => {
  const edits = [
    edit('b = 2\n', 'b = 4\n'),
    edit('a = 1', 'a = "$&"'),
    edit('', 'export const d = 5', 'd.js')
  ]
  const result = expandEdits(source, ['a.js', 'c.js', 'd.js'], { edits })
  assert.equal(result['a.js'], 'export const a = "$&"\r\nexport const b = 4\r\n')
  assert.equal(result['c.js'], source['c.js'])
  assert.equal(result['d.js'], 'export const d = 5')
  assert.match(source['a.js'], /a = 1/)
})
test('reject ambiguous, overlapping, unexpected and out of scope edits', () => {
  for (const edits of [
    [],
    [edit('export', 'x')],
    [edit('missing', 'x')],
    [edit('', 'replace everything')],
    [edit('a = 1', 'a = 3'), edit('1', '4')],
    [edit('1', '4'), edit('4', '9')],
    [edit('3', '4', 'c.js')],
    [edit('', 'x', '../file.js')],
    [edit('1', '\0')],
    [{ ...edit('1', '2'), script: 'no' }],
    Array(33).fill(edit('1', '2'))
  ])
    assert.throws(() => expandEdits(source, ['a.js'], { edits }))
  assert.throws(() => expandEdits(source, ['a.js', 'new.js'], { edits: [edit('1', '2')] }))
  assert.throws(() => expandEdits(source, ['a.js'], { edits: [edit('1', '测'.repeat(16000))] }))
})
test('overlapping matches cannot be treated as unique', () => {
  assert.throws(
    () => expandEdits({ 'a.js': 'aaa' }, ['a.js'], { edits: [edit('aa', 'b')] }),
    /ambiguous_edit/
  )
})
