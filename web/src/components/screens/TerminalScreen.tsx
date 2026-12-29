import { useRef, useEffect, useState } from 'react';
import type { TerminalEntry } from '../../hooks/useTerminal';

interface TerminalScreenProps {
  history: TerminalEntry[];
  command: string;
  setCommand: (cmd: string) => void;
  selectionStart: number;
  selectionEnd: number;
  setSelectionStart: (pos: number) => void;
  setSelectionEnd: (pos: number) => void;
  onExecute: (cmd: string, mode: 'WEB' | 'CLI') => void;
  isExpanded?: boolean;
  onToggleExpand?: () => void;
}



export default function TerminalScreen({
  history,
  command,
  setCommand,
  selectionStart,
  selectionEnd,
  setSelectionStart,
  setSelectionEnd,
  onExecute,
}: TerminalScreenProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  
  // Toggle between 6-Digit Web Mode and 3-Word Secure Mode
  const [codeMode, setCodeMode] = useState<'WEB' | 'CLI'>('WEB');

  // Auto-scroll to bottom whenever history changes
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [history]);

  // Keep focus on input if they click anywhere in the terminal
  const handleTerminalClick = () => {
    inputRef.current?.focus();
  };

  return (
    <div 
      className="flex flex-col h-full w-full pt-6 px-6 pb-2 font-pixel text-xl"
      onClick={handleTerminalClick}
    >
      <div 
        ref={scrollRef}
        className="overflow-y-auto screen-scroll pr-4 flex-1 pb-4"
        style={{ scrollBehavior: 'smooth' }}
      >
        <p className="mb-4 leading-relaxed">
          &gt; INITIALIZING SYSTEM...<br />
          &gt; LOADING P2P MODULES... [OK]<br />
          &gt; JEND IS READY.<br />
          <br />
          Welcome to JEND. The modern P2P file transfer tool.
        </p>
        
        {history.length > 0 && (
          <div className="flex flex-col gap-1 mt-4">
            {history.map((entry, i) => (
              <div key={i} className="flex flex-col">
                {entry.command && (
                  <div className="flex text-current/80">
                    <span className="mr-3">&gt;</span>
                    <span>{entry.command}</span>
                  </div>
                )}
                {entry.output && (
                  <div className="text-current whitespace-pre-wrap pl-6 mb-2">
                    {entry.output}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Static Terminal Input */}
      <div className="shrink-0 flex items-center pt-3 pb-1 border-t-2 border-current/20 font-pixel text-xl z-10 text-[var(--color-screen-text)] relative flex-col items-start gap-2">
        <div className="flex gap-4 text-sm opacity-80 cursor-pointer mb-2" onClick={(e) => e.stopPropagation()}>
          <span className="opacity-50">CODE MODE:</span>
          <span 
            className={`transition-opacity ${codeMode === 'WEB' ? 'font-bold opacity-100 underline decoration-2 underline-offset-4' : 'opacity-40 hover:opacity-100'}`}
            onClick={() => setCodeMode('WEB')}
          >
            [WEB: 6-DIGIT]
          </span>
          <span 
            className={`transition-opacity ${codeMode === 'CLI' ? 'font-bold opacity-100 underline decoration-2 underline-offset-4' : 'opacity-40 hover:opacity-100'}`}
            onClick={() => setCodeMode('CLI')}
          >
            [CLI: 3-WORD]
          </span>
        </div>
        
        <div className="flex items-center w-full">
          <span className="mr-3 text-[var(--color-screen-text)]">&gt;</span>
        <div className="relative flex-1 flex items-center h-full overflow-hidden">
          <input
            ref={inputRef}
            type="text"
            value={command}
            onChange={(e) => {
              setCommand(e.target.value);
              setSelectionStart(e.target.selectionStart || 0);
              setSelectionEnd(e.target.selectionEnd || 0);
            }}
            onSelect={(e) => {
              const target = e.target as HTMLInputElement;
              setSelectionStart(target.selectionStart || 0);
              setSelectionEnd(target.selectionEnd || 0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && command.trim()) {
                onExecute(command, codeMode);
              }
            }}
            className="absolute inset-0 w-full h-full opacity-0 z-20 cursor-text"
            spellCheck={false}
            autoFocus
          />
          <div className="pointer-events-none flex items-center whitespace-pre text-current">
            {selectionStart !== selectionEnd ? (
              <>
                {command.slice(0, Math.min(selectionStart, selectionEnd))}
                <span className="terminal-selection">
                  {command.slice(Math.min(selectionStart, selectionEnd), Math.max(selectionStart, selectionEnd))}
                </span>
                {command.slice(Math.max(selectionStart, selectionEnd))}
              </>
            ) : (
              <>
                {command.slice(0, selectionStart)}
                <span className="terminal-cursor">
                  {command.slice(selectionStart, selectionStart + 1) || ' '}
                </span>
                {command.slice(selectionStart + 1)}
              </>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  );
}
