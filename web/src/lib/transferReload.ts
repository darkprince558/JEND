// A one-off code cannot reconnect a closed WebRTC channel. Remember only
// which empty form to show after a reload, never an invite or its contents.
const key = 'jend.transfer.interrupted'

export function interruptedTransfer(sending: boolean) {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    if (nav?.type !== 'reload' || location.search || location.hash) return
    const kind = sessionStorage.getItem(key)
    if (sending && kind === 'text')
      return {
        textMode: true,
        message: 'Transfer interrupted. Paste your text again for a new code.',
      }
    if (sending && kind === 'files')
      return { message: 'Transfer interrupted. Choose your files again for a new code.' }
    if (!sending && kind === 'receive')
      return { message: 'Transfer interrupted. Ask the sender for a new code.' }
    if (!sending && kind === 'unsaved')
      return { message: 'Reloading cleared the unsaved item. Ask the sender for a new code.' }
  } catch {
    // Storage is optional in private or restricted browsers.
  }
}

export function rememberInterruption(kind?: 'text' | 'files' | 'receive' | 'unsaved') {
  try {
    if (kind) sessionStorage.setItem(key, kind)
    else sessionStorage.removeItem(key)
  } catch {
    // No storage access. Keep the standard unload warning.
  }
}
