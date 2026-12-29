// Local QR uploads can return HTTP 200 even when the receiver declines files.
// Report only what this batch's saved-file list confirms.
export function uploadIssue(response: string, expected: number): string | null {
  const unconfirmed = 'Could not confirm the upload. Check which files arrived before sending again.'
  try {
    const result = JSON.parse(response)
    if (result?.ok !== true || !Array.isArray(result.files) ||
        result.files.length > expected ||
        !result.files.every((name: unknown) => typeof name === 'string' && name.length > 0)) {
      return unconfirmed
    }
    if (result.files.length === expected) return null
    if (expected === 1) return 'The computer did not save this file. Check the approval prompt before trying again.'
    return `The computer saved ${result.files.length} of ${expected} files. Check the computer and resend only missing files.`
  } catch {
    return unconfirmed
  }
}
