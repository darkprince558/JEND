import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import {
  archiveName,
  bundle,
  droppedFiles,
  pathOf,
  renameSelection,
  validateSelection,
} from '../src/lib/bundle.ts'

function upload(path, content = '') {
  const file = new File([content], path.split('/').at(-1))
  if (path.includes('/')) Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}
test('zip name and entry edits preserve paths, original files, large chunks and empty entries', async () => {
  const data = 'A short paragraph repeated. '.repeat(54000)
  const files = [upload('Photos/Notes/東京.txt', data), upload('Photos/empty')]
  const folder = renameSelection(files, 'Photos', 'Class')
  const renamed = renameSelection(folder, 'Class/Notes/東京.txt', 'Lecture.txt')
  assert.equal(archiveName(renamed, {}), 'Class.zip')
  assert.equal(pathOf(files[0]), 'Photos/Notes/東京.txt')
  const packed = await bundle(renamed, { name: 'Lecture notes.zip' })
  const stored = await bundle(renamed, { level: 0 })
  assert.equal(packed.name, 'Lecture notes.zip')
  assert.ok(packed.size < stored.size / 5)
  for (const item of [packed, stored]) {
    const contents = unzipSync(new Uint8Array(await item.arrayBuffer()))
    assert.deepEqual(Object.keys(contents), ['Class/Notes/Lecture.txt', 'Class/empty'])
    assert.equal(contents['Class/empty'].length, 0)
    assert.equal(new TextDecoder().decode(contents['Class/Notes/Lecture.txt']), data)
  }
})
test('unsafe or conflicting paths fail before compression and never alter the selection', () => {
  const files = [upload('One/a'), upload('Two/b')]
  assert.throws(() => renameSelection(files, 'One', 'TWO'))
  for (const value of ['../other', 'bad:name', 'NUL', '/absolute', '..', '', 'a\\b', '\0']) {
    assert.throws(() => renameSelection(files, 'One/a', value))
    assert.throws(() => archiveName(files, { name: value }))
  }
  for (const paths of [
    ['a', 'a/b'],
    ['root/a', 'ROOT/B'],
    ['q/../xyz'],
    ['q//a'],
    ['é', 'e\u0301'],
    ['Photos/A', 'Photos/a'],
  ]) {
    assert.throws(() => validateSelection(paths.map((p) => upload(p))))
  }
  assert.deepEqual(files.map(pathOf), ['One/a', 'Two/b'])
})
test('renamed single-file selections remain unarchived', async () => {
  const original = upload('raw.jpg', 'payload')
  const named = await bundle(renameSelection([original], 'raw.jpg', 'phone.jpg'))
  assert.equal(named.name, 'phone.jpg')
  assert.equal(await named.text(), 'payload')
  assert.equal(original.name, 'raw.jpg')
})
test('folder drag handles multiple directory batches and nested files', async () => {
  const file = (name) => ({ name, isFile: true, file: (done) => done(upload(name, name)) })
  const dir = (name, ...batches) => ({
    name,
    isDirectory: true,
    createReader: () => ({ readEntries: (done) => done(batches.shift() ?? []) }),
  })
  const folder = dir('Folder', [file('a')], [dir('inner', [file('b')])])
  const files = await droppedFiles({
    files: [],
    items: [{ kind: 'file', webkitGetAsEntry: () => folder }],
  })
  assert.deepEqual(files.map(pathOf), ['Folder/a', 'Folder/inner/b'])
  assert.equal(await files[1].text(), 'b')
})
