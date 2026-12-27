import test from 'node:test'
import assert from 'node:assert/strict'
import { launchPanel } from '../dsh/panel.mjs'

test('panel isolates sessions, enforces origin and expires on close', async (t) => {
  const urls = []
  const open = (url) => urls.push(new URL(url))
  let calls = 0
  const handle = () => ({ calls: ++calls })
  const close = await launchPanel(handle, open)
  t.after(await launchPanel(handle, open))
  t.after(close)
  const [a, b] = urls
  const post = (token, origin = a.origin) =>
    fetch(a.origin + '/api', {
      method: 'POST',
      headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ op: 'state' })
    })
  const key = a.hash.slice(1)
  assert.ok(key.length >= 64)
  assert.equal((await post(b.hash.slice(1))).status, 403)
  assert.equal((await post(key, b.origin)).status, 403)
  assert.equal(calls, 0)
  assert.deepEqual(await (await post(key)).json(), { calls: 1 })
  close()
  await assert.rejects(post(key))
})
