import { receiveOne, saveIncoming, type Incoming } from '../../lib/incomingTransfer';
import { isWebCode, webCodeFromLink } from '../../lib/transferCode';
import React, { useState, useEffect, useRef } from 'react';
import { JendWebRTC } from '../../lib/webrtc';
import { motion } from 'motion/react';
import { ScreenHeader, ProgressBar } from '../ui/Shared';
import { CodeModeToggle, type CodeMode } from '../ui/CodeModeToggle';

export function ReceiveScreen() {
  const [mode, setMode] = useState<CodeMode>('WEB');
  const [code, setCode] = useState<string>(() => webCodeFromLink(window.location.pathname, window.location.search));
  const [cliWords, setCliWords] = useState(['', '', '']);
  const [status, setStatus] = useState<'IDLE' | 'CONNECTING' | 'CONNECTED' | 'TRANSFERRING' | 'COMPLETE' | 'ERROR'>('IDLE');
  const [progress, setProgress] = useState(0);
  const [fileInfo, setFileInfo] = useState<Incoming | null>(null);
  const [incomingName, setIncomingName] = useState('');
  const [error, setError] = useState('');
  const stopRef = useRef<(() => void) | null>(null);
  const webInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const cliInputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => () => stopRef.current?.(), []);

  const resetReceiver = () => {
    stopRef.current?.();
    stopRef.current = null;
    setStatus('IDLE');
    setFileInfo(null);
    setCode('');
    setCliWords(['', '', '']);
    setProgress(0);
  };

  const handleConnect = () => {
    const finalCode = mode === 'WEB' ? code : cliWords.join('-');
    if (mode === 'WEB' ? !isWebCode(finalCode) : !cliWords.every(Boolean)) return;
    setStatus('CONNECTING');
    try {
      const rtc = new JendWebRTC();
      stopRef.current = receiveOne(rtc, (name, percent) => {
        setIncomingName(name);
        setProgress(percent);
        setStatus('TRANSFERRING');
      }, item => {
        setFileInfo(item);
        setStatus('CONNECTED');
      }, reason => {
        setError(reason);
        setStatus('ERROR');
      });
      rtc.connectSignalingServer(finalCode, false).catch(() => rtc.onError?.('Connection failed.'));
    } catch {
      setError('This browser could not start WebRTC.');
      setStatus('ERROR');
    }
  };

  const handleWebInputChange = (index: number, value: string) => {
    const newCode = code.split('');
    if (value && !/^[a-zA-Z0-9]$/.test(value)) return;
    newCode[index] = value;
    setCode(newCode.join('').substring(0, 6));

    if (value && index < 5) {
      webInputRefs.current[index + 1]?.focus();
    }
  };

  const handleWebInputKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !code[index] && index > 0) {
      webInputRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').trim();
    if (isWebCode(pasted)) {
      setCode(pasted);
      if (pasted.length === 6) {
        webInputRefs.current[5]?.focus();
      } else {
        webInputRefs.current[pasted.length]?.focus();
      }
    }
  };

  const handleCliInputChange = (index: number, value: string) => {
    if (value.endsWith(' ') || value.endsWith('-')) {
      if (index < 2) {
        cliInputRefs.current[index + 1]?.focus();
      }
      return;
    }
    const newWords = [...cliWords];
    newWords[index] = value.replace(/[^a-zA-Z]/g, '').toLowerCase();
    setCliWords(newWords);
  };

  const handleCliInputKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !cliWords[index] && index > 0) {
      cliInputRefs.current[index - 1]?.focus();
    } else if ((e.key === ' ' || e.key === '-') && index < 2) {
      e.preventDefault();
      cliInputRefs.current[index + 1]?.focus();
    }
  };

  const handleCliPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text');
    const words = pasted.split(/[\s-]+/).filter(Boolean).slice(0, 3);
    if (words.length > 0) {
      const newWords = [...cliWords];
      words.forEach((w, i) => {
        newWords[i] = w.replace(/[^a-zA-Z]/g, '').toLowerCase();
      });
      setCliWords(newWords);
      const nextIdx = words.length < 3 ? words.length : 2;
      cliInputRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="flex flex-col h-full p-4 overflow-y-auto">
      <ScreenHeader title="RECEIVE" status={status} />

      <div className="flex-1 flex flex-col space-y-6">
        {status === 'IDLE' && (
          <motion.div 
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex flex-col items-center justify-center flex-1 space-y-8"
          >
            <CodeModeToggle mode={mode} setMode={setMode} />

            <div className="w-full max-w-md">
              {mode === 'WEB' && <p className="mb-3 text-center text-sm">Match the letter case shown by the sender.</p>}
              {mode === 'WEB' ? (
                <div className="flex justify-between space-x-2 mb-6" onPaste={handlePaste}>
                  {Array.from({ length: 6 }).map((_, i) => (
                    <input
                      key={i}
                      ref={el => { webInputRefs.current[i] = el; }}
                      type="text"
                      autoCapitalize="none" autoCorrect="off" spellCheck={false}
                      aria-label={`Case-sensitive character ${i + 1} of 6`}
                      maxLength={1}
                      value={code[i] || ''}
                      onChange={e => handleWebInputChange(i, e.target.value)}
                      onKeyDown={e => handleWebInputKeyDown(i, e)}
                      className="w-12 h-16 text-center text-3xl border-2 border-jend-fg bg-jend-bg text-jend-fg focus:bg-jend-fg/10 outline-none normal-case"
                    />
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between space-x-2 mb-6" onPaste={handleCliPaste}>
                  {cliWords.map((word, i) => (
                    <React.Fragment key={i}>
                      <input
                        ref={el => { cliInputRefs.current[i] = el; }}
                        type="text"
                        value={word}
                        onChange={e => handleCliInputChange(i, e.target.value)}
                        onKeyDown={e => handleCliInputKeyDown(i, e)}
                        placeholder="WORD"
                        className="w-full min-w-0 h-16 text-center text-xl md:text-2xl border-2 border-jend-fg bg-jend-bg text-jend-fg focus:bg-jend-fg/10 outline-none uppercase"
                      />
                      {i < 2 && <span className="text-2xl text-jend-fg">-</span>}
                    </React.Fragment>
                  ))}
                </div>
              )}

              <button 
                onClick={handleConnect}
                disabled={mode === 'WEB' ? !isWebCode(code) : !cliWords.every(Boolean)}
                className="btn-pixel w-full text-2xl py-4 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                [ CONNECT ]
              </button>

              <a className="underline" href="/qr-help">How to use your phone camera with JEND</a>
            </div>
          </motion.div>
        )}

        {status === 'CONNECTING' && (
          <div className="flex-1 flex flex-col items-center justify-center space-y-4">
            <div className="text-4xl animate-spin">|</div>
            <div className="text-xl text-glow animate-pulse">CONNECTING TO SENDER...</div>
            <button onClick={resetReceiver}>[ CANCEL ]</button>
          </div>
        )}

        {status === 'CONNECTED' && fileInfo && (
          <motion.div 
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            className="flex-1 flex flex-col items-center justify-center space-y-6"
          >
            <div className="border-2 border-jend-fg p-6 w-full max-w-md bg-jend-fg/5">
              <div className="flex items-center space-x-4 mb-4">
                <span className="text-4xl">↓</span>
                <div>
                  <h3 className="text-2xl font-bold truncate">{fileInfo.name}</h3>
                  <p className="opacity-80">{fileInfo.blob.size} bytes</p>
                </div>
              </div>
              <div className="flex flex-col space-y-3">
                <button 
                  onClick={() => { saveIncoming(fileInfo); setStatus('COMPLETE'); }}
                  className="btn-pixel w-full py-3 text-xl bg-jend-fg text-jend-bg hover:bg-jend-bg hover:text-jend-fg"
                >
                  [ ACCEPT & DOWNLOAD ]
                </button>
                <button 
                  onClick={resetReceiver}
                  className="btn-pixel w-full py-2 opacity-80"
                >
                  [ REJECT ]
                </button>
              </div>
            </div>
          </motion.div>
        )}

        {status === 'TRANSFERRING' && (
          <div className="flex-1 flex flex-col justify-center space-y-4">
            <div className="text-xl text-glow mb-2">RECEIVING: {incomingName}</div>
            <ProgressBar 
              progress={progress} 
              speed="" current={`${progress}%`} total="100%" timeRemaining=""
            />
            <button onClick={resetReceiver}>[ CANCEL ]</button>
          </div>
        )}

        {status === 'COMPLETE' && (
          <div className="flex-1 flex flex-col items-center justify-center space-y-6">
            <div className="text-4xl text-glow-strong flex items-center">
              DOWNLOAD REQUESTED <span className="ml-4">✓</span>
            </div>
            <div className="text-xl opacity-80">{fileInfo?.name}</div>
            <button 
              onClick={resetReceiver}
              className="btn-pixel mt-8"
            >
              [ RECEIVE ANOTHER ]
            </button>
          </div>
        )}
        
        {status === 'ERROR' && (
          <div className="flex-1 flex flex-col items-center justify-center space-y-6 text-red-500">
            <div className="text-4xl text-glow-strong animate-pulse">ERROR!</div>
            <div className="text-xl">{error}</div>
            <button 
              onClick={resetReceiver}
              className="btn-pixel mt-8 border-red-500 text-red-500 hover:bg-red-500 hover:text-black"
            >
              [ RETRY ]
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
