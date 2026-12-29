import {test} from 'node:test'
import assert from 'node:assert/strict'
import {isWebCode, makeWebCode, receiveArgument, webCodeFromLink} from '../src/lib/transferCode.ts'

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
test('generated web room codes have exactly six accepted characters', () => {
  for (let n=0;n<100;n++) assert.equal(isWebCode(makeWebCode()),true)
})
