// The QR server writes 64 KiB chunks, but fetch can split or combine them.
// Keep at most one batch of raw chunks while assembling immutable Blob parts.
// The final Blob still represents the entire download.
const batchBytes = 1024 * 1024
const batchChunks = 256

export async function downloadBlob(
  response: Response,
  expectedSize: number,
  onProgress: (percent: number) => void,
): Promise<Blob> {
  if (!response.ok) throw new Error('HTTP ' + response.status)
  if (!response.body) throw new Error('No reader available')

  const reader = response.body.getReader()
  const parts: Blob[] = []
  const chunks: BlobPart[] = []
  let pending = 0
  let received = 0
  let progress = 0

  try {
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) {
      throw new Error('Invalid download size')
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value.byteLength) continue
      received += value.byteLength
      if (received > expectedSize) throw new Error('Download exceeds advertised size')

      chunks.push(value)
      pending += value.byteLength
      if (pending >= batchBytes || chunks.length >= batchChunks) {
        parts.push(new Blob(chunks))
        chunks.length = 0
        pending = 0
      }

      // The caller reports 100% only after EOF and successful assembly.
      const percent = Math.min(99, Math.floor(100 * received / expectedSize))
      if (percent > progress) {
        progress = percent
        onProgress(percent)
      }
    }
    if (received !== expectedSize) throw new Error('Incomplete download')
    if (parts.length === 0) return new Blob(chunks)
    if (chunks.length) parts.push(new Blob(chunks))
    return parts.length === 1 ? parts[0] : new Blob(parts)
  } catch (error) {
    await reader.cancel(error).catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}
