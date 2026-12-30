/**
 * JEND WebRTC Manager
 * Handles P2P DataChannel communication and SDP signaling between browsers.
 */

import type { Route } from './transferOptions'

export interface SignalingMessage {
  type: 'offer' | 'answer' | 'candidate' | 'peer-joined'
  payload: RTCSessionDescriptionInit | RTCIceCandidateInit
}

function signalingOptions() {
  const env = import.meta.env
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
  const preview =
    typeof document !== 'undefined' &&
    window.location.protocol === 'http:' &&
    document.querySelector('meta[name="jend-local-phone"]')
  const wsUrl =
    env?.VITE_SIGNAL_URL ||
    (preview
      ? 'ws://' + window.location.host + '/ws'
      : local
        ? 'ws://127.0.0.1:8080/ws'
        : 'wss://' + window.location.host + '/api/ws')
  return { env, local, preview, wsUrl }
}

export function signalingURL() {
  return signalingOptions().wsUrl
}

export class JendWebRTC {
  private peerConnection: RTCPeerConnection
  public dataChannel: RTCDataChannel | null = null
  private signalingSocket: WebSocket | null = null
  private pendingCandidates: RTCIceCandidateInit[] = []
  private roomCode: string = ''
  public isInitiator: boolean = false
  public directOnly = false
  // A socket that never opened could not have registered a one-use invite.
  public signalingOpened = false

  // Callbacks
  public onConnectionStateChange?: (state: RTCIceConnectionState) => void
  public onMessageReceived?: (data: string | ArrayBuffer) => void
  public onError?: (err: string) => void
  public onPeerFound?: () => void
  public approvePeer?: (label: string) => Promise<boolean>
  public onApprovalPending?: (label: string) => void
  public onNegotiating?: () => void
  public onDataChannelOpen?: () => void
  public onDataChannelClose?: () => void
  public onSignalDebug?: (msg: string) => void // For printing logic to the terminal UI

  private relayRequest?: AbortController
  private closed = false
  private readonly relayOnly: boolean
  constructor(route: Route = 'auto') {
    this.relayOnly = route === 'relay' || import.meta.env?.VITE_RELAY_ONLY === 'true'
    this.directOnly = route === 'direct'
    // A relay-only build never starts with direct ICE enabled.
    this.peerConnection = new RTCPeerConnection(
      this.relayOnly
        ? {
            iceServers: [],
            iceTransportPolicy: 'relay',
          }
        : {
            iceServers: [
              { urls: 'stun:stun.l.google.com:19302' },
              { urls: 'stun:stun1.l.google.com:19302' },
            ],
          },
    )
    this.setupPeerConnection()
  }

