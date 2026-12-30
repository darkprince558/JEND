import { applyIceConfiguration, iceConfiguration } from './webrtc.ts'

export function roomEndpoints() {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  const signal =
    import.meta.env.VITE_TUNNEL_URL ||
    (local ? 'ws://127.0.0.1:8789/api/ws' : 'wss://' + location.host + '/api/ws')
  const turn =
    import.meta.env.VITE_TURN_AUTH_URL ||
    (local || import.meta.env.VITE_TUNNEL_URL ? '' : '/api/turn')
  return { turn, signal }
}

// Room signaling sends a single SDP. Keep a short window for alternatives
// once a relay is ready, without waiting on unreachable UDP/TCP endpoints.
export async function gatherRelay(pc: RTCPeerConnection, offer: boolean, signal: AbortSignal) {
  await pc.setLocalDescription(offer ? await pc.createOffer() : await pc.createAnswer())
  await new Promise<void>((resolve) => {
    let grace: ReturnType<typeof setTimeout> | undefined
    const deadline = setTimeout(finish, 7000)
    function finish() {
      clearTimeout(deadline)
      clearTimeout(grace)
      pc.removeEventListener('icegatheringstatechange', check)
      pc.removeEventListener('icecandidate', check)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    function check() {
      if (signal.aborted || pc.iceGatheringState === 'complete') return finish()
      if (!grace && /(?:^|\n)a=candidate:.* typ relay\b/.test(pc.localDescription?.sdp || ''))
        grace = setTimeout(finish, 400)
    }
    signal.addEventListener('abort', finish, { once: true })
    pc.addEventListener('icecandidate', check)
    pc.addEventListener('icegatheringstatechange', check)
    check()
  })
  return signal.aborted ? '' : pc.localDescription?.sdp || ''
}

export type RelayResult = 'available' | 'unreachable' | 'unavailable'

// Allocate a relay on demand. No signaling, peer, media or user data.
export async function probeRelay(
  endpoint: string,
  controller: AbortController,
): Promise<RelayResult> {
  const { signal } = controller
  let pc: RTCPeerConnection | undefined
  try {
    const config = await iceConfiguration(endpoint, true, controller)
    if (signal.aborted) return 'unavailable'
    pc = new RTCPeerConnection({ iceServers: [], iceTransportPolicy: 'relay' })
    applyIceConfiguration(pc, config)
    pc.createDataChannel('check')
    const sdp = await gatherRelay(pc, true, signal)
    return /(?:^|\n)a=candidate:.* typ relay\b/.test(sdp) ? 'available' : 'unreachable'
  } catch {
    return 'unavailable'
  } finally {
    pc?.close()
  }
}
