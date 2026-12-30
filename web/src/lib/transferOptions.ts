import { fileSize, memoryLimit } from './diskTransfer.ts'

export type Route = 'auto' | 'direct' | 'relay'
export type Policy = {
  route: Route
  timeout: number
  limit: string
  expires: number
  shares: number
  codeStyle: 'standard' | 'words' | 'secure'
  requireApproval: boolean
  accept: 'all' | 'files' | 'text'
  preview: boolean
}

export const defaults: Policy = {
  route: 'auto',
  timeout: 15,
  limit: '',
  expires: 240,
  shares: 1,
  codeStyle: 'standard',
  requireApproval: false,
  accept: 'all',
  preview: true,
}

export function byteLimit(value: string) {
  if (!value) return Infinity
  const bytes = Math.floor(Number(value) * 1024 * 1024)
  if (!Number.isSafeInteger(bytes) || bytes <= 0)
    throw Error('Enter a positive size in MiB or leave the limit blank.')
  return bytes
}

export function checkOutput(size: number, policy: Policy) {
  if (size > byteLimit(policy.limit))
    throw Error(
      'This transfer is ' +
        fileSize(size) +
        '. Increase your ' +
        policy.limit +
        ' MiB limit or send less.',
    )
  if (size > memoryLimit && policy.route === 'relay')
    throw Error(
      'Files over 512 MiB require a direct connection. Choose a smaller file or change the route.',
    )
}

export function checkInput(size: number, text: boolean, policy: Policy) {
  if (text && policy.accept === 'files') return 'Text blocked. Receive is set to files only.'
  if (!text && policy.accept === 'text') return 'File blocked. Receive is set to text only.'
  if (size > byteLimit(policy.limit))
    return 'Blocked ' + fileSize(size) + '. Your receive limit is ' + policy.limit + ' MiB.'
}
