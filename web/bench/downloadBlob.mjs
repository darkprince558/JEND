// Run with Node 24. Each trial gets a fresh process because maxRSS is cumulative.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, createReadStream, mkdtempDisposableSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { downloadBlob } from '../src/downloadBlob.ts'

const MiB = 1024 * 1024

// Reproduce the successful QR download loop in App.tsx at 8591f58.
async function baseline(response, total, onProgress) {
  const reader = response.body.getReader()
  const chunks = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length
    onProgress(Math.round((received / total) * 100))
  }
  return new Blob(chunks)
}

async function measure(run, size, chunk, file) {
  let index = 0
  let updates = 0
  const source = file ? Readable.toWeb(createReadStream(file, { highWaterMark: chunk }), {
    strategy: { highWaterMark: 1 },
  }) : new ReadableStream({
    pull(controller) {
      if (index * chunk === size) controller.close()
      else controller.enqueue(new Uint8Array(chunk).fill(index++))
    },
  })
  const response = new Response(source, { headers: { 'content-length': String(size) } })

  const io = process.resourceUsage()
  const cpu = process.cpuUsage()
  const start = performance.now()
  const blob = await run(response, size, () => { updates++ })
  const elapsed = performance.now() - start
  const { user, system } = process.cpuUsage(cpu)
  const { maxRSS, fsRead, fsWrite } = process.resourceUsage()

  // Check every byte outside the timing and peak RSS window.
  assert.equal(blob.size, size)
  const actual = createHash('sha256')
  for await (const bytes of blob.stream()) actual.update(bytes)
  const expected = createHash('sha256')
  const scratch = new Uint8Array(chunk)
  for (let i = 0; i < size / chunk; i++) expected.update(scratch.fill(i))
  assert.equal(actual.digest('hex'), expected.digest('hex'))
  return {
    wallMs: elapsed,
    cpuMs: (user + system) / 1000,
    MiBps: size / MiB * 1000 / elapsed,
    peakMiB: maxRSS / 1024,
    updates,
    fsRead: fsRead - io.fsRead,
    fsWrite: fsWrite - io.fsWrite,
  }
}

function summarize(rows) {
  return Object.fromEntries(Object.keys(rows[0]).map(key => {
    const sorted = rows.map(row => row[key]).sort((a, b) => a - b)
    return [key, Number(sorted[Math.floor(sorted.length / 2)].toFixed(1))]
  }))
}

if (process.argv[2] === '--trial') {
  const [, , , mode, size, chunk, file] = process.argv
  const result = await measure(mode === 'baseline' ? baseline : downloadBlob, +size, +chunk, file)
  console.log(JSON.stringify(result))
} else {
  console.log(process.version, process.platform, process.arch, '5-trial medians')
  using temp = mkdtempDisposableSync(join(tmpdir(), 'jend-bench-'))
  const file = join(temp.path, 'source')
  const data = new Uint8Array(64 * 1024)
  for (let i = 0; i < 2048; i++) appendFileSync(file, data.fill(i))
  console.log('Source file allocated MiB:', statSync(file).blocks * 512 / MiB)
  for (const [sizeMiB, chunkKiB, path] of [[8, 64], [128, 64], [128, 4], [128, 64, file]]) {
    const trials = { baseline: [], batched: [] }
    for (let round = 0; round < 5; round++) {
      const modes = Object.keys(trials)
      for (const mode of round % 2 ? modes.reverse() : modes) {
        const args = [process.argv[1], '--trial', mode, sizeMiB * MiB, chunkKiB * 1024]
        if (path) args.push(path)
        trials[mode].push(JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' })))
      }
    }
    for (const [mode, rows] of Object.entries(trials)) {
      console.log(JSON.stringify({ source: path ? 'file' : 'memory', sizeMiB, chunkKiB, mode, ...summarize(rows) }))
    }
  }
}