  private setupPeerConnection() {
    this.peerConnection.oniceconnectionstatechange = () => {
      this.onConnectionStateChange?.(this.peerConnection.iceConnectionState)
      if (!this.closed && this.peerConnection.iceConnectionState === 'failed')
        this.onError?.(
          'This network may block transfers. Try a permitted network or ask your administrator.',
        )
      this.onSignalDebug?.(`ICE State Changed: ${this.peerConnection.iceConnectionState}`)
    }

    // When the remote peer creates a data channel (if we are the receiver)
    this.peerConnection.ondatachannel = (event) => {
      this.dataChannel = event.channel
      this.setupDataChannel()
    }

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignalingMessage({ type: 'candidate', payload: event.candidate })
      }
    }
  }

  private setupDataChannel() {
    if (!this.dataChannel) return
    this.dataChannel.binaryType = 'arraybuffer'

    this.dataChannel.onopen = () => {
      this.onSignalDebug?.('P2P Data Channel Opened successfully.')
      this.onDataChannelOpen?.()
    }

    this.dataChannel.onclose = () => {
      this.onSignalDebug?.('P2P Data Channel Closed.')
      this.onDataChannelClose?.()
    }

    this.dataChannel.onmessage = (event) => {
      this.onMessageReceived?.(event.data)
    }
  }

  public async connectSignalingServer(
    roomCode: string,
    isSender: boolean,
    mode?: 'transfer' | 'chat' | 'phone',
  ): Promise<void> {
    this.roomCode = mode === 'transfer' && roomCode.length === 8 ? roomCode.toUpperCase() : roomCode
    this.isInitiator = isSender

    const { env, local, preview, wsUrl } = signalingOptions()
    const endpoint =
      env?.VITE_TURN_AUTH_URL ||
      (!env?.VITE_SIGNAL_URL && !local && !preview && window.location.protocol === 'https:'
        ? '/api/turn'
        : '')
    const relayOnly = this.relayOnly
    if (this.directOnly && relayOnly)
      throw Error(
        'Direct and relay-only connections are incompatible. Check the options on both devices.',
      )
    if (!endpoint && relayOnly) throw Error('Relay unavailable.')
    if (this.closed) throw Error('Cancelled')
    return new Promise((resolve, reject) => {
      // With process-local rooms a second connection can reach another worker.
      // Retry only a pre-pair lookup miss, never a claimed or rejected invite.
      const waitForRoom =
        !!mode &&
        isSender &&
        !env?.VITE_SIGNAL_URL &&
        !local &&
        !preview &&
        window.location.protocol === 'https:'
      const until = Date.now() + 1100
      let retries = 0
      const open = () => {
        try {
          this.signalingSocket = new WebSocket(wsUrl)

          this.signalingSocket.onopen = () => {
            this.signalingOpened = true
            this.onSignalDebug?.(`Connected to Signaling Server at ${wsUrl}`)

            // Join the specific room code
            this.signalingSocket?.send(
              JSON.stringify({
                room: this.roomCode,
                type: 'join',
                ...(mode ? { mode, intent: isSender ? 'create' : 'join' } : {}),
                ...(waitForRoom ? { ready: true } : {}),
                ...(isSender && mode === 'transfer' && /^[A-Z0-9]{6}$/.test(this.roomCode)
                  ? { flexibleCase: true }
                  : {}),
                ...(this.directOnly && isSender && mode === 'transfer' ? { directOnly: true } : {}),
                payload: null,
              }),
            )

            if (!waitForRoom) resolve()
          }

          let matched = false
          let ended = false
          let waiting = false
          let offered = false
          let signals = Promise.resolve()
          this.signalingSocket.onmessage = (event) => {
            // Older signalers could send several newline-separated objects.
            signals = signals
              .then(async () => {
                for (const line of String(event.data).split('\n')) {
                  if (!line.trim()) continue
                  const message = JSON.parse(line)
                  if (this.closed || ended) return
                  if (message.type === 'room-ready') {
                    resolve()
                    continue
                  }
                  if (message.type === 'approval-pending' || message.type === 'approval-declined') {
                    if (
                      mode !== 'transfer' ||
                      isSender ||
                      !matched ||
                      offered ||
                      !/^[A-F0-9]{6}$/.test(message.payload?.label)
                    )
                      throw Error()
                    if (message.type === 'approval-declined') {
                      this.onError?.('The sender declined this request.')
                      return
                    }
                    if (waiting) throw Error()
                    waiting = true
                    this.onApprovalPending?.(message.payload.label)
                    continue
                  }
                  if (message.type === 'offer') {
                    offered = true
                    if (waiting) this.onNegotiating?.()
                  }
                  // A pending or stale invite needs no credentials. Both peers
                  // configure ICE in parallel on match, before any SDP. Older
                  // signalers may deliver an offer without a peer notification.
                  if (!matched && (message.type === 'peer-joined' || message.type === 'offer')) {
                    matched = true
                    if (
                      message.type === 'peer-joined' &&
                      message.directOnly === true &&
                      !isSender &&
                      mode === 'transfer'
                    )
                      this.directOnly = true
                    this.onPeerFound?.()
                    if (this.closed) return
                    if (isSender && this.approvePeer) {
                      if (message.type !== 'peer-joined') throw Error()
                      const label = Array.from(crypto.getRandomValues(new Uint8Array(3)), (b) =>
                        b.toString(16).padStart(2, '0'),
                      )
                        .join('')
                        .toUpperCase()
                      this.sendSignalingMessage({ type: 'approval-pending', payload: { label } })
                      const approval = await this.approvePeer(label)
                      if (this.closed || ended) return
                      if (!approval) {
                        this.sendSignalingMessage({ type: 'approval-declined', payload: { label } })
                        this.onError?.('Request declined. Get a new code to share again.')
                        return
                      }
                      this.onNegotiating?.()
                    }
                    try {
                      if (this.directOnly && relayOnly)
                        throw Error(
                          'Direct and relay-only connections are incompatible. Check the options on both devices.',
                        )
                      if (endpoint && !this.directOnly) {
                        this.relayRequest = new AbortController()
                        const config = await iceConfiguration(
                          endpoint,
                          relayOnly,
                          this.relayRequest,
                        )
                        if (this.closed || ended) return
                        applyIceConfiguration(this.peerConnection, config)
                      }
                    } catch (error) {
                      if (this.closed || ended) return
                      this.disconnect()
                      this.onError?.(error instanceof Error ? error.message : 'Relay unavailable.')
                      reject(error)
                      return
                    }
                  }
                  if (isSender && this.approvePeer && !matched) throw Error()
                  await this.handleSignalingMessage(message)
                }
              })
              .catch(() => this.onError?.('Invalid signaling response.'))
          }

          this.signalingSocket.onerror = (e) => {
            if (this.closed || this.dataChannel?.readyState === 'open') return
            this.onError?.('Cannot connect. Check your network and try again.')
            reject(e)
          }

          this.signalingSocket.onclose = (event) => {
            ended = true
            this.relayRequest?.abort()
            if (!this.closed && this.dataChannel?.readyState !== 'open') {
              if (
                !isSender &&
                !matched &&
                event.code === 4004 &&
                event.reason !== 'inactive' &&
                retries < 3 &&
                Date.now() < until
              ) {
                retries++
                open()
                return
              }
              const error =
                mode === 'phone'
                  ? 'Pairing ended. Scan a new QR code.'
                  : event.code === 4004
                    ? mode === 'chat'
                      ? 'Chat unavailable. Ask for a new invite.'
                      : 'No active transfer. Check the code or ask for a new one.'
                    : event.code === 4005
                      ? mode === 'chat'
                        ? 'This is a transfer code. Use Receive.'
                        : 'This is a chat code. Open Chat to join.'
                      : event.code === 4009
                        ? 'Code already in use. Try again.'
                        : event.code === 1008 || event.code === 1011
                          ? 'Connection refused. Check your network or try again later.'
                          : matched
                            ? 'Connection ended. Check the other device and your network.'
                            : 'Room unavailable. Check the code or create a new one.'
              this.onError?.(error)
              reject(Error(error))
            }
          }
        } catch (e) {
          if (retries) this.onError?.('Cannot connect. Check your network and try again.')
          reject(e)
        }
      }
      open()
    })
  }

  private async handleSignalingMessage(msg: SignalingMessage) {
    try {
      if (this.directOnly && msg.payload && typeof msg.payload === 'object') {
        const { candidate, sdp } = msg.payload as { candidate?: string; sdp?: string }
        if (msg.type === 'candidate' && /\btyp\s+relay\b/i.test(candidate || '')) return
        if (/^a=candidate:.*\btyp\s+relay\b/im.test(sdp || '')) {
          this.onError?.(
            'Direct and relay-only connections are incompatible. Check the options on both devices.',
          )
          return
        }
      }
      if (msg.type === 'peer-joined' && this.isInitiator) {
        this.onSignalDebug?.('Receiver joined! Creating SDP Offer...')
        const offer = await this.peerConnection.createOffer()
        await this.peerConnection.setLocalDescription(offer)
        this.sendSignalingMessage({ type: 'offer', payload: offer })
      } else if (msg.type === 'offer' && !this.isInitiator) {
        this.onSignalDebug?.('Received SDP Offer, sending Answer...')
        await this.peerConnection.setRemoteDescription(
          new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit),
        )
        for (const c of this.pendingCandidates.splice(0))
          await this.peerConnection.addIceCandidate(c)
        const answer = await this.peerConnection.createAnswer()
        await this.peerConnection.setLocalDescription(answer)
        this.sendSignalingMessage({ type: 'answer', payload: answer })
      } else if (msg.type === 'answer' && this.isInitiator) {
        this.onSignalDebug?.('Received SDP Answer, establishing connection...')
        await this.peerConnection.setRemoteDescription(
          new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit),
        )
        for (const c of this.pendingCandidates.splice(0))
          await this.peerConnection.addIceCandidate(c)
      } else if (msg.type === 'candidate' && msg.payload) {
        const candidate = new RTCIceCandidate(msg.payload as RTCIceCandidateInit)
        if (this.peerConnection.remoteDescription)
          await this.peerConnection.addIceCandidate(candidate)
        else if (this.pendingCandidates.length < 128) this.pendingCandidates.push(candidate)
      }
    } catch (err) {
      this.onError?.(`Signaling error: ${err instanceof Error ? err.message : 'Connection failed'}`)
    }
  }

  public async startAsSender(): Promise<void> {
    try {
      this.dataChannel = this.peerConnection.createDataChannel('jend-transfer', { ordered: true })
      this.setupDataChannel()
      this.onSignalDebug?.('DataChannel initialized. Waiting for receiver to join room...')
    } catch (err) {
      this.onError?.(err instanceof Error ? err.message : 'Connection failed')
    }
  }

  // Require a positive route identification before streaming large files.
  public async isDirect(): Promise<boolean> {
    return (await this.route()) === 'Direct'
  }

  public async route(): Promise<string> {
    try {
      const report = await this.peerConnection.getStats()
      const stats = Array.from(report.values())
      const selected = stats.find((row) => row.type === 'transport' && row.selectedCandidatePairId)
      const pair = selected
        ? report.get(selected.selectedCandidatePairId)
        : stats.find(
            (row) =>
              row.type === 'candidate-pair' &&
              row.state === 'succeeded' &&
              (row.selected || row.nominated),
          )
      if (!pair) return ''
      const types = [pair.localCandidateId, pair.remoteCandidateId].map(
        (id) => report.get(id)?.candidateType,
      )
      if (types.includes('relay')) return 'Relayed'
      return types.every((type) => ['host', 'srflx', 'prflx'].includes(type)) ? 'Direct' : ''
    } catch {
      return ''
    }
  }

  // Send textual or binary data across the P2P pipe
  public sendData(data: string | ArrayBuffer) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      if (typeof data === 'string') {
        this.dataChannel.send(data)
      } else {
        this.dataChannel.send(data)
      }
    } else {
      this.onError?.('Cannot send data; DataChannel is not open.')
    }
  }

  async sendFile(
    file: File,
    progress: (n: number, queued: number) => void,
    disk?: { permit(end: number): Promise<void>; queued(end: number): void },
    activity?: () => void,
    chatReceipt?: string,
  ) {
    if (!this.dataChannel) throw Error('Peer disconnected.')
    const channel = this.dataChannel
    const frameSize = 16384
    const blockSize = 32 * frameSize
    const highWater = 2 * blockSize
    const closed = () =>
      this.closed || this.dataChannel !== channel || channel.readyState !== 'open'
    if (closed()) throw Error('Peer disconnected.')

    // Resume on a low-water event and fail promptly on disconnect.
    // Recheck on a timer for browsers that miss an event during suspension.
    const waitForBuffer = () =>
      new Promise<void>((resolve, reject) => {
        const threshold = channel.bufferedAmountLowThreshold
        const deadline = Date.now() + 30000
        const timer = setInterval(check, 500)
        function check() {
          if (closed()) finish(Error('Peer disconnected.'))
          else if (channel.bufferedAmount <= blockSize) finish()
          else if (Date.now() >= deadline) finish(Error('Transfer stalled. Try again.'))
        }
        function failed() {
          finish(Error('Peer disconnected.'))
        }
        function finish(error?: Error) {
          clearInterval(timer)
          channel.removeEventListener('bufferedamountlow', check)
          channel.removeEventListener('close', failed)
          channel.removeEventListener('error', failed)
          channel.bufferedAmountLowThreshold = threshold
          if (error) reject(error)
          else resolve()
        }
        channel.bufferedAmountLowThreshold = blockSize
        channel.addEventListener('bufferedamountlow', check)
        channel.addEventListener('close', failed)
        channel.addEventListener('error', failed)
        check()
      })

    const totalChunks = Math.ceil(file.size / frameSize)
    if (!disk)
      channel.send(
        JSON.stringify({
          type: 'file-meta',
          name: file.name,
          size: file.size,
          totalChunks,
          chatReceipt,
        }),
      )
    let last = 0
    // One bounded read supplies up to 32 wire frames without copying each slice.
    for (let pos = 0; pos < file.size; pos += blockSize) {
      if (closed()) throw Error('Peer disconnected.')
      if (channel.bufferedAmount >= highWater) await waitForBuffer()
      const end = Math.min(pos + blockSize, file.size)
      if (disk) await disk.permit(end)
      if (closed()) throw Error('Peer disconnected.')
      const block = await file.slice(pos, end).arrayBuffer()
      if (block.byteLength !== end - pos) throw Error('File changed while reading.')
      for (let offset = 0; offset < block.byteLength; offset += frameSize) {
        const length = Math.min(frameSize, block.byteLength - offset)
        if (channel.bufferedAmount + length > highWater) await waitForBuffer()
        if (closed()) throw Error('Peer disconnected.')
        channel.send(new Uint8Array(block, offset, length))
        const n = Math.floor((99 * (pos + offset + length)) / file.size)
        if (n !== last) progress((last = n), pos + offset + length)
      }
      disk?.queued(end)
      activity?.()
    }
  }

  // Large sends exclude TURN candidates during negotiation. Guard against
  // subsequent ICE route changes before continuing disk transfers.
  public watchDirectRoute(lost: () => void) {
    const transport = this.peerConnection.sctp?.transport.iceTransport
    let active = true
    const check = () => {
      void this.isDirect().then((direct) => {
        if (active && !direct) lost()
      })
    }
    transport?.addEventListener('selectedcandidatepairchange', check)
    return () => {
      active = false
      transport?.removeEventListener('selectedcandidatepairchange', check)
    }
  }

  public disconnect() {
    this.closed = true
    this.relayRequest?.abort()
    this.pendingCandidates = []
    this.dataChannel?.close()
    this.peerConnection.close()
    if (this.signalingSocket) {
      this.signalingSocket.close()
    }
  }

  private sendSignalingMessage(
    msg:
      | SignalingMessage
      | { type: 'approval-pending' | 'approval-declined'; payload: { label: string } },
  ) {
    if (this.signalingSocket && this.signalingSocket.readyState === WebSocket.OPEN) {
      this.signalingSocket.send(
        JSON.stringify({
          room: this.roomCode,
          ...msg,
        }),
      )
    }
  }
}

