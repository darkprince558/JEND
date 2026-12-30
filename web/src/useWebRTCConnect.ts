import { useState, useEffect, useRef } from 'react'
import { JendWebRTC } from './lib/webrtc'
import { validOffer } from './lib/diskTransfer'

export interface ConnectMessage {
  id: string
  sender: 'You' | 'Peer' | 'System'
  content: string
  isFile?: boolean
  fileName?: string
  fileSize?: number
  delivery?: 'Sent' | 'Sending' | 'Received' | 'Unconfirmed' | 'Interrupted'
}

type State = 'starting' | 'connecting' | 'pairing' | 'connected' | 'disconnected' | 'error'
type Outbox = {
  sendText: (content: string) => boolean
  sendFile: (file: File) => Promise<void>
}
// Compatibility only for /c/ links from legacy CLI builds. Their receiver
// buffers the entire payload. Chat and Tunnel use the streaming Pipe instead.
const limit = 64 * 1024 * 1024
const maxItems = 1024
const maxText = 48000
const receiptPattern = /^[0-9a-f]{32}$/
function receiptID() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}
function safeFile(name: string, size: number) {
  // The disk validator requires nonempty files, but chat also supports empty attachments.
  return validOffer({ name, size: size === 0 ? 1 : size })
}

export function useWebRTCConnect(token: string, isInitiator = false, mode?: 'chat') {
  const [sendingFile, setSendingFile] = useState(false)
  const [messages, setMessages] = useState<ConnectMessage[]>([])
  const [state, setState] = useState<State>('starting')
  const outbox = useRef<Outbox | null>(null)
  useEffect(() => {
    if (!token) return
    let live = true
    let sending = false
    let meta: { name: string; size: number; totalChunks: number; chatReceipt?: string } | undefined
    let parts: ArrayBuffer[] = []
    const urls: string[] = []
    const pending = new Map<string, { size: number; timer: ReturnType<typeof setTimeout> }>()
    let stored = 0,
      sent = 0,
      inbound = 0,
      outbound = 0,
      next = 0
    const add = (entry: Omit<ConnectMessage, 'id'>, id = String(++next)) => {
      setMessages((items) => [...items, { ...entry, id }])
    }
    const mark = (id: string, delivery: ConnectMessage['delivery']) => {
      clearTimeout(pending.get(id)?.timer)
      if (delivery !== 'Unconfirmed') pending.delete(id)
      setMessages((items) => items.map((item) => (item.id === id ? { ...item, delivery } : item)))
    }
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
    let timer: ReturnType<typeof setTimeout>
    let incomingTimer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      live = false
      clearTimeout(timer)
      clearTimeout(incomingTimer)
      for (const { timer } of pending.values()) clearTimeout(timer)
      pending.clear()
      outbox.current = null
      meta = undefined
      parts = []
      rtc.disconnect()
    }
    const end = (content: string, status: State = 'error') => {
      if (!live) return
      stop()
      setMessages((items) =>
        items.map((item) =>
          item.delivery === 'Sending' || item.delivery === 'Sent'
            ? { ...item, delivery: 'Unconfirmed' }
            : item,
        ),
      )
      setState(status)
      add({ sender: 'System', content })
    }
    rtc.onError = (reason) => end(reason)
    rtc.onPeerFound = () => {
      if (!live) return
      clearTimeout(timer)
      setState('pairing')
      timer = setTimeout(() => end('Could not connect. Check both networks and try again.'), 20000)
    }
    rtc.onDataChannelOpen = () => {
      clearTimeout(timer)
      if (live) setState('connected')
    }
    if (mode)
      timer = setTimeout(
        () =>
          end(
            isInitiator
              ? 'Invite expired. Start a new chat.'
              : 'No chat found. Ask for a new invite.',
          ),
        isInitiator ? 240000 : 15000,
      )
    rtc.onDataChannelClose = () => end('Peer disconnected.', 'disconnected')
    rtc.onMessageReceived = (data) => {
      if (!live) return
      try {
        if (typeof data === 'string') {
          if (data.length > 6 * maxText + 256) return end('Message too large.')
          const m = JSON.parse(data)
          if (mode && m.type === 'chat-received') {
            const match = pending.get(m.id)
            if (!match || match.size !== m.size) return end('Invalid file confirmation.')
            mark(m.id, 'Received')
            return
          }
          if (++inbound > maxItems) return end('Chat full. Start a new session.')
          if (m.type === 'text' && typeof m.payload === 'string') {
            if (new Blob([m.payload]).size > maxText) return end('Message too large.')
            add({ sender: 'Peer', content: m.payload })
            return
          }
          if (
            meta ||
            m.type !== 'file-meta' ||
            !safeFile(m.name, m.size) ||
            m.totalChunks !== Math.ceil(m.size / 16384) ||
            stored + m.size > limit ||
            (m.chatReceipt !== undefined &&
              (typeof m.chatReceipt !== 'string' || !receiptPattern.test(m.chatReceipt)))
          ) {
            return end(
              'Invalid file or session limit exceeded. Start a new session for more files.',
            )
          }
          meta = m
        } else {
          if (
            !meta ||
            !(data instanceof ArrayBuffer) ||
            data.byteLength !== Math.min(16384, meta.size - parts.length * 16384)
          )
            return end('Unexpected file data.')
          parts.push(data)
        }
        if (!meta) return
        clearTimeout(incomingTimer)
        if (parts.length !== meta.totalChunks) {
          incomingTimer = setTimeout(() => end('File transfer stalled. Start a new chat.'), 120000)
          return
        }
        const blob = new Blob(parts)
        if (blob.size !== meta.size) return end('Incomplete file.')
        const url = URL.createObjectURL(blob)
        urls.push(url)
        stored += meta.size
        add({
          sender: 'Peer',
          content: url,
          isFile: true,
          fileName: meta.name,
          fileSize: meta.size,
        })
        // Only acknowledge complete in-memory receipt when the sender opted in.
        // Older chats and CLI sessions do not understand acknowledgement frames.
        if (mode && meta.chatReceipt)
          rtc.sendData(
            JSON.stringify({ type: 'chat-received', id: meta.chatReceipt, size: meta.size }),
          )
        meta = undefined
        parts = []
      } catch {
        end('Could not read this message.')
      }
    }
    outbox.current = {
      sendText(content) {
        if (
          !live ||
          !content.trim() ||
          content.length > maxText ||
          new Blob([content]).size > maxText
        )
          return false
        const frame = JSON.stringify({ type: 'text', payload: content })
        // JSON escaping can expand a pasted message past a peer's 64 KiB frame limit.
        if (new Blob([frame]).size > 64000) return false
        if (++outbound > maxItems) {
          end('Chat full. Start a new session.')
          return false
        }
        try {
          rtc.sendData(frame)
          if (!live) return false
          add({ sender: 'You', content })
          return true
        } catch {
          end('Message failed. Check your connection.')
          return false
        }
      },
      async sendFile(file) {
        if (!live) return
        if (++outbound > maxItems) return end('Chat full. Start a new session.')
        if (sending) {
          add({ sender: 'System', content: 'Wait for this file to finish sending.' })
          return
        }
        if (!safeFile(file.name, file.size)) {
          add({ sender: 'System', content: 'Rename this file before sharing.' })
          return
        }
        if (sent + file.size > limit) {
          add({
            sender: 'System',
            content: 'Legacy QR sessions hold 64 MiB. Use a new Chat or Tunnel room for larger transfers.',
          })
          return
        }
        sending = true
        setSendingFile(true)
        const id = receiptID()
        add(
          {
            sender: 'You',
            content: '',
            isFile: true,
            fileName: file.name,
            fileSize: file.size,
            delivery: 'Sending',
          },
          id,
        )
        try {
          await rtc.sendFile(file, () => {}, undefined, undefined, mode ? id : undefined)
          if (!live) return
          sent += file.size
          mark(id, 'Sent')
          if (mode)
            pending.set(id, {
              size: file.size,
              timer: setTimeout(() => mark(id, 'Unconfirmed'), 120000),
            })
        } catch {
          if (live) {
            mark(id, 'Interrupted')
            end('File transfer interrupted. Start a new chat.')
          }
        } finally {
          sending = false
          if (live) setSendingFile(false)
        }
      },
    }
    async function join() {
      if (isInitiator) await rtc.startAsSender()
      if (live) await rtc.connectSignalingServer(token, isInitiator, mode)
      if (live) setState((state) => (state === 'starting' ? 'connecting' : state))
    }
    queueMicrotask(() => {
      if (live) void join().catch(() => end('Unable to join. Check your network and try again.'))
    })
    return () => {
      stop()
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [token, isInitiator, mode])

  return {
    messages,
    sending: sendingFile,
    status: state,
    sendText: (content: string) => state === 'connected' && !!outbox.current?.sendText(content),
    sendFile: (file: File) => (state === 'connected' ? outbox.current?.sendFile(file) : undefined),
  }
}
