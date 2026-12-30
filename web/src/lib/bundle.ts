import { memoryLimit, validOffer } from './diskTransfer.ts'

export type BundleOptions = {
  neutralDates?: boolean
  zip?: boolean
  name?: string
  level?: 0 | 1 | 6 | 9
}

export const pathOf = (file: File) => file.webkitRelativePath || file.name
const keyOf = (name: string) => name.normalize('NFC').toLowerCase()
const MAX_FILES = 2000
export const MAX_BATCH = 128 * 1024 * 1024
const LIMIT_MESSAGE = 'Choose up to 2,000 files totaling 128 MiB, or use the CLI.'

function checkName(name: string) {
  if (
    !name.trim() ||
    name === '__proto__' ||
    /[\\/:*?"<>|]|[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name) ||
    Array.from(name).some((c) => c.charCodeAt(0) < 32) ||
    new TextEncoder().encode(name).length > 255
  )
    throw Error('Choose a valid file or folder name without special characters.')
}

// Check both file names and folder prefixes to prevent ambiguous extraction
// on case-insensitive filesystems. Never silently replace an existing entry.
export function validateSelection(files: File[], allowDisk = false) {
  if (!files.length) throw Error('Choose at least one file.')
  if (files.length === 1 && !files[0].webkitRelativePath) {
    if (!Number.isSafeInteger(files[0].size) || files[0].size < 0)
      throw Error('Unsupported file size. Try the JEND CLI.')
    if (allowDisk && files[0].size > memoryLimit && !validOffer(files[0]))
      throw Error('Choose a valid file name or use the JEND CLI.')
    if (!allowDisk && files[0].size > memoryLimit)
      throw Error('Choose a file under 512 MiB or use the terminal.')
    return false
  }
  if (files.length > MAX_FILES || files.reduce((n, f) => n + f.size, 0) > MAX_BATCH)
    throw Error(LIMIT_MESSAGE)
  const entries = new Set<string>()
  const folders = new Map<string, string>()
  for (const file of files) {
    const path = pathOf(file)
    if (path.length > 1024 || (!file.webkitRelativePath && path.includes('/')))
      throw Error('Choose a shorter, valid path.')
    const parts = path.split('/')
    let prefix = ''
    for (const [i, part] of parts.entries()) {
      checkName(part)
      prefix += (i ? '/' : '') + part
      const key = keyOf(prefix)
      const directory = i !== parts.length - 1
      if (entries.has(key) || (folders.has(key) && (!directory || folders.get(key) !== prefix))) {
        throw Error('“' + prefix + '” already exists. Rename one item first.')
      }
      if (directory) folders.set(key, prefix)
      else entries.add(key)
    }
  }
  return true
}

function relativeFile(file: File, path: string) {
  // Never modify the original File. Preserve the browser-selected path on
  // our new wrapper, including for entries from the drag-and-drop API.
  const copy = new File([file], path.split('/').at(-1)!, {
    type: file.type,
    lastModified: file.lastModified,
  })
  if (path.includes('/')) Object.defineProperty(copy, 'webkitRelativePath', { value: path })
  return copy
}

export function renameSelection(files: File[], path: string, name: string) {
  checkName(name)
  const next = path.slice(0, path.lastIndexOf('/') + 1) + name
  const matches = (p: string) => p === path || p.startsWith(path + '/')
  if (
    next !== path &&
    files.some(
      (file) =>
        !matches(pathOf(file)) &&
        (keyOf(pathOf(file)) === keyOf(next) || keyOf(pathOf(file)).startsWith(keyOf(next) + '/')),
    )
  )
    throw Error('That name is already used in this folder.')
  const edited = files.map((file) => {
    const previous = pathOf(file)
    return matches(previous) ? relativeFile(file, next + previous.slice(path.length)) : file
  })
  validateSelection(edited, true)
  return edited
}

export function archiveName(files: File[], options: BundleOptions) {
  const root = files[0]?.webkitRelativePath?.split('/')[0]
  const fallback =
    root &&
    files.every((f) => pathOf(f).startsWith(root + '/')) &&
    new TextEncoder().encode(root).length <= 251
      ? root
      : 'JEND-files'
  const single = files.length === 1 && !root && options.zip
  const stem = single && files[0].name.replace(/\.[^.]+$/, '')
  let suggested = fallback
  if (stem && new TextEncoder().encode(stem).length <= 251) {
    try {
      checkName(stem)
      suggested = stem
    } catch {
      // Keep the safe fallback when a source name cannot be used as a ZIP stem.
    }
  }
  const name = options.name === undefined ? suggested : options.name.trim().replace(/\.zip$/i, '')
  if (!name) throw Error('Enter a ZIP name.')
  checkName(name)
  checkName(name + '.zip')
  return name + '.zip'
}

export async function bundle(
  files: File[],
  options: BundleOptions = {},
  signal?: AbortSignal,
  allowDisk = false,
): Promise<File> {
  if (!validateSelection(files, allowDisk)) {
    if (!options.zip) return files[0]
    if (files[0].size > MAX_BATCH)
      throw Error('ZIP supports up to 128 MiB. Send the original file instead.')
    checkName(files[0].name)
  }
  const name = archiveName(files, options)
  const { Zip, ZipDeflate, ZipPassThrough } = await import('fflate')
  // Chunk input to let the browser paint and keep memory bounded even for
  // large folders. Keep the result as immutable parts rather than rejoining.
  const parts: Blob[] = []
  const zip = new Zip((error, bytes) => {
    if (error) throw error
    parts.push(new Blob([new Uint8Array(bytes)]))
  })
  const chunk = 256 * 1024
  for (const file of files) {
    const path = pathOf(file).normalize('NFC')
    // For tiny inputs the DEFLATE header can outweigh any savings.
    const entry =
      options.level === 0 || file.size < 12
        ? new ZipPassThrough(path)
        : new ZipDeflate(path, { level: options.level ?? 6 })
    // ZIP requires a DOS date. Fixed local time yields identical header bytes
    // in every time zone, independent of the original file or the send time.
    if (options.neutralDates) entry.mtime = new Date(1980, 0, 1)
    zip.add(entry)
    for (let start = 0; start < file.size || start === 0; start += chunk) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
      const end = Math.min(start + chunk, file.size)
      const data = new Uint8Array(await file.slice(start, end).arrayBuffer())
      if (data.length !== end - start) throw Error('File changed. Select it again.')
      entry.push(data, end === file.size)
    }
  }
  zip.end()
  return new File(parts, name, { type: 'application/zip' })
}

