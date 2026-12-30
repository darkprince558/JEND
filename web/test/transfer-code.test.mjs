import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isWebCode,
  makeWebCode,
  receiveArgument,
  webCodeFromLink,
} from '../src/lib/transferCode.ts'

test('case-sensitive CLI rooms survive browser links and the web terminal', () => {
  assert.equal(webCodeFromLink('/receive', '?code=Abc39Z'), 'Abc39Z')
  assert.equal(receiveArgument('  JEND RECEIVE Abc39Z  '), 'Abc39Z')
  assert.equal(receiveArgument('jend receive Red-BLUE-FOX'), 'red-blue-fox')
  for (const value of ['1234', 'ABCxyz7', 'bad.Code', 'abc-12', '']) {
    assert.equal(isWebCode(value), false)
    assert.equal(receiveArgument('jend receive ' + value), '')
  }
  assert.equal(webCodeFromLink('/receive', '?code=Abc39Z&code=BAD123'), '')
  assert.equal(webCodeFromLink('/u/token', '?code=Abc39Z'), '')
})
test('new transfers default to eight characters and high security uses exact mixed case', () => {
  for (let n = 0; n < 100; n++) {
    const standard = makeWebCode()
    assert.match(standard, /^[A-Z2-9]{8}$/)
    assert.ok(isWebCode(standard.toLowerCase()))
    const secure = makeWebCode(true)
    assert.match(secure, /^[A-Za-z2-9]{24}$/)
    assert.match(secure, /[a-z]/)
    assert.match(secure, /[A-Z]/)
    assert.equal(receiveArgument(secure), secure)
    assert.ok(!isWebCode(secure.slice(1)))
  }
})

import { roomInput } from '../src/lib/transferCode.ts'
test('paste code or invite without crossing origin, role or duplicate codes', () => {
  const domain = 'https://www.jend.app'
  const receive = (s) => roomInput(s, '/receive', domain)
  assert.equal(receive(domain + '/receive#code=Tiny-BLUE-fox'), 'tiny-blue-fox')
  for (const link of ['Abc123', domain + '/receive#code=Abc123', domain + '/receive?code=Abc123'])
    assert.equal(receive(link), 'Abc123')
  for (const link of [
    'https://other.example/receive#code=Abc123',
    domain + '/receive?code=AAA123#code=Abc123',
    domain + '/connect#code=Abc123',
    domain + '/receive?code=Abc1234',
  ])
    assert.equal(receive(link), '')
  assert.equal(
    roomInput(domain + '/connect#code=Tiny-BLUE-fox', '/connect', domain),
    'tiny-blue-fox',
  )
})
