import { ScreenHeader } from '../ui/Shared'

export function InstallScreen() {
  return <div className="flex flex-col h-full p-4 overflow-y-auto">
    <ScreenHeader title="INSTALL JEND" />
    <h2 className="text-2xl mt-6 mb-3">Use JEND in your terminal</h2>
    <p>Choose the archive for your operating system and processor. Verify it against checksums.txt from the same release before installing.</p>
    <a className="btn-pixel text-center py-4 my-5" href="https://github.com/darkprince558/JEND/releases" rel="noreferrer" target="_blank">View downloads ↗</a>
    <a className="underline" href="https://github.com/darkprince558/JEND#installation" rel="noreferrer" target="_blank">Installation instructions ↗</a>
    <a className="underline mt-5" href="/">Transfer in the browser instead</a>
  </div>
}
