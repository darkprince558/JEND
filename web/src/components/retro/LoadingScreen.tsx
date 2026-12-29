import { useState, useEffect, useRef } from 'react';
import { motion } from 'motion/react';

export function LoadingScreen({ onComplete }: { onComplete: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const [progress, setProgress] = useState(0);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const bootSequence = [
      "BIOS Date 03/12/26 12:07:37 Ver 1.00",
      "CPU: Jend Quantum Processor @ 4.2GHz",
      "Memory Test: 640K OK",
      "",
      "Initializing JendOS v1.0.4...",
      "Loading cryptographic modules... [OK]",
      "Starting P2P networking daemon... [OK]",
      "Connecting to relay nodes... [OK]",
      "Establishing secure tunnel... [OK]",
      "",
      "SYSTEM READY."
    ];

    let currentLine = 0;
    const lineInterval = setInterval(() => {
      if (currentLine < bootSequence.length) {
        setLines(prev => [...prev, bootSequence[currentLine]]);
        currentLine++;
      } else {
        clearInterval(lineInterval);
        setTimeout(() => onCompleteRef.current(), 600);
      }
    }, 200);

    const progressInterval = setInterval(() => {
      setProgress(p => Math.min(p + Math.random() * 15, 100));
    }, 100);

    return () => {
      clearInterval(lineInterval);
      clearInterval(progressInterval);
    };
  }, []);

  return (
    <div className="flex flex-col h-full p-4 overflow-hidden bg-jend-bg text-jend-fg font-mono">
      <div className="flex-1 flex flex-col justify-end space-y-1 mb-4">
        {lines.map((line, i) => (
          <div key={i} className="text-sm md:text-base opacity-90">
            {line}
          </div>
        ))}
        <div className="flex items-center space-x-2 mt-2">
          <span className="text-sm md:text-base opacity-90">{'>'}</span>
          <motion.div
            animate={{ opacity: [1, 0] }}
            transition={{ repeat: Infinity, duration: 0.8 }}
            className="w-2.5 h-4 md:w-3 md:h-5 bg-jend-fg"
          />
        </div>
      </div>
      
      <div className="mt-auto border-2 border-jend-fg p-1">
        <div 
          className="h-4 bg-jend-fg transition-all duration-100 ease-out"
          style={{ width: `${progress}%` }}
        />
      </div>
      <div className="text-xs mt-1 text-right opacity-50">
        BOOTING... {Math.floor(progress)}%
      </div>
    </div>
  );
}
