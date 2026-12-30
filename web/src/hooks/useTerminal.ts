import { useState } from 'react'
import { roomInput } from '../lib/transferCode.ts'
import type { Tab } from '../components/retro/tabs'

export type Navigate = (tab: Tab, code?: string) => void

type TerminalAction =
  | { tab: Tab; code?: string; command: string }
  | { command: string; feedback: string }
  | { command: 'clear' }

const help = [
  'send         Files or text',
  'receive CODE Get a file',
  'chat [CODE]  Start or join',
  'qr           Pair a phone',
  'install      Get the CLI',
  'guide        Quick start',
  'system       About JEND',
  'clear        Clear history',
  'exit         JEND home',
].join('\n')

const unknown = { command: '', feedback: 'Unknown command. Type help for commands.' }

// Keep parsing separate from navigation. Never put a pasted code, path,
// message or URL in command history, and never open a link from user input.
export function terminalAction(line: string, origin: string): TerminalAction {
  const input = line.trim()
  if (!input || /[\r\n]/.test(input)) return unknown
  const prefixed = /^jend(?:\s|$)/i.test(input)
  const command = prefixed ? input.replace(/^jend\s*/i, '') : input
  const first = command.split(/\s/, 1)[0]
  const verb = first.toLowerCase()
  const argument = command.slice(first.length).trim()
  if (['receive', 'recv', 'chat', 'connect'].includes(verb)) {
    const chat = verb === 'chat' || verb === 'connect'
    const tab = chat ? 'CONNECT' : 'RECV'
    const name = chat ? 'chat' : 'receive'
    if (!argument) return { tab, command: name }
    const code = !/\s/.test(argument) && roomInput(argument, chat ? '/connect' : '/receive', origin)
    if (code) return { tab, command: name, code }
    return {
      command: '',
      feedback: chat
        ? 'Enter a chat code or JEND chat link.'
        : 'Enter a transfer code or JEND transfer link.',
    }
  }
  if (verb === 'send') {
    if (argument && argument !== '--web')
      return { command: '', feedback: 'Type send, then choose files or text in the browser.' }
    return { tab: 'SEND', command: 'send' }
  }
  if (argument) return unknown
  switch (verb) {
    case '':
    case '?':
    case '-h':
    case '--help':
    case 'help':
      return { command: 'help', feedback: help }
    case 'clear':
    case 'cls':
      return { command: 'clear' }
    case 'qr':
    case 'phone':
      return { command: 'qr', tab: 'QR' }
    case 'guide':
      return { command: 'guide', tab: 'GUIDE' }
    case 'cli':
    case 'install':
      return { command: 'install', tab: 'INSTALL' }
    case 'status':
    case 'system':
      return { command: 'system', tab: 'SYSTEM' }
    case 'exit':
    case 'quit':
      return { command: 'exit', feedback: 'Leave the console?' }
  }
  if (!prefixed) {
    const receive = roomInput(input, '/receive', origin)
    if (receive) return { command: 'receive', tab: 'RECV', code: receive }
    const chat = roomInput(input, '/connect', origin)
    if (chat) return { command: 'chat', tab: 'CONNECT', code: chat }
  }
  return unknown
}

type Entry = { command: string; feedback?: string }

export function useTerminal(onNavigate: Navigate) {
  const [history, setHistory] = useState<Entry[]>([])
  const [command, setCommand] = useState('')
  const [cursor, setCursor] = useState<number>()
  const [draft, setDraft] = useState('')

  function edit(value: string) {
    setCommand(value)
    setCursor(undefined)
    setDraft('')
  }

  function recall(direction: -1 | 1) {
    if (cursor === undefined && direction === 1) return
    const entries = history.filter((entry) => entry.command)
    if (!entries.length) return
    if (cursor === undefined) setDraft(command)
    const index = Math.max(0, (cursor ?? entries.length) + direction)
    if (index === entries.length) return edit(draft)
    setCursor(index)
    setCommand(entries[index].command)
  }

  function execute(value: string) {
    if (!value.trim()) return
    const action = terminalAction(value, location.origin)
    edit('')
    if (action.command === 'clear') return setHistory([])
    const entry = {
      command: action.command,
      feedback: 'feedback' in action ? action.feedback : undefined,
    }
    setHistory((items) => [...items.slice(-39), entry])
    if ('tab' in action) onNavigate(action.tab, action.code)
  }

  return { command, edit, execute, history, recall }
}
