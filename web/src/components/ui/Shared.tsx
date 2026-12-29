import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export type CodeMode = 'WEB' | 'CLI';

export function CodeModeToggle({ mode, setMode }: { mode: CodeMode; setMode: (m: CodeMode) => void }) {
  return (
    <div className="flex items-center space-x-4 text-lg">
      <span className="opacity-70">CODE MODE:</span>
      <div className="relative flex space-x-4">
        <button
          onClick={() => setMode('WEB')}
          className={cn("relative z-10 transition-opacity", mode === 'WEB' ? "opacity-100" : "opacity-50 hover:opacity-80")}
        >
          [WEB: 6-DIGIT]
        </button>
        <button
          onClick={() => setMode('CLI')}
          className={cn("relative z-10 transition-opacity", mode === 'CLI' ? "opacity-100" : "opacity-50 hover:opacity-80")}
        >
          [CLI: 3-WORD]
        </button>
        {/* Sliding Underline */}
        <div
          className="absolute bottom-0 h-[2px] bg-jend-fg transition-all duration-300 ease-out"
          style={{
            left: mode === 'WEB' ? '0' : 'calc(100% - 110px)', // Approx widths, better to use refs but this works for fixed text
            width: mode === 'WEB' ? '110px' : '105px',
            transform: mode === 'WEB' ? 'translateX(0)' : 'translateX(16px)'
          }}
        />
      </div>
    </div>
  );
}

export type StatusType = 'IDLE' | 'CONNECTING' | 'TRANSFERRING' | 'CONNECTED' | 'ERROR' | 'COMPLETE';

export function StatusPill({ status }: { status: StatusType }) {
  const isBlinking = status === 'CONNECTING' || status === 'TRANSFERRING';
  
  return (
    <div className="flex items-center space-x-2 text-sm border-2 border-jend-fg px-2 py-0.5 bg-jend-bg">
      <div className={cn(
        "w-2 h-2 bg-jend-fg",
        isBlinking && "animate-pulse",
        status === 'ERROR' && "bg-red-500" // Assuming we can use a slight red tint if needed, or just stick to monochrome
      )} />
      <span>[{status}]</span>
    </div>
  );
}

export function ScreenHeader({ title, status }: { title: string; status?: StatusType }) {
  return (
    <div className="flex justify-between items-end border-b-2 border-jend-fg pb-2 mb-4">
      <h1 className="text-3xl md:text-4xl uppercase tracking-widest text-glow">{title}</h1>
      {status && <StatusPill status={status} />}
    </div>
  );
}

export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button 
      onClick={onClick} 
      className="mb-6 inline-flex self-start items-center space-x-2 text-jend-fg opacity-70 hover:opacity-100 transition-opacity uppercase tracking-widest"
    >
      <span className="text-xl leading-none">&lt;</span>
      <span>BACK</span>
    </button>
  );
}

export function ProgressBar({ progress, speed, current, total, timeRemaining }: { progress: number, speed?: string, current?: string, total?: string, timeRemaining?: string }) {
  return (
    <div className="w-full space-y-2 mt-4">
      <div className="w-full h-6 border-2 border-jend-fg p-[2px]">
        <div 
          className="h-full bg-jend-fg transition-all duration-300" 
          style={{ width: `${progress}%` }}
        />
      </div>
      {(speed || current || timeRemaining) && (
        <div className="flex justify-between text-sm opacity-80">
          <span>{speed}</span>
          <span>{current} / {total}</span>
          <span>{timeRemaining}</span>
        </div>
      )}
    </div>
  );
}
