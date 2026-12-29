// Preserve folder paths. Never include ambiguous entries that a recipient's
// extractor might interpret as an absolute path or a parent directory.
export async function bundle(files: File[]): Promise<File> {
  if (!files.length) throw Error('Choose at least one file.')
  if (files.length === 1 && !files[0].webkitRelativePath) {
    if (files[0].size > 512 * 1024 * 1024)
      throw Error('Choose a file under 512 MiB or use the terminal.')
    return files[0]
  }
  if (files.length > 2000 || files.reduce((n, f) => n + f.size, 0) > 128 * 1024 * 1024)
    throw Error('Choose up to 2,000 files totaling 128 MiB, or use the CLI.')
  const entries: Record<string, Uint8Array> = Object.create(null)
  const seen = new Set<string>()
  const { zipSync } = await import('fflate')
  for (const file of files) {
    const path = (file.webkitRelativePath || file.name).normalize('NFC')
    const key = path.toLowerCase()
    if (
      path.length > 1024 ||
      path
        .split('/')
        .some((p) => !p || p === '.' || p === '..' || p === '__proto__' || /[\\:]/.test(p)) ||
      seen.has(key)
    ) {
      throw Error('Choose distinct file names without unsafe paths.')
    }
    seen.add(key)
    entries[path] = new Uint8Array(await file.arrayBuffer())
  }
  return new File([new Uint8Array(zipSync(entries, { level: 0 }))], 'JEND-files.zip', {
    type: 'application/zip',
  })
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
