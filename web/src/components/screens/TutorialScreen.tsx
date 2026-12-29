
import { ScreenHeader } from '../ui/Shared';

export function TutorialScreen() {
  return (
    <div className="flex flex-col h-full p-4 overflow-y-auto">
      <ScreenHeader title="QUICK START" />
      <div className="space-y-8 mt-4">
        <div className="border-l-4 border-jend-fg pl-6 py-2">
          <h3 className="text-2xl text-glow mb-2">1. SEND FILES</h3>
          <p className="opacity-70 leading-relaxed">
            Navigate to the <span className="text-jend-fg font-bold">SEND</span> tab. Drop your files into the dropzone or type text directly into the text area. Jend will instantly generate a unique 6-digit code or a 3-word phrase.
          </p>
        </div>
        
        <div className="border-l-4 border-jend-fg pl-6 py-2">
          <h3 className="text-2xl text-glow mb-2">2. SHARE CODE</h3>
          <p className="opacity-70 leading-relaxed">
            Share the generated code with the receiver. The code acts as a secure handshake and will expire in 10 minutes. You can also share the direct link or QR code.
          </p>
        </div>
        
        <div className="border-l-4 border-jend-fg pl-6 py-2">
          <h3 className="text-2xl text-glow mb-2">3. RECEIVE</h3>
          <p className="opacity-70 leading-relaxed">
            On the receiving device, go to the <span className="text-jend-fg font-bold">RECV</span> tab and enter the code. Jend will establish a secure, encrypted peer-to-peer connection and start the transfer immediately.
          </p>
        </div>

        <div className="border-t-2 border-jend-fg/30 pt-6 mt-6">
          <h3 className="text-xl text-glow mb-4">PRO TIPS</h3>
          <ul className="list-disc list-inside opacity-70 space-y-2 text-sm">
            <li>Use the <span className="text-jend-fg font-bold">TERMINAL</span> tab for a command-line interface experience.</li>
            <li>Multiple files are automatically zipped before transfer.</li>
            <li>Transfers are peer-to-peer; files are never stored on our servers.</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