// Accept JEND's short-lived credentials and the standard RTCIceServer format
// used by managed TURN services. Only contact advertised endpoints. A relay on
// 3478 need not listen on 443 or have a certificate for its public hostname.
function relayServers(body: unknown): RTCIceServer[] {
  if (!body || typeof body !== 'object') return []
  const input = body as Record<string, unknown>
  const entries = Array.isArray(input.iceServers)
    ? input.iceServers
    : [{ urls: input.uris, username: input.username, credential: input.password }]
  const servers: RTCIceServer[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const { urls, username, credential } = entry
    if (typeof username !== 'string' || !username || typeof credential !== 'string' || !credential)
      continue
    for (const uri of Array.isArray(urls) ? urls : [urls]) {
      if (typeof uri !== 'string') continue
      const match =
        /^(turns?):(?:[\w.-]+|\[[a-fA-F0-9:.]+\])(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/.exec(
          uri,
        )
      if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) continue
      if (match[1] === 'turns' && match[3] === 'udp') continue
      servers.push({ urls: uri, username, credential })
    }
  }
  return servers
}

export async function iceConfiguration(
  endpoint: string,
  only = false,
  controller = new AbortController(),
): Promise<RTCConfiguration> {
  const direct = [{ urls: 'stun:stun.l.google.com:19302' }]
  const timer = setTimeout(() => controller.abort(), 4500)
  try {
    const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal })
    if (!response.ok) throw Error()
    const relays = relayServers(await response.json())
    if (!relays.length) throw Error()
    return {
      iceServers: only ? relays : [...direct, ...relays],
      iceTransportPolicy: only ? 'relay' : 'all',
    }
  } catch {
    if (only) throw Error('Relay unavailable. Try again later.')
    return { iceServers: direct }
  } finally {
    clearTimeout(timer)
  }
}

// If the browser rejects a list with an unsupported TURN endpoint, retry
// individual entries without relaxing relay-only mode.
export function applyIceConfiguration(
  peer: Pick<RTCPeerConnection, 'setConfiguration'>,
  config: RTCConfiguration,
) {
  try {
    peer.setConfiguration(config)
  } catch {
    const usable: RTCIceServer[] = []
    for (const server of config.iceServers ?? []) {
      try {
        peer.setConfiguration({ ...config, iceServers: [...usable, server] })
        usable.push(server)
      } catch {
        /* Try the remaining advertised transports. */
      }
    }
    if (!usable.length && config.iceTransportPolicy === 'relay')
      throw Error('Relay unavailable. Try again later.')
  }
}
