import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { claimDrop, DropError, dropLimit, parseDropLink, sendDrop } from '../src/lib/httpsDrop.ts'

const origin = 'https://www.jend.app'
globalThis.location = new URL(origin)
const noop = () => {}
const signal = new AbortController().signal
const sample = () => new File(['for your eyes only'], 'private-notes.txt', { type: 'text/plain' })

function service(change = noop) {
  const calls = [],
    bodies = [],
    storage = new Map()
  globalThis.sessionStorage = {
    getItem: (key) => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  }
  let size, receipt, claim
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/drop')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.cache, 'no-store')
    const request = JSON.parse(options.body)
    calls.push(request)
    const result = await change(request)
    if (result) return result
    const { op, index, body } = request
    if (op === 'create') size = request.size
    if (op === 'put') bodies[index] = body
    if (op === 'claim') {
      claim = request.claim
      return Response.json({ size, body: bodies[0] })
    }
    if (op === 'get') return Response.json({ body: bodies[index] })
    if (op === 'ack') receipt = request.receipt
    if (op === 'status')
      return Response.json({ state: receipt ? 'received' : claim ? 'claimed' : 'ready', receipt })
    return Response.json({})
  }
  return { calls, bodies, storage }
}

test('only exact private fragment links are accepted', () => {
  const invite = {
    id: randomBytes(16).toString('base64url'),
    key: randomBytes(32).toString('base64url'),
  }
  const suffix = '/receive#drop=' + invite.id + '.' + invite.key
  for (const host of [origin, 'https://jend.app', 'http://127.0.0.1:8765', 'http://localhost:3000'])
    assert.deepEqual(parseDropLink(host + suffix), invite)
  for (const value of [
    'http://www.jend.app' + suffix,
    'https://jend.app.evil.dev' + suffix,
    'https://example.org@www.jend.app' + suffix,
    origin + '/..' + suffix,
    origin + suffix.replace('#', '?'),
    origin + suffix + '&other=1',
    origin + suffix.slice(0, -1) + 'B',
    origin + suffix.slice(0, -1),
    origin + suffix.replace('/receive', '/connect'),
  ])
    assert.equal(parseDropLink(value), null)
})

test('multiple encrypted chunks interoperate with Node AES-GCM and HMAC, zero plaintext on the wire', async () => {
  const { calls, bodies, storage } = service()
  const data = Buffer.concat([Buffer.from('for your eyes only'), randomBytes(524288)])
  const file = new File([data], 'private-notes.txt', { type: 'text/html' })
  const sent = [],
    received = []
  const drop = await sendDrop(file, 'file', signal, (n) => sent.push(n))
  assert.ok(drop.expiresAt >= Date.now() + 290000)
  assert.equal(await drop.status(), 'ready')
  const invite = parseDropLink(drop.url)
  const key = Buffer.from(invite.key, 'base64url')
  const open = (input, index) => {
    const raw = Buffer.from(input, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
    decipher.setAAD(Buffer.from('jend-drop-v1:' + invite.id + ':' + index))
    decipher.setAuthTag(raw.subarray(-16))
    return Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()])
  }
  const [header, ...parts] = bodies.map(open)
  const sha256 = createHash('sha256').update(data).digest('base64url')
  assert.deepEqual(JSON.parse(header), {
    name: file.name,
    kind: 'file',
    size: file.size,
    mime: file.type,
    sha256,
  })
  assert.deepEqual(Buffer.concat(parts), data)
  assert.equal(new Set(bodies.map((b) => b.slice(0, 16))).size, bodies.length)
  const claim = await claimDrop(invite, signal)
  assert.equal(claim.name, file.name)
  assert.equal(await drop.status(), 'claimed')
  assert.ok(!calls.some((r) => r.op === 'get'))
  const token = calls.find((r) => r.op === 'claim').claim
  assert.deepEqual([...storage.values()], [token])
  const reload = await import('../src/lib/httpsDrop.ts?reload')
  const again = await reload.claimDrop(invite, signal)
  assert.equal(calls.at(-1).claim, token)
  const result = await again.receive((n) => received.push(n))
  assert.equal(result.type, 'application/octet-stream')
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), data)
  assert.equal(storage.size, 0)
  assert.equal(await drop.status(), 'received')
  assert.equal(
    calls.find((r) => r.op === 'ack').receipt,
    createHmac('sha256', key)
      .update('jend-drop-received-v1:' + invite.id + ':' + sha256)
      .digest('base64url'),
  )
  for (const counts of [sent, received]) {
    assert.equal(counts.at(-1), data.length)
    assert.equal(counts.length, 3)
    assert.deepEqual(
      counts,
      counts.slice().sort((a, b) => a - b),
    )
  }
  for (const secret of ['for your eyes only', file.name, invite.key, sha256])
    assert.ok(!JSON.stringify(calls).includes(secret))
})

