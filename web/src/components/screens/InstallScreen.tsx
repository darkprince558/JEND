import { ScreenHeader } from '../ui/Shared'

export function InstallScreen() {
  return <div className="flex flex-col h-full p-4 overflow-y-auto">
    <ScreenHeader title="INSTALL JEND" />
    <a className="btn-pixel text-center py-4 my-5" href="/install">Get CLI →</a>
    <a className="underline mt-5" href="/">Transfer in the browser</a>
  </div>
}
