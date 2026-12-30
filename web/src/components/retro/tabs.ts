export const labels = {
  TERMINAL: 'Terminal',
  SEND: 'Send',
  RECV: 'Receive',
  QR: 'Phone',
  CONNECT: 'Chat',
  INSTALL: 'Install',
  GUIDE: 'Guide',
  SYSTEM: 'System',
} as const
export type Tab = keyof typeof labels
export const tabs = Object.keys(labels) as Tab[]
