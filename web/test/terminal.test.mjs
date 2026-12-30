import { test } from 'node:test'
import assert from 'node:assert/strict'
import { terminalAction } from '../src/hooks/useTerminal.ts'

const origin = 'https://www.jend.app'
const run = (line) => terminalAction(line, origin)

test('short and full terminal commands open the matching console screens', () => {
  for (const [tab, commands] of Object.entries({
    SEND: ['send', 'jend send', 'JEND SEND --web'],
    RECV: ['recv', 'receive', 'jend receive'],
    CONNECT: ['chat', 'connect'],
    QR: ['qr', 'phone'],
    INSTALL: ['install', 'cli'],
    SYSTEM: ['system', 'status'],
    GUIDE: ['guide'],
  })) {
    for (const command of commands) assert.equal(run(command).tab, tab)
  }
  for (const command of ['help', 'jend', 'jend --help', '?'])
    assert.match(run(command).feedback, /send/)
  assert.deepEqual(run('clear'), { command: 'clear' })
})

test('terminal hands codes off separately from the command stored in history', () => {
  for (const line of ['AbCd23', '  jend RECEIVE AbCd23  ', origin + '/receive#code=AbCd23']) {
    assert.deepEqual(run(line), { command: 'receive', tab: 'RECV', code: 'AbCd23' })
  }
  assert.deepEqual(run('recv One-two-THREE'), {
    command: 'receive',
    tab: 'RECV',
    code: 'one-two-three',
  })
  for (const line of ['chat AbCd23', 'connect AbCd23', origin + '/connect?code=AbCd23']) {
    assert.deepEqual(run(line), { command: 'chat', tab: 'CONNECT', code: 'AbCd23' })
  }
})

test('invalid commands, arguments or invites never navigate or echo private input', () => {
  for (const line of [
    'jend sendAbCd23',
    'send /tmp/AbCd23',
    'send\nAbCd23',
    'jend receive AbCd234',
    'receive https://untrusted.example/receive#code=AbCd23',
    'chat ' + origin + '/receive?code=AbCd23',
    'receive ' + origin + '/connect?code=AbCd23',
    origin + '/receive?code=AbCd23#code=AbCd23',
    'unknown AbCd23',
    'chat jend receive AbCd23',
  ]) {
    const result = run(line)
    assert.equal(result.tab, undefined)
    assert.equal(result.command, '')
    assert.ok(result.feedback)
    assert.doesNotMatch(result.feedback, /AbCd23/)
  }
})