test('empty file and Unicode text are distinct, transient failures reuse ciphertext and claims', async () => {
  const failed = new Set()
  const { calls } = service(({ op }) => {
    if (['put', 'claim'].includes(op) && !failed.has(op)) {
      failed.add(op)
      return Response.json({}, { status: 503 })
    }
  })
  const message = '😀 नमस्ते'
  const sent = await sendDrop(new File([message], 'ignored.txt'), 'text', signal, noop)
  const incoming = await claimDrop(parseDropLink(sent.url), signal)
  assert.equal(incoming.kind, 'text')
  assert.equal(incoming.name, 'message.txt')
  assert.equal(await (await incoming.receive(noop)).text(), message)
  for (const op of ['put', 'claim']) {
    const [a, b] = calls.filter((call) => call.op === op)
    assert.deepEqual(a, b)
  }
  service()
  const empty = await sendDrop(new File([], 'empty.txt'), 'file', signal, noop)
  const item = await claimDrop(parseDropLink(empty.url), signal)
  assert.equal((await item.receive(noop)).size, 0)
  assert.equal(await empty.status(), 'received')
})

test('wrong keys, swapped chunks and forged receipts fail without accepting delivery', async () => {
  const { calls, bodies } = service(({ op }) =>
    op === 'status'
      ? Response.json({ state: 'received', receipt: randomBytes(32).toString('base64url') })
      : null,
  )
  const sent = await sendDrop(new File([randomBytes(524288)], 'x.bin'), 'file', signal, noop)
  const invite = parseDropLink(sent.url)
  await assert.rejects(
    claimDrop({ ...invite, key: randomBytes(32).toString('base64url') }, signal),
    /verify/,
  )
  const incoming = await claimDrop(invite, signal)
  ;[bodies[1], bodies[2]] = [bodies[2], bodies[1]]
  await assert.rejects(incoming.receive(noop), /verify/)
  assert.ok(!calls.some((call) => call.op === 'ack'))
  await assert.rejects(sent.status(), /verified/)
})

test('validly encrypted unsafe names, size mismatch or incorrect hash cannot generate receipts', async () => {
  const { calls, bodies } = service()
  const file = sample()
  const sent = await sendDrop(file, 'file', signal, noop)
  const invite = parseDropLink(sent.url)
  const key = Buffer.from(invite.key, 'base64url')
  const replace = (fields) => {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(Buffer.from('jend-drop-v1:' + invite.id + ':0'))
    const plain = JSON.stringify({
      name: file.name,
      kind: 'file',
      mime: 'text/plain',
      size: file.size,
      sha256: randomBytes(32).toString('base64url'),
      ...fields,
    })
    bodies[0] = Buffer.concat([
      iv,
      cipher.update(plain),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64url')
  }
  for (const fields of [
    { name: '../hidden' },
    { name: 'doc\u202efdp.exe' },
    { size: file.size + 1 },
  ]) {
    replace(fields)
    await assert.rejects(claimDrop(invite, signal), /verify/)
  }
  replace({})
  const item = await claimDrop(invite, signal)
  await assert.rejects(item.receive(noop), /verify/)
  assert.ok(!calls.some((call) => call.op === 'ack'))
})

test('abort during upload cancels with the owner capability, quota and expiry messages stay private', async () => {
  const controller = new AbortController()
  const { calls } = service(({ op }) => {
    if (op === 'put') controller.abort()
  })
  await assert.rejects(sendDrop(sample(), 'file', controller.signal, noop), { name: 'AbortError' })
  assert.equal(calls.at(-1).op, 'cancel')
  assert.equal(calls.at(-1).owner, calls[0].owner)
  for (const status of [410, 429, 503]) {
    service(({ op }) =>
      op === 'status' ? Response.json({ error: 'private-key' }, { status }) : null,
    )
    const sent = await sendDrop(sample(), 'file', signal, noop)
    await assert.rejects(
      sent.status(),
      (error) =>
        error instanceof DropError &&
        error.status === status &&
        error.transient === (status === 503) &&
        !error.message.includes('private-key'),
    )
  }
})

test('oversize files and unsafe filenames never upload', async () => {
  const { calls } = service()
  await assert.rejects(
    sendDrop(new File([new Uint8Array(dropLimit + 1)], 'too-big'), 'file', signal, noop),
    /8 MiB/,
  )
  await assert.rejects(sendDrop(new File([], '..\\secret'), 'file', signal, noop), /Rename/)
  assert.equal(calls.length, 0)
})

test('invalid UTF-8 text cannot generate a receipt, a lost ack still leaves verified bytes', async () => {
  const { calls } = service()
  const invalid = await sendDrop(new File([new Uint8Array([0xff])], 'text'), 'text', signal, noop)
  const item = await claimDrop(parseDropLink(invalid.url), signal)
  await assert.rejects(item.receive(noop), /verify/)
  assert.ok(!calls.some(({ op }) => op === 'ack'))

  service(({ op }) => (op === 'ack' ? Response.json({}, { status: 410 }) : null))
  const sent = await sendDrop(sample(), 'text', signal, noop)
  const incoming = await claimDrop(parseDropLink(sent.url), signal)
  assert.equal(await (await incoming.receive(noop)).text(), await sample().text())
  assert.equal(await sent.status(), 'claimed')
})
