import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeWebCode, makeWordRoom, roomInput } from '../src/lib/transferCode.ts'

const domain = 'https://www.jend.app'
const receive = (s) => roomInput(s, '/receive', domain)

test('generated default and word codes survive terminal commands and invite links', () => {
  const standard = makeWebCode()
  assert.match(standard, /^[A-Z2-9]{8}$/)
  assert.equal(receive('jend receive ' + standard.toLowerCase()), standard.toLowerCase())
  const words = makeWordRoom()
  assert.match(words, /^[a-z]{4}-[a-z]{4}-[a-z]{4}$/)
  assert.equal(receive(domain + '/receive#code=' + words.toUpperCase()), words)
  assert.equal(receive('jend receive ' + words.toUpperCase()), words)
})

test('high security rejects out-of-range draws and single-case tokens, then preserves case', (t) => {
  let draw = 0
  t.mock.method(crypto, 'getRandomValues', (bytes) => {
    // Force the two retry paths that random sampling rarely exercises.
    if (++draw === 1) return bytes.fill(0)
    if (draw === 2) {
      bytes.fill(255)
      bytes[0] = 0
      return bytes
    }
    if (draw > 3) throw Error('unexpected extra draw')
    bytes.fill(0)
    bytes[0] = 32
    return bytes
  })
  const secure = makeWebCode(true)
  assert.equal(draw, 3)
  assert.match(secure, /^[A-Za-z2-9]{24}$/)
  assert.match(secure, /[a-z]/)
  assert.match(secure, /[A-Z]/)
  assert.equal(receive(domain + '/receive#code=' + secure), secure)
  assert.equal(receive('jend receive ' + secure), secure)
  assert.equal(receive(secure.slice(1)), '')
})

test('paste code or invite without crossing origin, role or duplicate codes', () => {
  for (const value of ['1234', 'ABCxyz7', 'bad.Code', 'abc-12', ''])
    assert.equal(receive('jend receive ' + value), '')
  for (const link of [
    'Abc123',
    '  JEND RECEIVE Abc123  ',
    domain + '/receive#code=Abc123',
    domain + '/receive?code=Abc123',
  ])
    assert.equal(receive(link), 'Abc123')
  for (const link of [
    'https://other.example/receive#code=Abc123',
    domain + '/receive?code=AAA123#code=Abc123',
    domain + '/receive?code=AAA123&code=Abc123',
    domain + '/u/token?code=Abc123',
    domain + '/connect#code=Abc123',
    domain + '/receive?code=Abc1234',
  ])
    assert.equal(receive(link), '')
  assert.equal(
    roomInput(domain + '/connect#code=Tiny-BLUE-fox', '/connect', domain),
    'tiny-blue-fox',
  )
})
