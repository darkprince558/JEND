import { isWebCode, makeWebCode, makeWordRoom } from '../../lib/transferCode';
import React, { useState, useRef, useEffect } from 'react';
import { motion } from 'motion/react';
import { cn, ScreenHeader } from '../ui/Shared';
import { CodeModeToggle, type CodeMode } from '../ui/CodeModeToggle';
import { useWebRTCConnect } from '../../useWebRTCConnect';

export function ConnectScreen() {
  const [mode, setMode] = useState<CodeMode>('WEB');
  const [code, setCode] = useState('');
  const [cliWords, setCliWords] = useState(['', '', '']);
  const [status, setStatus] = useState<'SETUP' | 'ACTIVE' | 'ENDED'>('SETUP');
  const [sessionCode, setSessionCode] = useState<string | null>(null);
  const [mockMessages, setMockMessages] = useState<{ id: number, type: 'file' | 'text', dir: 'in' | 'out', content: string, meta?: string }[]>([]);
  const [input, setInput] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  const webInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const cliInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const [token, setToken] = useState<string>('');
  const [isInitiator, setIsInitiator] = useState<boolean>(false);
  
  const { messages: webrtcMessages, sendText, sendFile } = useWebRTCConnect(token, isInitiator);

  const displayMessages = token ? webrtcMessages.map(m => ({
      id: m.id as any,
      type: m.isFile ? 'file' as const : 'text' as const,
      dir: (m.sender === 'You' ? 'out' : 'in') as 'in'|'out',
      content: m.isFile ? m.fileName! : m.content,
      meta: m.isFile ? (m.fileSize ? `${(m.fileSize / 1024 / 1024).toFixed(2)} MB` : '') : (m.sender === 'System' ? 'System' : ''),
  })) : mockMessages;

  useEffect(() => {
    feedRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [displayMessages]);

  useEffect(() => {
    const path = window.location.pathname;
    if (path.startsWith('/c/')) {
      const parts = path.split('/');
      setSessionCode(parts[2]);
      setIsInitiator(false);
      setToken(parts[2]);
      setStatus('ACTIVE');
    }
  }, []);

  const handleStartSession = () => {
    const code = mode === 'WEB' ? makeWebCode() : makeWordRoom();
    setSessionCode(code);
    setIsInitiator(true);
    setToken(code);
    setStatus('ACTIVE');
  };

  const handleJoinSession = () => {
    const finalCode = mode === 'WEB' ? code : cliWords.join('-');
    if (mode === 'WEB' ? isWebCode(finalCode) : cliWords.every(Boolean)) {
      setSessionCode(finalCode);
      setIsInitiator(false);
      setStatus('ACTIVE');
      setToken(finalCode); // Connect via WebRTC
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

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    
    if (token) {
        sendText(input.trim());
    } else {
        setMockMessages(prev => [...prev, { id: Date.now(), type: 'text', dir: 'out', content: input.trim() }]);
        setTimeout(() => {
          setMockMessages(prev => [...prev, { id: Date.now(), type: 'text', dir: 'in', content: 'Got it.' }]);
        }, 1500);
    }
    setInput('');
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };
  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (token) {
          sendFile(file);
      } else {
          setMockMessages(prev => [...prev, { 
            id: Date.now(), 
            type: 'file', 
            dir: 'out', 
            content: file.name,
            meta: `${(file.size / 1024 / 1024).toFixed(2)} MB`
          }]);
      }
    }
  };

  return (
    <div className="flex flex-col h-full p-4 overflow-hidden relative">
      <ScreenHeader title="CONNECT" status={status === 'ACTIVE' ? 'CONNECTED' : undefined} />

      {status === 'SETUP' && (
        <div className="flex-1 flex flex-col items-center justify-center space-y-8">
          <CodeModeToggle mode={mode} setMode={setMode} />
          
          <div className="w-full max-w-md space-y-6">
            <button 
              onClick={handleStartSession}
              className="btn-pixel w-full text-2xl py-4"
            >
              [ START SESSION ]
            </button>
            
            <div className="text-center opacity-70">OR JOIN EXISTING</div>
            
            <div className="flex flex-col space-y-4">
              {mode === 'WEB' ? (
                <div className="flex justify-between space-x-2" onPaste={handlePaste}>
                  {Array.from({ length: 6 }).map((_, i) => (
                    <input
                      key={i}
                      ref={el => { webInputRefs.current[i] = el; }}
                      type="text"
                      maxLength={1}
                      value={code[i] || ''}
                      onChange={e => handleWebInputChange(i, e.target.value)}
                      onKeyDown={e => handleWebInputKeyDown(i, e)}
                      className="w-12 h-16 text-center text-3xl border-2 border-jend-fg bg-jend-bg text-jend-fg focus:bg-jend-fg/10 outline-none uppercase"
                    />
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between space-x-2" onPaste={handleCliPaste}>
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
                onClick={handleJoinSession}
                disabled={mode === 'WEB' ? !isWebCode(code) : !cliWords.every(Boolean)}
                className="btn-pixel w-full text-2xl py-4 disabled:opacity-50"
              >
                [ JOIN ]
              </button>
            </div>
          </div>
        </div>
      )}

      {status === 'ACTIVE' && (
        <div 
          className="flex-1 flex flex-col relative"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div className="sticky top-0 bg-jend-bg border-b-2 border-jend-fg pb-2 mb-4 flex justify-between items-center z-10">
            <div className="text-xl font-bold tracking-widest text-glow">SESSION: {sessionCode}</div>
            <button 
              onClick={() => setStatus('ENDED')}
              className="btn-pixel text-sm"
            >
              [ END ]
            </button>
          </div>

          <div className="flex-1 overflow-y-auto space-y-4 pr-2 pb-4">
            {displayMessages.map((msg) => (
              <motion.div 
                key={msg.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                className={cn(
                  "flex flex-col max-w-[85%]",
                  msg.dir === 'out' ? "ml-auto items-end" : "mr-auto items-start"
                )}
              >
                {msg.type === 'text' ? (
                  <div className={cn(
                    "px-3 py-2 border-2 border-jend-fg break-words",
                    msg.dir === 'out' ? "bg-jend-fg text-jend-bg" : "bg-jend-bg text-jend-fg"
                  )}>
                    {msg.dir === 'in' && <span className="opacity-70 mr-2">&gt; {msg.meta === 'System' ? 'SYSTEM' : 'PEER'}:</span>}
                    {msg.content}
                  </div>
                ) : (
                  <div className={cn(
                    "px-3 py-2 border-2 border-jend-fg flex items-center space-x-3",
                    msg.dir === 'out' ? "bg-jend-fg/10" : "bg-jend-bg"
                  )}>
                    <span className="text-xl">{msg.dir === 'out' ? '↑' : '↓'}</span>
                    <div className="flex flex-col">
                      <span className="font-bold truncate max-w-[150px] md:max-w-[250px]">{msg.content}</span>
                      <span className="text-xs opacity-70">{msg.meta} — {msg.dir === 'out' ? 'SENT' : 'RECEIVED'}</span>
                    </div>
                    {msg.dir === 'in' && msg.type === 'file' ? (
                      <a href={msg.content} download={msg.content} className="btn-pixel text-xs ml-2">[ OPEN ]</a>
                    ) : (
                      <button className="btn-pixel text-xs ml-2">
                        {msg.dir === 'out' ? '[ RESEND ]' : '[ OPEN ]'}
                      </button>
                    )}
                  </div>
                )}
              </motion.div>
            ))}
            <div ref={feedRef} />
          </div>

          {isDragging && (
            <div className="absolute inset-0 bg-jend-fg/20 border-4 border-dashed border-jend-fg flex items-center justify-center z-20 backdrop-blur-sm">
              <div className="text-3xl text-glow-strong bg-jend-bg p-4 border-2 border-jend-fg">
                &gt; DROP TO SEND
              </div>
            </div>
          )}

          <form onSubmit={handleSend} className="mt-auto pt-4 border-t-2 border-jend-fg flex space-x-2">
            <button type="button" className="btn-pixel px-3" title="Attach File" onClick={() => document.getElementById('connect-attach')?.click()}>
              [ + ]
            </button>
            <input type="file" id="connect-attach" className="hidden" onChange={e => { if (e.target.files?.length && token) sendFile(e.target.files[0]); }} />
            <input
              type="text"
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="MESSAGE..."
              className="flex-1 px-3 py-2 border-2 border-jend-fg bg-jend-bg text-jend-fg focus:bg-jend-fg/10 outline-none"
            />
            <button type="submit" disabled={!input.trim()} className="btn-pixel px-4 disabled:opacity-50">
              [ SEND ]
            </button>
          </form>
        </div>
      )}

      {status === 'ENDED' && (
        <div className="flex-1 flex flex-col items-center justify-center space-y-6">
          <div className="text-4xl text-glow-strong">SESSION ENDED</div>
          <button 
            onClick={() => { setStatus('SETUP'); setSessionCode(null); setMockMessages([]); setCode(''); setCliWords(['', '', '']); setToken(''); }}
            className="btn-pixel mt-8"
          >
            [ START NEW ]
          </button>
        </div>
      )}
    </div>
  );
}
