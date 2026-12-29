import { makeWebCode, makeWordRoom } from '../../lib/transferCode';
import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import { cn, ScreenHeader, ProgressBar } from '../ui/Shared';
import { CodeModeToggle, type CodeMode } from '../ui/CodeModeToggle';
import { QRCodeSVG } from 'qrcode.react';
import { JendWebRTC } from '../../lib/webrtc';

export function SendScreen() {
  const [files, setFiles] = useState<File[]>([]);
  const [textInput, setTextInput] = useState('');
  const [textPayload, setTextPayload] = useState<string | null>(null);
  const [showFileInfo, setShowFileInfo] = useState(false);
  const [selectionError, setSelectionError] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [mode, setMode] = useState<CodeMode>('WEB');
  const [code, setCode] = useState<string | null>(null);
  const [timeLeft, setTimeLeft] = useState(600); // 10 mins
  const [status, setStatus] = useState<'IDLE' | 'CONNECTING' | 'TRANSFERRING' | 'COMPLETE' | 'ERROR'>('IDLE');
  const [progress, setProgress] = useState(0);
  const [routeBase, setRouteBase] = useState('');
  const webrtcRef = useRef<JendWebRTC | null>(null);

  // Read URL on mount
  useEffect(() => {
    const path = window.location.pathname;
    if (path.startsWith('/u/')) {
      const parts = path.split('/');
      const base = `/${parts[1]}/${parts[2]}`;
      setRouteBase(base);
      setCode(parts[2]);
    }
  }, []);

  // Real code generation
  useEffect(() => {
    if ((files.length > 0 || textPayload) && !code) {
      if (mode === 'WEB') {
        setCode(makeWebCode());
      } else {
        setCode(makeWordRoom());
      }
    }
  }, [files, textPayload, mode, code]);

  // Simulate countdown
  useEffect(() => {
    if (code && timeLeft > 0 && status !== 'COMPLETE') {
      const timer = setInterval(() => setTimeLeft(t => t - 1), 1000);
      return () => clearInterval(timer);
    }
  }, [code, timeLeft, status]);

  // Perform transfer
  useEffect(() => {
    if (!code) return;

    if (routeBase) {
      // ACTUAL LOCAL TRANSFER LOGIC
      if (status === 'IDLE') {
        const timer = setTimeout(() => setStatus('CONNECTING'), 500);
        return () => clearTimeout(timer);
      }
      if (status === 'CONNECTING') {
        const timer = setTimeout(() => setStatus('TRANSFERRING'), 500);
        return () => clearTimeout(timer);
      }
      if (status === 'TRANSFERRING' && progress === 0) {
        if (files.length > 0) {
          const formData = new FormData();
          files.forEach(file => formData.append('files', file));
          const xhr = new XMLHttpRequest();
          xhr.open('POST', `${routeBase}/upload`, true);
          xhr.upload.addEventListener('progress', (e) => {
            if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100));
          });
          xhr.onload = () => {
            if (xhr.status === 200) setStatus('COMPLETE');
            else setStatus('ERROR');
          };
          xhr.onerror = () => setStatus('ERROR');
          xhr.send(formData);
        } else if (textPayload) {
          setProgress(100);
          fetch(`${routeBase}/upload-text`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: textPayload })
          }).then(res => setStatus(res.ok ? 'COMPLETE' : 'ERROR'))
            .catch(() => setStatus('ERROR'));
        }
      }
    } else {
      // PURE WEB P2P LOGIC VIA WEBRTC
      if (!webrtcRef.current && status === 'IDLE') {
        setStatus('CONNECTING');
        const rtc = new JendWebRTC();
        webrtcRef.current = rtc;
        
        rtc.onSignalDebug = console.log;
        rtc.onError = (err) => { console.error(err); setStatus('ERROR'); };
        
        rtc.onDataChannelOpen = async () => {
          setStatus('TRANSFERRING');
          const CHUNK_SIZE = 16384;
          
          if (files.length > 0) {
            const fileToSend = files[0];
            const totalChunks = Math.ceil(fileToSend.size / CHUNK_SIZE);
            
            rtc.sendData(JSON.stringify({ 
              type: 'file-meta', 
              name: fileToSend.name, 
              size: fileToSend.size, 
              totalChunks 
            }));

            for (let i = 0; i < totalChunks; i++) {
              const start = i * CHUNK_SIZE;
              const end = Math.min(start + CHUNK_SIZE, fileToSend.size);
              const chunk = fileToSend.slice(start, end);
              const buffer = await chunk.arrayBuffer();
              rtc.sendData(buffer);
              setProgress(Math.round(((i + 1) / totalChunks) * 100));
            }
            setStatus('COMPLETE');
          } else if (textPayload) {
            rtc.sendData(JSON.stringify({ type: 'text', payload: textPayload }));
            setProgress(100);
            setStatus('COMPLETE');
          }
        };

        rtc.connectSignalingServer(code, true).then(() => {
          rtc.startAsSender();
        }).catch(err => {
          console.error(err);
          setStatus('ERROR');
        });
      }
    }
  }, [code, status, routeBase, files, textPayload, progress]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };
  const canSend = (items: FileList) => {
    if (!routeBase && items.length > 1) {
      setSelectionError('Choose one file or create a ZIP first. No files were sent.');
      return false;
    }
    setSelectionError('');
    return true;
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      if (!canSend(e.dataTransfer.files)) return;
      setFiles(Array.from(e.dataTransfer.files));
      setTextPayload(null);
      setCode(null);
      setStatus('IDLE');
      setProgress(0);
      setTimeLeft(600);
    }
  };
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      if (!canSend(e.target.files)) return;
      if (webrtcRef.current) {
        webrtcRef.current.disconnect();
        webrtcRef.current = null;
      }
      setFiles(Array.from(e.target.files));
      setTextPayload(null);
      setCode(null);
      setStatus('IDLE');
      setProgress(0);
      setTimeLeft(600);
    }
  };

  const handleSendText = () => {
    if (textInput.trim()) {
      setTextPayload(textInput.trim());
      setFiles([]);
      setCode(null);
      setStatus('IDLE');
      setProgress(0);
      setTimeLeft(600);
    }
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  const getFileIcon = (file: File) => {
    if (file.type.startsWith('image/')) return '[IMG]';
    if (file.type.startsWith('video/')) return '[VID]';
    if (file.type === 'application/pdf') return '[PDF]';
    if (file.name.endsWith('.zip')) return '[ZIP]';
    return '[TXT]';
  };

  return (
    <div className="flex flex-col h-full p-4 overflow-y-auto">
      <ScreenHeader title="SEND" status={status} />
      {selectionError && <p role="alert">{selectionError}</p>}

      {files.length === 0 && !textPayload ? (
        <div className="flex-1 flex flex-col space-y-8">
          <div 
            className={cn(
              "flex-1 flex flex-col items-center justify-center min-h-[200px] p-6 text-center cursor-pointer",
              isDragging ? "dropzone-active" : "dropzone-idle"
            )}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => document.getElementById('file-upload')?.click()}
          >
            <input 
              id="file-upload" 
              type="file" 
              multiple={Boolean(routeBase)}
              className="hidden" 
              onChange={handleFileSelect} 
            />
            <div className="text-2xl md:text-3xl mb-4">
              {isDragging ? "> RELEASE TO SEND" : "> DROP FILE HERE"}
              {isDragging ? "" : <span className="animate-pulse">_</span>}
            </div>
            <button className="btn-pixel md:hidden w-full text-xl py-3 mt-8">
              [ TAP TO SELECT FILE ]
            </button>
            <button className="btn-pixel hidden md:inline-flex mt-8">
              [ CLICK TO BROWSE ]
            </button>
          </div>

          <div className="flex items-center space-x-4 opacity-70">
            <div className="flex-1 h-px bg-jend-fg"></div>
            <div>OR SEND TEXT</div>
            <div className="flex-1 h-px bg-jend-fg"></div>
          </div>

          <div className="flex flex-col space-y-4">
            <textarea 
              className="w-full h-32 p-4 border-2 border-jend-fg bg-jend-bg text-jend-fg focus:bg-jend-fg/10 outline-none resize-none font-mono"
              placeholder="TYPE OR PASTE TEXT HERE..."
              value={textInput}
              onChange={e => setTextInput(e.target.value)}
            />
            <button 
              className="btn-pixel w-full py-4 text-xl disabled:opacity-50 disabled:cursor-not-allowed" 
              disabled={!textInput.trim()}
              onClick={handleSendText}
            >
              [ SEND TEXT ]
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col space-y-6">
          <div className="dropzone-dropped p-4 flex flex-col">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2 overflow-hidden">
                {textPayload ? (
                  <>
                    <span className="shrink-0">[TXT]</span>
                    <span className="truncate max-w-[200px] md:max-w-[400px]">{textPayload}</span>
                    <span className="shrink-0 opacity-80">({textPayload.length} chars)</span>
                  </>
                ) : files.length === 1 ? (
                  <>
                    <span className="shrink-0">{getFileIcon(files[0])}</span>
                    <span className="truncate max-w-[200px] md:max-w-[400px]">{files[0].name}</span>
                    <span className="shrink-0 opacity-80">({(files[0].size / 1024 / 1024).toFixed(2)} MB)</span>
                  </>
                ) : (
                  <span>{files.length} FILES SELECTED</span>
                )}
              </div>
              <div className="flex items-center space-x-2 shrink-0 ml-4">
                <button 
                  className="btn-pixel text-sm px-2"
                  onClick={() => setShowFileInfo(!showFileInfo)}
                >
                  {showFileInfo ? '[ - INFO ]' : '[ + INFO ]'}
                </button>
                <button 
                  className="btn-pixel text-sm px-2"
                  onClick={() => { 
                    if (webrtcRef.current) {
                      webrtcRef.current.disconnect();
                      webrtcRef.current = null;
                    }
                    setFiles([]); 
                    setTextPayload(null); 
                    setCode(null); 
                    setShowFileInfo(false); 
                    setStatus('IDLE');
                    setProgress(0);
                  }}
                >
                  [ X ]
                </button>
              </div>
            </div>
            
            {showFileInfo && (
              <motion.div 
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                className="mt-4 pt-4 border-t-2 border-jend-fg/30 flex flex-col space-y-2 text-sm opacity-80"
              >
                {files.map((f, i) => (
                  <div key={i} className="flex justify-between items-center">
                    <span className="truncate max-w-[60%]">{f.name}</span>
                    <span className="shrink-0">{f.type || 'unknown'} | {(f.size / 1024).toFixed(1)} KB</span>
                  </div>
                ))}
                {textPayload && (
                  <div className="flex justify-between items-center">
                    <span className="truncate max-w-[60%]">Text Payload</span>
                    <span className="shrink-0">text/plain | {textPayload.length} chars</span>
                  </div>
                )}
              </motion.div>
            )}
          </div>

          <CodeModeToggle mode={mode} setMode={setMode} />

          {code ? (
            <motion.div 
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="border-2 border-jend-fg p-4 flex flex-col md:flex-row items-center justify-between gap-4"
            >
              <div className="flex flex-col items-center md:items-start">
                <div className="text-4xl md:text-5xl font-bold tracking-widest text-glow-strong mb-2">
                  {code}
                </div>
                <div className="text-sm opacity-80 mb-4">
                  EXPIRES IN {formatTime(timeLeft)}
                </div>
                <div className="flex space-x-2">
                  <button 
                    className="btn-pixel"
                    onClick={() => navigator.clipboard.writeText(code)}
                  >
                    [ COPY CODE ]
                  </button>
                  <button 
                    className="btn-pixel"
                    onClick={() => navigator.clipboard.writeText(`${window.location.origin}/receive?code=${code}`)}
                  >
                    [ SHARE LINK ]
                  </button>
                </div>
              </div>
              
              <div className="bg-jend-fg p-2">
                <QRCodeSVG 
                  value={`${window.location.origin}/receive?code=${code}`} 
                  size={100} 
                  bgColor="#2a3b2a" 
                  fgColor="#e0e8e0" 
                  level="L" 
                />
              </div>
            </motion.div>
          ) : (
            <div className="animate-pulse">GENERATING CODE...</div>
          )}

          {status !== 'IDLE' && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="mt-4 p-4 border-2 border-jend-fg bg-jend-fg/5"
            >
              {status === 'CONNECTING' && (
                <div className="text-glow">RECEIVER CONNECTING...</div>
              )}
              {status === 'TRANSFERRING' && (
                <>
                  <div className="text-glow mb-2">RECEIVER CONNECTED</div>
                  <ProgressBar 
                    progress={progress} 
                    speed={routeBase ? "TCP/IP" : "2.4 MB/s"} 
                    current={routeBase ? `${progress}%` : `${((progress/100) * 4.2).toFixed(1)} MB`} 
                    total={routeBase ? "100%" : "4.2 MB"} 
                    timeRemaining={routeBase ? "" : "0:12 remaining"} 
                  />
                </>
              )}
              {status === 'COMPLETE' && (
                <div className="text-xl text-glow-strong flex items-center">
                  TRANSFER COMPLETE <span className="ml-2">✓</span>
                </div>
              )}
              {status === 'ERROR' && (
                <div className="text-xl text-red-500 text-glow-strong flex items-center animate-pulse">
                  TRANSFER FAILED <span className="ml-2">✗</span>
                </div>
              )}
            </motion.div>
          )}
        </div>
      )}
    </div>
  );
}
