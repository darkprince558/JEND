// Back/forward can leave Transfer without a link click. Remember only the
// selection, never the invite query or fragment that opened the workspace.
export let transferPath = location.pathname === '/receive' ? '/receive' : '/'

export function setTransferPath(path: '/' | '/receive') {
  transferPath = path
  history.replaceState(null, '', path)
}