export async function droppedFiles(transfer: DataTransfer): Promise<File[]> {
  // Capture every handle before the browser clears access after the drop.
  const original = Array.from(transfer.files)
  const entries = Array.from(transfer.items)
    .filter((i) => i.kind === 'file')
    .map((i) => i.webkitGetAsEntry?.())
  if (!entries.some((entry) => entry?.isDirectory)) return original
  const files: File[] = []
  let total = 0
  async function walk(entry: FileSystemEntry, base: string) {
    checkName(entry.name)
    const path = base + entry.name
    if (path.length > 1024) throw Error('Choose a shorter folder path.')
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      )
      total += file.size
      if (files.length >= MAX_FILES || total > MAX_BATCH) throw Error(LIMIT_MESSAGE)
      files.push(relativeFile(file, path))
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        )
        if (!batch.length) break
        for (const child of batch) await walk(child, path + '/')
      }
    }
  }
  for (const entry of entries) {
    if (!entry) throw Error('Use the Folder button to select this folder.')
    await walk(entry, '')
  }
  if (!files.length) throw Error('That folder has no files.')
  validateSelection(files)
  return files
}

export function chooseFolder(action: (list: FileList) => void) {
  const input = document.createElement('input')
  input.type = 'file'
  input.webkitdirectory = true
  input.multiple = true
  input.onchange = () => {
    if (input.files?.length) action(input.files)
  }
  input.click()
}
