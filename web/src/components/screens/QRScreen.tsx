import { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import { cn } from '../../lib/cn';
import { ScreenHeader } from '../ui/Shared';
import { QRCodeSVG } from 'qrcode.react';

export type QRMode = 'LOCAL' | 'CLOUD';

interface InfoResponse {
  name: string;
  size: number;
  type: string;
  hash: string;
  target: string;
  version: string;
  local_url?: string;
  cloud_code?: string;
}

const formatBytes = (b: number) => {
  const unit = 1024;
  if (b < unit) return `${b} B`;
  let div = unit;
  let exp = 0;
  for (let n = b / unit; n >= unit; n /= unit) {
    div *= unit;
    exp++;
  }
  const suffixes = ["KB", "MB", "GB", "TB"];
  return `${(b / div).toFixed(1)} ${suffixes[exp]}`;
};

export function QRScreen() {
  const [mode, setMode] = useState<QRMode>('LOCAL');
  const [receiverCount, setReceiverCount] = useState(0);
  const [info, setInfo] = useState<InfoResponse | null>(null);
  const [infoStatus, setInfoStatus] = useState<'loading' | 'success' | 'error'>('loading');

  // Fetch /info once on mount
  useEffect(() => {
    fetch('./info')
      .then(r => {
         if (!r.ok) throw new Error('Not found');
         return r.json();
      })
      .then(data => {
         setInfo(data);
         setInfoStatus('success');
      })
      .catch(err => {
         console.error(err);
         setInfoStatus('error');
      });
  }, []);

  // Poll /status for receiver count
  useEffect(() => {
    if (infoStatus !== 'success') return;
    const timer = setInterval(() => {
      fetch('./status')
        .then(r => r.json())
        .then(data => {
          if (data.downloads !== undefined) {
            setReceiverCount(data.downloads);
          } else if (data.uploads !== undefined) {
            setReceiverCount(data.uploads);
          }
        })
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [infoStatus]);

  if (infoStatus === 'error') {
     return (
       <div className="flex flex-col h-full p-4 overflow-y-auto">
         <ScreenHeader title="QR TRANSFER" />
         <div className="flex-1 flex flex-col items-center justify-center space-y-6 text-center px-8">
           <div className="text-4xl">⚠️</div>
           <div className="text-xl text-glow">SHARE BY QR CODE</div>
           <p className="opacity-80 leading-relaxed text-sm">
             Use the JEND CLI on your computer. <a className="underline" href="/qr-help">See phone and computer instructions</a>.
           </p>
           <div className="p-4 border border-jend-fg/30 bg-jend-bg/50 mt-4 font-mono text-xs w-full max-w-sm">
             $ jend send {"<file>"} --qr
           </div>
         </div>
       </div>
     );
  }

  const fileInfo = { 
    name: info?.name || 'Loading...', 
    size: info?.size ? formatBytes(info.size) : '0 B' 
  };
  const localIpUrl = info?.local_url || window.location.origin;
  const cloudCode = info?.cloud_code || '';

  return (
    <div className="flex flex-col h-full p-4 overflow-y-auto">
      <ScreenHeader title="QR TRANSFER" />

      <div className="flex-1 flex flex-col items-center space-y-6">
        <div className="flex space-x-4 border-2 border-jend-fg p-1">
          <button
            onClick={() => setMode('LOCAL')}
            className={cn("px-4 py-1 uppercase transition-colors", mode === 'LOCAL' ? "bg-jend-fg text-jend-bg" : "hover:bg-jend-fg/20")}
          >
            [ LOCAL (WIFI) ]
          </button>
          {cloudCode && (
            <button
              onClick={() => setMode('CLOUD')}
              className={cn("px-4 py-1 uppercase transition-colors", mode === 'CLOUD' ? "bg-jend-fg text-jend-bg" : "hover:bg-jend-fg/20")}
            >
              [ CLOUD (WEBRTC) ]
            </button>
          )}
        </div>

        <div className="text-sm opacity-80">
          SELECTED: {fileInfo.name} ({fileInfo.size})
        </div>

        <motion.div 
          key={mode}
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="bg-jend-fg p-4 border-4 border-jend-fg"
        >
          <QRCodeSVG 
            value={mode === 'LOCAL' ? localIpUrl : `https://jend.app/receive?code=${cloudCode}`} 
            size={200} 
            bgColor="#2a3b2a" 
            fgColor="#e0e8e0" 
            level="L" 
          />
        </motion.div>

        <div className="text-center space-y-2">
          {mode === 'LOCAL' ? (
            <>
              <div className="text-xl">SCAN ON SAME WIFI NETWORK</div>
              <div 
                className="text-lg font-bold tracking-widest cursor-pointer hover:opacity-80 transition-opacity"
                onClick={() => navigator.clipboard.writeText(localIpUrl)}
                title="Click to copy"
              >
                {localIpUrl}
              </div>
            </>
          ) : (
            <>
              <div className="text-4xl font-bold tracking-widest text-glow-strong">{cloudCode}</div>
              <div className="text-lg">ENTER AT JEND.APP/PAIR</div>
            </>
          )}
        </div>

        <div className="flex items-center space-x-3 mt-4">
          <div className={cn("w-3 h-3 rounded-full", receiverCount > 0 ? "bg-green-500 animate-pulse" : "bg-jend-fg opacity-50")} />
          <span className="text-lg">{receiverCount} {receiverCount === 1 ? 'CONNECTED' : 'AWAITING'}</span>
        </div>

        <button className="btn-pixel mt-4 opacity-80 hover:opacity-100">
          [ CANCEL TRANSFER ]
        </button>

        <div className="text-xs opacity-50 max-w-sm text-center mt-auto pt-4">
          CLOUD MODE: WORKS ACROSS ANY NETWORK. LOCAL: FASTEST, SAME WIFI ONLY.
        </div>
      </div>
    </div>
  );
}
