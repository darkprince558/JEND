
import { motion } from 'motion/react';
import { cn } from '../ui/Shared';

export type CodeMode = 'WEB' | 'CLI';

export function CodeModeToggle({ mode, setMode }: { mode: CodeMode; setMode: (m: CodeMode) => void }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center space-y-2 sm:space-y-0 sm:space-x-4 text-lg mb-6">
      <span className="opacity-70">CODE MODE:</span>
      <div className="flex space-x-4 relative">
        <button
          onClick={() => setMode('WEB')}
          className={cn("relative px-1 transition-opacity", mode === 'WEB' ? "opacity-100" : "opacity-50 hover:opacity-80")}
        >
          [WEB · 6 CHARACTERS]
          {mode === 'WEB' && (
            <motion.div
              layoutId="underline"
              className="absolute left-0 right-0 bottom-0 h-[2px] bg-jend-fg"
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
            />
          )}
        </button>
        <button
          onClick={() => setMode('CLI')}
          className={cn("relative px-1 transition-opacity", mode === 'CLI' ? "opacity-100" : "opacity-50 hover:opacity-80")}
        >
          [WEB · 3 WORDS]
          {mode === 'CLI' && (
            <motion.div
              layoutId="underline"
              className="absolute left-0 right-0 bottom-0 h-[2px] bg-jend-fg"
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
            />
          )}
        </button>
      </div>
    </div>
  );
}
