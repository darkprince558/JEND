import { isWebCode, makeWebCode, webCodeFromLink } from '../../lib/transferCode';
import { useState, useRef, useEffect } from 'react';
import { receiveOne, saveIncoming, type Incoming } from '../../lib/incomingTransfer';
import { JendWebRTC } from '../../lib/webrtc';
import { useWebRTCConnect } from '../../useWebRTCConnect';

type MobileTab = 'home' | 'send' | 'receive' | 'connect';
type SendPhase = 'idle' | 'ready' | 'sending' | 'done' | 'error';
type RecvPhase = 'idle' | 'connecting' | 'receiving' | 'review' | 'done' | 'error';

export function MobileHome() {
  const [tab, setTab] = useState<MobileTab>(() => webCodeFromLink(window.location.pathname, window.location.search) ? 'receive' : 'home');
  const [isDark, setIsDark] = useState(true);

  // Send state
  const [sendCode, setSendCode] = useState('');
  const [sendPhase, setSendPhase] = useState<SendPhase>('idle');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [textInput, setTextInput] = useState('');
  const [sendProgress, setSendProgress] = useState(0);
  const [sendError, setSendError] = useState('');

  // Receive state
  const [recvCode, setRecvCode] = useState(() => webCodeFromLink(window.location.pathname, window.location.search));
  const [recvPhase, setRecvPhase] = useState<RecvPhase>('idle');
  const [recvProgress, setRecvProgress] = useState(0);
  const [recvFileName, setRecvFileName] = useState('');
  const [recvError, setRecvError] = useState('');

  // Connect state
  const [connectCode, setConnectCode] = useState('');
  const [connectActive, setConnectActive] = useState(false);
  const [isHost, setIsHost] = useState(false);
  const [connectInput, setConnectInput] = useState('');

  const { messages, status: connectStatus, sendText: connectSendText, sendFile: connectSendFile } = 
    useWebRTCConnect(tab === 'connect' && connectActive ? connectCode : '', isHost);

  // ─── SEND via WebRTC ──────────────────────────
  const handleSendStart = async () => {
    if (!selectedFile && !textInput.trim()) return;
    setSendPhase('sending');
    setSendProgress(0);
    setSendError('');

    try {
      const code = makeWebCode();
      setSendCode(code);

      const rtc = new JendWebRTC();

      rtc.onError = (err) => {
        setSendError(err);
        setSendPhase('error');
      };

      rtc.onDataChannelOpen = () => {
        // Send data once channel is open
        if (textInput.trim()) {
          rtc.sendData(JSON.stringify({ type: 'text', payload: textInput }));
          setSendProgress(100);
          setSendPhase('done');
        } else if (selectedFile) {
          const file = selectedFile;
          const CHUNK = 16384;
          const totalChunks = Math.ceil(file.size / CHUNK);
          rtc.sendData(JSON.stringify({ type: 'file-meta', name: file.name, size: file.size, totalChunks }));

          (async () => {
            for (let i = 0; i < totalChunks; i++) {
              const start = i * CHUNK;
              const end = Math.min(start + CHUNK, file.size);
              const chunk = file.slice(start, end);
              const buffer = await chunk.arrayBuffer();
              rtc.sendData(buffer);
              setSendProgress(Math.round(((i + 1) / totalChunks) * 100));
            }
            setSendPhase('done');
          })();
        }
      };

      await rtc.connectSignalingServer(code, true);
      await rtc.startAsSender();
      setSendPhase('ready');
    } catch (err: any) {
      setSendError(err.message || 'Connection failed');
      setSendPhase('error');
    }
  };

  // ─── RECEIVE via WebRTC ───────────────────────
  const [pending, setPending] = useState<Incoming | null>(null);
  const stopReceive = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (tab !== 'receive') {
      setPending(null);
      setRecvPhase('idle');
      setRecvCode('');
    }
    return () => stopReceive.current?.();
  }, [tab]);

  const handleReceiveStart = () => {
    if (!isWebCode(recvCode)) return;
    setRecvPhase('connecting');
    setRecvProgress(0);
    setRecvError('');
    try {
      const rtc = new JendWebRTC();
      stopReceive.current = receiveOne(rtc, (name, percent) => {
        setRecvFileName(name);
        setRecvProgress(percent);
        setRecvPhase('receiving');
      }, item => {
        setRecvFileName(item.name);
        setPending(item);
        setRecvPhase('review');
      }, message => {
        setRecvError(message);
        setRecvPhase('error');
      });
      rtc.connectSignalingServer(recvCode, false).catch(() => rtc.onError?.('Connection failed.'));
    } catch {
      setRecvError('This browser could not start WebRTC.');
      setRecvPhase('error');
    }
  };

  // ─── Styling ──────────────────────────────────
  const bg = isDark ? 'bg-black' : 'bg-zinc-50';
  const fg = isDark ? 'text-zinc-200' : 'text-zinc-900';
  const muted = isDark ? 'text-zinc-500' : 'text-zinc-400';
  const card = isDark ? 'bg-zinc-900/80 border-zinc-800' : 'bg-white border-zinc-200';
  const input = isDark ? 'bg-zinc-950 border-zinc-800 text-zinc-200 placeholder-zinc-600' : 'bg-white border-zinc-300 text-zinc-900 placeholder-zinc-400';
  const btnPrimary = 'bg-violet-600 text-white active:bg-violet-700';
  const btnSecondary = isDark ? 'bg-zinc-800 text-zinc-300 active:bg-zinc-700 border border-zinc-700' : 'bg-zinc-100 text-zinc-700 active:bg-zinc-200 border border-zinc-200';

  const formatSize = (b: number) => {
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  };

  return (
    <div className={`min-h-screen ${bg} ${fg} font-pixel flex flex-col`}>
      {/* Header */}
      <div className="px-5 pt-6 pb-4 flex justify-between items-center">
        <button onClick={() => setTab('home')} className="text-lg tracking-widest font-bold uppercase">
          JEND
        </button>
        <button onClick={() => setIsDark(!isDark)} className={`p-2 rounded-lg ${isDark ? 'text-zinc-400' : 'text-zinc-500'}`}>
          {isDark ? '☀' : '☾'}
        </button>
      </div>

      {/* Main content */}
      <div className="flex-1 px-5 pb-24">
        {/* HOME */}
        {tab === 'home' && (
          <div className="flex flex-col gap-4 pt-4">
            <pre className={`font-mono text-violet-500 text-[9px] leading-none text-center select-none mb-2`}>
{`     ██╗███████╗███╗   ██╗██████╗ 
     ██║██╔════╝████╗  ██║██╔══██╗
     ██║█████╗  ██╔██╗ ██║██║  ██║
██   ██║██╔══╝  ██║╚██╗██║██║  ██║
╚█████╔╝███████╗██║ ╚████║██████╔╝
 ╚════╝ ╚══════╝╚═╝  ╚═══╝╚═════╝`}
            </pre>
            <p className={`text-center text-xs ${muted} uppercase tracking-widest mb-4`}>Secure P2P File Transfer</p>

            <button
              onClick={() => setTab('send')}
              className={`w-full p-5 ${card} border rounded-lg text-left active:scale-[0.98] transition-transform`}
            >
              <div className="text-xl mb-1">↑ SEND</div>
              <p className={`text-xs ${muted}`}>Share a file or text via encrypted P2P</p>
            </button>

            <button
              onClick={() => setTab('receive')}
              className={`w-full p-5 ${card} border rounded-lg text-left active:scale-[0.98] transition-transform`}
            >
              <div className="text-xl mb-1">↓ RECEIVE</div>
              <p className={`text-xs ${muted}`}>Enter a code to download from a peer</p>
            </button>

            <button
              onClick={() => setTab('connect')}
              className={`w-full p-5 ${card} border rounded-lg text-left active:scale-[0.98] transition-transform`}
            >
              <div className="text-xl mb-1">⇄ CONNECT</div>
              <p className={`text-xs ${muted}`}>Live session for files & messages</p>
            </button>

            <div className={`mt-6 text-center text-[10px] ${muted} uppercase tracking-widest`}>
              <a href="https://github.com/darkprince558/JEND" target="_blank" rel="noopener noreferrer" className="hover:text-violet-500 transition-colors">
                Install CLI → brew install jend
              </a>
            </div>
          </div>
        )}

        {/* SEND */}
        {tab === 'send' && (
          <div className="pt-2">
            <button onClick={() => { setTab('home'); setSendPhase('idle'); setSelectedFile(null); setTextInput(''); setSendCode(''); }} className={`text-xs ${muted} uppercase tracking-widest mb-4`}>
              ← BACK
            </button>
            <h2 className="text-2xl mb-4 uppercase tracking-wider">Send</h2>

            {sendPhase === 'idle' && (
              <div className="space-y-4">
                <div
                  onClick={() => document.getElementById('mobile-send-file')?.click()}
                  className={`p-8 border border-dashed rounded-lg text-center cursor-pointer ${isDark ? 'border-zinc-700 active:border-violet-500' : 'border-zinc-300 active:border-violet-500'}`}
                >
                  <div className="text-3xl mb-2">📁</div>
                  <p className={`text-sm ${muted}`}>Tap to select a file</p>
                </div>
                <input id="mobile-send-file" type="file" className="hidden" onChange={e => { if (e.target.files?.[0]) setSelectedFile(e.target.files[0]); }} />

                {selectedFile && (
                  <div className={`p-3 ${card} border rounded-lg flex justify-between items-center`}>
                    <div className="truncate mr-2">
                      <div className="text-sm truncate">{selectedFile.name}</div>
                      <div className={`text-xs ${muted}`}>{formatSize(selectedFile.size)}</div>
                    </div>
                    <button onClick={() => setSelectedFile(null)} className="text-red-500 text-xs">✕</button>
                  </div>
                )}

                <div className={`text-center text-xs ${muted} uppercase tracking-widest`}>or send text</div>

                <textarea
                  value={textInput}
                  onChange={e => setTextInput(e.target.value)}
                  placeholder="Type or paste text..."
                  rows={3}
                  className={`w-full p-3 border rounded-lg resize-none text-sm ${input}`}
                />

                <button
                  onClick={handleSendStart}
                  disabled={!selectedFile && !textInput.trim()}
                  className={`w-full py-4 rounded-lg text-sm uppercase tracking-widest transition-colors ${selectedFile || textInput.trim() ? btnPrimary : `${btnSecondary} opacity-50`}`}
                >
                  Generate Code & Send
                </button>
              </div>
            )}

            {sendPhase === 'ready' && (
              <div className="text-center space-y-6 pt-8">
                <p className={`text-xs ${muted} uppercase tracking-widest`}>Share this code with the receiver</p>
                <div className="text-5xl tracking-[0.4em] font-bold text-violet-500">{sendCode}</div>
                <button
                  onClick={() => navigator.clipboard?.writeText(sendCode)}
                  className={`py-2 px-6 text-xs uppercase tracking-widest rounded-lg ${btnSecondary}`}
                >
                  Copy Code
                </button>
                <p className={`text-xs ${muted} animate-pulse`}>Waiting for receiver to join...</p>
              </div>
            )}

            {sendPhase === 'sending' && (
              <div className="pt-8 space-y-4">
                <p className={`text-xs ${muted} uppercase tracking-widest text-center`}>Transferring...</p>
                <div className={`h-3 w-full rounded-full overflow-hidden ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`}>
                  <div className="h-full bg-violet-500 transition-all duration-200" style={{ width: `${sendProgress}%` }} />
                </div>
                <p className="text-center text-sm">{sendProgress}%</p>
              </div>
            )}

            {sendPhase === 'done' && (
              <div className="text-center pt-12 space-y-4">
                <div className="text-5xl">✓</div>
                <p className="text-emerald-500 uppercase tracking-widest">Transfer Complete</p>
                <button onClick={() => { setSendPhase('idle'); setSelectedFile(null); setTextInput(''); setSendCode(''); }} className={`py-3 px-6 rounded-lg text-sm uppercase ${btnSecondary}`}>
                  New Transfer
                </button>
              </div>
            )}

            {sendPhase === 'error' && (
              <div className="text-center pt-12 space-y-4">
                <div className="text-5xl">✕</div>
                <p className="text-red-500 uppercase tracking-widest">{sendError || 'Transfer Failed'}</p>
                <button onClick={() => { setSendPhase('idle'); setSendError(''); }} className={`py-3 px-6 rounded-lg text-sm uppercase ${btnSecondary}`}>
                  Try Again
                </button>
              </div>
            )}
          </div>
        )}

        {/* RECEIVE */}
        {tab === 'receive' && (
          <div className="pt-2">
            <button onClick={() => { setTab('home'); setRecvPhase('idle'); setRecvCode(''); }} className={`text-xs ${muted} uppercase tracking-widest mb-4`}>
              ← BACK
            </button>
            <h2 className="text-2xl mb-6 uppercase tracking-wider">Receive</h2>

            {recvPhase === 'idle' && (
              <div className="space-y-6">
                <p className={`text-xs ${muted} uppercase tracking-widest text-center`}>Enter all six characters, matching the sender’s letter case</p>
                <input
                  type="text"
                  value={recvCode}
                  autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  onChange={e => setRecvCode(e.target.value.trim())}
                  placeholder="AbC123"
                  aria-label="Case-sensitive transfer code"
                  className={`w-full text-center text-4xl py-4 tracking-[0.5em] border rounded-lg ${input}`}
                />
                <button
                  onClick={handleReceiveStart}
                  disabled={!isWebCode(recvCode)}
                  className={`w-full py-4 rounded-lg text-sm uppercase tracking-widest ${isWebCode(recvCode) ? btnPrimary : `${btnSecondary} opacity-50`}`}
                >
                  Connect & Receive
                </button>
              </div>
            )}

            {(recvPhase === 'connecting' || recvPhase === 'receiving') && (
              <div className="pt-8 space-y-4">
                <p className={`text-xs ${muted} uppercase tracking-widest text-center`}>
                  {recvPhase === 'connecting' ? 'Connecting to peer...' : `Receiving: ${recvFileName}`}
                </p>
                <div className={`h-3 w-full rounded-full overflow-hidden ${isDark ? 'bg-zinc-800' : 'bg-zinc-200'}`}>
                  <div className="h-full bg-emerald-500 transition-all duration-200" style={{ width: `${recvProgress}%` }} />
                </div>
                <p className="text-center text-sm">{recvProgress}%</p>
              </div>
            )}

            {recvPhase === 'review' && pending && (
              <div className="text-center pt-12 space-y-4">
                <p className="break-all">{pending.name} ({formatSize(pending.blob.size)})</p>
                <button onClick={() => { saveIncoming(pending); setPending(null); setRecvPhase('done'); }}
                  className={`w-full py-4 rounded-lg ${btnPrimary}`}>Accept &amp; Download</button>
                <button onClick={() => { setPending(null); setRecvCode(''); setRecvPhase('idle'); }}
                  className={`w-full py-4 rounded-lg ${btnSecondary}`}>Reject</button>
              </div>
            )}

            {recvPhase === 'done' && (
              <div className="text-center pt-12 space-y-4">
                <div className="text-5xl">✓</div>
                <p className="text-emerald-500 uppercase tracking-widest">Download requested</p>
                <p className={`text-sm ${muted}`}>{recvFileName}</p>
                <button onClick={() => { setRecvPhase('idle'); setRecvCode(''); }} className={`py-3 px-6 rounded-lg text-sm uppercase ${btnSecondary}`}>
                  Receive Another
                </button>
              </div>
            )}

            {recvPhase === 'error' && (
              <div className="text-center pt-12 space-y-4">
                <div className="text-5xl">✕</div>
                <p className="text-red-500 uppercase tracking-widest">{recvError || 'Receive Failed'}</p>
                <button onClick={() => { setRecvPhase('idle'); setRecvCode(''); setRecvError(''); }} className={`py-3 px-6 rounded-lg text-sm uppercase ${btnSecondary}`}>
                  Try Again
                </button>
              </div>
            )}
          </div>
        )}

        {/* CONNECT */}
        {tab === 'connect' && (
          <div className="pt-2 flex flex-col" style={{ height: 'calc(100vh - 160px)' }}>
            <button onClick={() => { setTab('home'); setConnectActive(false); setConnectCode(''); }} className={`text-xs ${muted} uppercase tracking-widest mb-4`}>
              ← BACK
            </button>

            {!connectActive ? (
              <div className="space-y-6">
                <h2 className="text-2xl uppercase tracking-wider">Connect</h2>
                <p className={`text-xs ${muted} uppercase tracking-widest text-center`}>Start or join a live session</p>

                <button
                  onClick={() => {
                    const code = makeWebCode();
                    setIsHost(true);
                    setConnectCode(code);
                    setConnectActive(true);
                  }}
                  className={`w-full py-4 rounded-lg text-sm uppercase tracking-widest ${btnPrimary}`}
                >
                  Start New Session
                </button>

                <div className={`text-center text-xs ${muted} uppercase tracking-widest`}>or join existing</div>

                <input
                  type="text"
                  value={connectCode}
                  onChange={e => setConnectCode(e.target.value.trim())}
                  placeholder="ENTER CODE"
                  maxLength={6}
                  className={`w-full text-center text-2xl py-3 tracking-[0.4em] border rounded-lg ${input}`}
                />

                <button
                  onClick={() => { if (isWebCode(connectCode)) { setIsHost(false); setConnectActive(true); } }}
                  disabled={!isWebCode(connectCode)}
                  className={`w-full py-4 rounded-lg text-sm uppercase tracking-widest ${isWebCode(connectCode) ? btnSecondary : `${btnSecondary} opacity-50`}`}
                >
                  Join Session
                </button>
              </div>
            ) : (
              <div className="flex-1 flex flex-col">
                <div className={`px-3 py-2 mb-3 text-xs ${muted} uppercase tracking-widest flex justify-between items-center`}>
                  <span>Session: {connectCode}</span>
                  <span className={connectStatus === 'connected' ? 'text-emerald-500' : connectStatus === 'connecting' ? 'text-amber-500 animate-pulse' : 'text-red-500'}>
                    ● {connectStatus}
                  </span>
                </div>

                {/* Messages */}
                <div className={`flex-1 overflow-y-auto ${card} border rounded-lg p-3 space-y-2 mb-3`}>
                  {messages.length === 0 ? (
                    <div className={`h-full flex items-center justify-center text-xs ${muted}`}>
                      Waiting for connection...
                    </div>
                  ) : (
                    messages.map((msg, i) => (
                      <div key={i} className={`flex ${msg.sender === 'You' ? 'justify-end' : 'justify-start'}`}>
                        <div className={`max-w-[80%] px-3 py-2 rounded-lg text-sm ${
                          msg.sender === 'System'
                            ? `${muted} text-xs italic text-center w-full`
                            : msg.sender === 'You'
                              ? 'bg-violet-600 text-white'
                              : `${isDark ? 'bg-zinc-800 text-zinc-200' : 'bg-zinc-100 text-zinc-800'}`
                        }`}>
                          {msg.isFile ? (
                            <div>📎 {msg.fileName} ({formatSize(msg.fileSize || 0)})</div>
                          ) : (
                            msg.content
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Input */}
                <div className="flex gap-2">
                  <button
                    onClick={() => document.getElementById('connect-file-input')?.click()}
                    className={`p-3 rounded-lg ${btnSecondary}`}
                  >
                    +
                  </button>
                  <input id="connect-file-input" type="file" className="hidden" onChange={e => { if (e.target.files?.[0]) connectSendFile(e.target.files[0]); }} />
                  <input
                    type="text"
                    value={connectInput}
                    onChange={e => setConnectInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && connectInput.trim()) {
                        connectSendText(connectInput.trim());
                        setConnectInput('');
                      }
                    }}
                    placeholder="Message..."
                    className={`flex-1 px-3 py-2 border rounded-lg text-sm ${input}`}
                  />
                  <button
                    onClick={() => {
                      if (connectInput.trim()) {
                        connectSendText(connectInput.trim());
                        setConnectInput('');
                      }
                    }}
                    disabled={!connectInput.trim() || connectStatus !== 'connected'}
                    className={`px-4 rounded-lg text-xs uppercase tracking-widest ${connectInput.trim() && connectStatus === 'connected' ? btnPrimary : `${btnSecondary} opacity-50`}`}
                  >
                    Send
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom nav */}
      <div className={`fixed bottom-0 left-0 right-0 ${isDark ? 'bg-zinc-900/95 border-zinc-800' : 'bg-white/95 border-zinc-200'} border-t backdrop-blur-sm`}>
        <div className="flex justify-around py-3 px-2">
          {([
            { key: 'home', label: 'Home', icon: '⌂' },
            { key: 'send', label: 'Send', icon: '↑' },
            { key: 'receive', label: 'Receive', icon: '↓' },
            { key: 'connect', label: 'Connect', icon: '⇄' },
          ] as const).map(item => (
            <button
              key={item.key}
              onClick={() => setTab(item.key)}
              className={`flex flex-col items-center gap-1 min-w-[60px] ${tab === item.key ? 'text-violet-500' : muted}`}
            >
              <span className="text-xl leading-none">{item.icon}</span>
              <span className="text-[10px] uppercase tracking-wider">{item.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
