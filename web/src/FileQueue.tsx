import { useMemo, useRef, useState, useLayoutEffect } from 'react'
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Pencil,
  X,
} from 'lucide-react'
import { archiveName, pathOf, renameSelection, type BundleOptions } from './lib/bundle'
import './queue.css'

type Props = {
  files: File[]
  onChange: (files: File[]) => void
  options: BundleOptions
  onOptions: (options: BundleOptions) => void
}

type Row = { path: string; name: string; depth: number; count: number; bytes: number }

function fileTree(files: File[]) {
  const rows = new Map<string, Row>()
  for (const file of files) {
    const parts = pathOf(file).split('/')
    let path = ''
    parts.forEach((name, depth) => {
      path += (path ? '/' : '') + name
      const row = rows.get(path) ?? { path, name, depth, count: 0, bytes: 0 }
      row.bytes += file.size
      if (depth < parts.length - 1) row.count++
      rows.set(path, row)
    })
  }
  // A drop can interleave siblings from different directories. Keep each
  // folder and its rows together regardless of the incoming file order.
  const byParent = new Map<string, Row[]>()
  for (const row of rows.values()) {
    const parent = row.path.slice(0, Math.max(0, row.path.lastIndexOf('/')))
    const children = byParent.get(parent) ?? []
    children.push(row)
    byParent.set(parent, children)
  }
  const result: Row[] = []
  function visit(parent: string) {
    for (const row of byParent.get(parent) ?? []) {
      result.push(row)
      if (row.count) visit(row.path)
    }
  }
  visit('')
  return result
}

const size = (n: number) =>
  n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KiB'
      : (n / 1048576).toFixed(1) + ' MiB'

export function FileQueue({ files, onChange, options, onOptions }: Props) {
  const zipped = files.length > 1 || !!files[0]?.webkitRelativePath
  const archive = zipped ? archiveName(files, options) : ''
  const [folded, fold] = useState<Set<string>>(new Set())
  const [edit, setEdit] = useState<{ path: string; name: string }>()
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const tree = useMemo(() => fileTree(files), [files])
  const total = files.reduce((n, file) => n + file.size, 0)

  function rename(path: string, name: string) {
    setEdit({ path, name: path ? name : name.slice(0, -4) })
    setError('')
  }
  useLayoutEffect(() => {
    if (edit && !dialog.current?.open) {
      dialog.current?.showModal()
      dialog.current?.querySelector('input')?.select()
    }
  }, [edit])
  function save() {
    if (!edit) return
    try {
      if (edit.path) onChange(renameSelection(files, edit.path, edit.name))
      else onOptions({ ...options, name: archiveName(files, { name: edit.name }) })
      dialog.current?.close()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Choose another name.')
    }
  }
  function toggle(path: string) {
    fold((previous) => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  return (
    <div className="archive-editor">
      {zipped && (
        <>
          <div className="archive-name">
            <button
              type="button"
              aria-label="Rename ZIP"
              title="Rename ZIP"
              onClick={() => rename('', archive)}
            >
              <Archive />
              <span>{archive}</span>
              <Pencil />
            </button>
            <button type="button" className="plain" onClick={() => onChange([])}>
              Clear all
            </button>
          </div>
          <div className="archive-settings">
            <small>
              {files.length} {files.length === 1 ? 'file' : 'files'} · {size(total)}
            </small>
            <label>
              <select
                aria-label="ZIP compression"
                value={options.level ?? 6}
                onChange={(e) =>
                  onOptions({ ...options, level: Number(e.target.value) as BundleOptions['level'] })
                }
              >
                <option value="1">Fast ZIP</option>
                <option value="6">Compressed</option>
                <option value="9">Maximum</option>
                <option value="0">No compression</option>
              </select>
              <ChevronDown />
            </label>
          </div>
        </>
      )}
      <ul className="queue" aria-label="Selected files">
        {tree.map(({ name, path, depth, count, bytes }) => {
          if (folded.size && Array.from(folded).some((dir) => path.startsWith(dir + '/')))
            return null
          const expanded = !folded.has(path)
          return (
            <li key={path} style={{ paddingInlineStart: Math.min(depth, 4) * 12 }}>
              {count ? (
                <button
                  type="button"
                  className="folder-expander"
                  aria-label={(expanded ? 'Collapse ' : 'Expand ') + path}
                  aria-expanded={expanded}
                  onClick={() => toggle(path)}
                >
                  {expanded ? <ChevronDown /> : <ChevronRight />}
                  <Folder />
                </button>
              ) : (
                <FileText />
              )}
              <span title={path}>
                {name}
                <small>{count ? count + (count === 1 ? ' file' : ' files') : size(bytes)}</small>
              </span>
              <button
                type="button"
                title="Rename"
                aria-label={'Rename ' + path}
                onClick={() => rename(path, name)}
              >
                <Pencil />
              </button>
              <button
                type="button"
                title="Remove"
                aria-label={'Remove ' + path}
                onClick={() =>
                  onChange(
                    files.filter(
                      (file) => pathOf(file) !== path && !pathOf(file).startsWith(path + '/'),
                    ),
                  )
                }
              >
                <X />
              </button>
            </li>
          )
        })}
      </ul>
      <dialog ref={dialog} aria-label="Rename" onClose={() => setEdit(undefined)}>
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <label htmlFor="new-item-name">{edit?.path ? 'Rename' : 'Rename ZIP'}</label>
          <div className="rename-field">
            <input
              id="new-item-name"
              type="text"
              value={edit?.name ?? ''}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(e) => {
                setError('')
                if (edit) setEdit({ ...edit, name: e.target.value })
              }}
            />
            {!edit?.path && <small>.zip</small>}
          </div>
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!edit?.name.trim()}>
              <Check />
              Save
            </button>
          </div>
        </form>
      </dialog>
    </div>
  )
}
