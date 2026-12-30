import type { Invite } from './useRoom'

const key = 'jend.room-reload'
const windowMs = 30_000

// Write only as the page exits. A live room's short-lived invitation and
// server-issued peer IDs and optional rotating host token are scoped to this tab.
export function rememberRoom(
  chat: boolean,
  code: string,
  peers: string[],
  expiresAt: number,
  hostToken?: string,
) {
  const until = Math.min(expiresAt, Date.now() + windowMs)
  if (!peers.length || until <= Date.now()) return
  try {
    sessionStorage.setItem(
      key,
      JSON.stringify({ chat, code, peers, until, hostToken, path: location.pathname }),
    )
  } catch {
    // Storage may be disabled. Manual joins still work.
  }
}

export function forgetRoom() {
  try {
    sessionStorage.removeItem(key)
  } catch {
    // Storage may be disabled.
  }
}

export function readRoom(chat: boolean): Invite | undefined {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming
    if (nav?.type !== 'reload' || location.hash || location.search || nav.name !== location.href)
      return
    const data = sessionStorage.getItem(key)
    if (!data) return
    const { chat: mode, code, peers, until, hostToken, path } = JSON.parse(data)
    const remaining = until - Date.now()
    if (
      mode === chat &&
      path === location.pathname &&
      typeof code === 'string' &&
      /^[0-9a-f]{20}$/.test(code) &&
      remaining > 0 &&
      remaining <= windowMs &&
      Array.isArray(peers) &&
      peers.length > 0 &&
      peers.length <= 7 &&
      peers.every((id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id))
    ) {
      const token =
        typeof hostToken === 'string' && /^[a-f0-9]{64}$/.test(hostToken) ? hostToken : undefined
      return { code, create: !!token, resume: peers, hostToken: token }
    }
  } catch {
    // Missing, blocked or stale storage opens the lobby.
  }
}
