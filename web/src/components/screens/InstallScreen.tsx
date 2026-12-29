
import { ScreenHeader } from '../ui/Shared';

export function InstallScreen() {
  return (
    <div className="flex flex-col h-full p-4 overflow-y-auto">
      <ScreenHeader title="INSTALL JEND" />
      <div className="space-y-8 mt-4">
        <div className="border-2 border-jend-fg p-4 bg-jend-fg/5">
          <h2 className="text-xl md:text-2xl text-glow mb-4">QUICK INSTALL (CLI)</h2>
          <p className="opacity-70 mb-2 text-sm">Run this command in your terminal to install the Jend CLI globally:</p>
          <div className="bg-jend-bg border border-jend-fg p-3 font-mono text-sm md:text-base overflow-x-auto whitespace-nowrap">
            curl -sSL https://jend.app/install.sh | bash
          </div>
        </div>
        
        <div className="space-y-4">
          <h2 className="text-xl md:text-2xl text-glow mb-4">DOWNLOAD BINARIES</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button className="btn-pixel w-full py-4 flex flex-col items-center justify-center space-y-2">
              <span className="text-lg">[ WINDOWS ]</span>
              <span className="text-xs opacity-70">.exe (64-bit)</span>
            </button>
            <button className="btn-pixel w-full py-4 flex flex-col items-center justify-center space-y-2">
              <span className="text-lg">[ MACOS ]</span>
              <span className="text-xs opacity-70">.dmg (Apple Silicon / Intel)</span>
            </button>
            <button className="btn-pixel w-full py-4 flex flex-col items-center justify-center space-y-2">
              <span className="text-lg">[ LINUX ]</span>
              <span className="text-xs opacity-70">AppImage (x86_64)</span>
            </button>
          </div>
        </div>

        <div className="border-t-2 border-jend-fg/30 pt-6 mt-6">
          <h3 className="text-lg text-glow mb-2">SYSTEM REQUIREMENTS</h3>
          <ul className="list-disc list-inside opacity-70 space-y-1 text-sm">
            <li>Windows 10 or later</li>
            <li>macOS 11.0 or later</li>
            <li>Any modern Linux distribution</li>
            <li>Internet connection for peer discovery</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
