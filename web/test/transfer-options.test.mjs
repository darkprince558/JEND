import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import { bundle } from '../src/lib/bundle.ts'
import { receiveOne } from '../src/lib/incomingTransfer.ts'
import { defaults, byteLimit, checkOutput } from '../src/lib/transferOptions.ts'

test('single-file compression is optional, safe and applies limits to the resulting bytes', async () => {
  const file = new File(['A'.repeat(65536)], 'sample.txt')
  assert.equal(await bundle([file]), file)
  const zip = await bundle([file], { zip: true, level: 9 })
  assert.equal(zip.name, 'sample.zip')
  const contents = unzipSync(new Uint8Array(await zip.arrayBuffer()))
  assert.deepEqual(contents['sample.txt'], new Uint8Array(await file.arrayBuffer()))
  const p = { ...defaults, limit: '0.01' }
  assert.throws(() => checkOutput(file.size, p), /Increase/)
  checkOutput(zip.size, p)
  assert.throws(() => checkOutput(512 * 1024 ** 2 + 1, { ...defaults, route: 'relay' }), /direct/)
  assert.equal(byteLimit(''), Infinity)
  assert.equal(byteLimit('1.25'), 1310720)
  for (const invalid of ['0', '-1', 'Infinity', 'a', '1e60'])
    assert.throws(() => byteLimit(invalid))
  await assert.rejects(bundle([file], { zip: true, name: '../x' }))
})

function attempt(policy, frames) {
  const results = []
  const rtc = { disconnect() {} }
  receiveOne(
    rtc,
    () => {},
    (item) => results.push(item.name),
    (reason) => results.push(reason),
    (n) => results.push(n),
    undefined,
    () => results.push('picker'),
    undefined,
    { ...defaults, ...policy },
  )
  for (const frame of frames)
    rtc.onMessageReceived?.(frame instanceof ArrayBuffer ? frame : JSON.stringify(frame))
  return results
}

test('receive caps run before buffering, disk selection and acknowledgement', () => {
  const limit = '0.000003'
  const meta = { type: 'file-meta', name: 'a.bin', size: 4, totalChunks: 1 }
  assert.match(attempt({ limit }, [meta])[0], /Blocked/)
  assert.match(
    attempt({ limit }, [{ type: 'disk-offer', size: 2 ** 30, name: 'a.bin' }])[0],
    /Blocked/,
  )
  assert.match(attempt({ limit }, [{ type: 'text', payload: '👋' }])[0], /Blocked/)
  assert.deepEqual(attempt({ limit }, [{ type: 'text', payload: '123' }]), [3, 'jend-text.txt'])
  assert.deepEqual(attempt({ accept: 'text' }, [meta, { type: 'text', payload: 'note' }]), [
    4,
    'jend-text.txt',
  ])
  assert.match(attempt({ accept: 'text' }, [meta, new ArrayBuffer(4)])[0], /text only/)
  assert.match(attempt({ accept: 'files' }, [{ type: 'text', payload: 'note' }])[0], /files only/)
})
