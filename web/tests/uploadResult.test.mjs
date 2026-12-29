// From web/ on Node 22.6+ run node --experimental-strip-types --test tests/uploadResult.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { uploadIssue } from '../src/uploadResult.ts'

test('confirms the current batch even when saved names changed', () => {
  assert.equal(uploadIssue('{"ok":true,"files":["a (1).txt"],"total_uploads":7}', 1), null)
})

test('a declined or partly saved batch does not report success', () => {
  assert.match(uploadIssue('{"ok":true,"files":[]}', 1), /did not save/)
  assert.match(uploadIssue('{"ok":true,"files":["a"],"total_uploads":2}', 2), /saved 1 of 2/)
})

test('ambiguous replies recommend checking the computer', () => {
  for (const body of ['<html>', 'null', '{}', '{"ok":false,"files":["a"]}',
    '{"ok":true,"files":[null]}', '{"ok":true,"files":["a","b"]}']) {
    assert.match(uploadIssue(body, 1), /Could not confirm/)
  }
})
