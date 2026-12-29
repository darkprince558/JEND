import { useState, useEffect, useRef } from 'react'
import { JendWebRTC } from './lib/webrtc'

export interface ConnectMessage {
  id: string
  sender: 'You' | 'Peer' | 'System'
  content: string
  isFile?: boolean
  fileName?: string
  fileSize?: number
}

type State = 'connecting' | 'connected' | 'disconnected' | 'error'
const limit = 64 * 1024 * 1024
let sequence = 0
export function useWebRTCConnect(token: string, isInitiator = false, mode?: 'chat') {
  const [messages, setMessages] = useState<ConnectMessage[]>([])
  const [state, setState] = useState<State>('disconnected')
  const current = useRef<JendWebRTC | null>(null)
  const sending = useRef(false)
  const add = (entry: Omit<ConnectMessage, 'id'>) =>
    setMessages((items) => [...items, { ...entry, id: String(++sequence) }])

  useEffect(() => {
    if (!token) return
    let live = true
    let meta: { name: string; size: number; totalChunks: number } | undefined
    let parts: ArrayBuffer[] = []
    const urls: string[] = []
    let stored = 0
    let rtc: JendWebRTC
    try {
      rtc = new JendWebRTC()
    } catch {
      queueMicrotask(() => {
        if (live) {
          setState('error')
          add({ sender: 'System', content: 'This browser does not support chat.' })
        }
      })
      return () => {
        live = false
      }
    }
    current.current = rtc
    let timer: ReturnType<typeof setTimeout>
    const fail = (content: string) => {
      if (!live) return
      live = false
      clearTimeout(timer)
      setState('error')
      add({ sender: 'System', content })
      rtc.disconnect()
    }
    rtc.onError = fail
    rtc.onDataChannelOpen = () => {
      clearTimeout(timer)
      if (live) setState('connected')
    }
    if (mode)
      timer = setTimeout(
        () =>
          fail(
            isInitiator
              ? 'Invite expired. Start a new chat.'
              : 'No chat found. Ask for a new invite.',
          ),
        isInitiator ? 240000 : 15000,
      )
    rtc.onDataChannelClose = () => {
      if (live) {
        setState('disconnected')
        add({ sender: 'System', content: 'Peer disconnected.' })
      }
    }
    rtc.onMessageReceived = (data) => {
      if (!live) return
      if (typeof data === 'string') {
        try {
          const m = JSON.parse(data)
          if (m.type === 'text' && typeof m.payload === 'string') {
            add({ sender: 'Peer', content: m.payload })
            return
          }
          if (
            meta ||
            m.type !== 'file-meta' ||
            typeof m.name !== 'string' ||
            !m.name ||
            /[\\/]/.test(m.name) ||
            !Number.isSafeInteger(m.size) ||
            m.size < 0 ||
            m.totalChunks !== Math.ceil(m.size / 16384) ||
            stored + m.size > limit
          ) {
            return fail(
              'Invalid file or session limit exceeded. Start a new session for more files.',
            )
          }
          meta = m
        } catch {
          return fail('Could not read this message.')
        }
      } else {
        if (!meta || data.byteLength !== Math.min(16384, meta.size - parts.length * 16384))
          return fail('Unexpected file data.')
        parts.push(data)
      }
      if (meta && parts.length === meta.totalChunks) {
        const url = URL.createObjectURL(new Blob(parts))
        urls.push(url)
        stored += meta.size
        add({
          sender: 'Peer',
          content: url,
          isFile: true,
          fileName: meta.name,
          fileSize: meta.size,
        })
        meta = undefined
        parts = []
      }
    }
    async function join() {
      if (isInitiator) await rtc.startAsSender()
      if (live) await rtc.connectSignalingServer(token, isInitiator, mode)
    }
    queueMicrotask(() => {
      if (live) {
        setState('connecting')
        void join().catch(() => fail('Unable to join. Check your network and try again.'))
      }
    })
    return () => {
      live = false
      clearTimeout(timer)
      current.current = null
      sending.current = false
      rtc.disconnect()
      urls.forEach((url) => URL.revokeObjectURL(url))
      setMessages([])
      setState('disconnected')
    }
  }, [token, isInitiator, mode])

  function sendText(content: string) {
    if (!current.current || state !== 'connected') return
    if (new Blob([content]).size > 48000) {
      add({ sender: 'System', content: 'Send longer messages as a file.' })
      return
    }
    current.current.sendData(JSON.stringify({ type: 'text', payload: content }))
    add({ sender: 'You', content })
  }
  async function sendFile(file: File) {
    const peer = current.current
    if (!peer || state !== 'connected') return
    if (sending.current || file.size > limit) {
      add({ sender: 'System', content: 'Send one file at a time, up to 64 MB per chat.' })
      return
    }
    sending.current = true
    try {
      await peer.sendFile(file, () => {})
      if (current.current === peer)
        add({ sender: 'You', content: '', isFile: true, fileName: file.name, fileSize: file.size })
    } catch {
      if (current.current === peer) add({ sender: 'System', content: 'File transfer interrupted.' })
    } finally {
      if (current.current === peer) sending.current = false
    }
  }
  return { messages, status: state, sendText, sendFile }
}
