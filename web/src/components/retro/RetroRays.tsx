'use client';

import { useMemo } from 'react';

interface Ray {
  id: number;
  top: string;
  height: string;
  width: string;
  color: string;
  duration: number;
  delay: number;
  opacity: number;
}

const retroColors = [
  '#00f3ff', // Cyan
  '#bc13fe', // Magenta
  '#4d4dff', // Blue
  '#ffffff', // White
  '#b300ff', // Purple
  '#00ffcc', // Teal
];

const generateRays = (count: number): Ray[] => {
  return Array.from({ length: count }).map((_, i) => ({
    id: i,
    top: `${Math.random() * 100}%`,
    height: `${Math.random() * 80 + 20}px`,
    width: `${Math.random() * 50 + 30}%`,
    color: retroColors[Math.floor(Math.random() * retroColors.length)],
    duration: Math.random() * 4 + 2,
    delay: -Math.random() * 5,
    opacity: Math.random() * 0.4 + 0.3,
  }));
};

interface RetroRaysProps {
  className?: string;
  rayCount?: number;
  angle?: number;
}

export function RetroRays({ className = '', rayCount = 6, angle = -45 }: RetroRaysProps) {
  // Only generate exactly what we need, not 300
  const rays = useMemo(() => generateRays(Math.min(rayCount, 30)), [rayCount]);

  return (
    <div className={`absolute inset-0 overflow-hidden ${className}`}>
      {/* Subtle grid for retro feel */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.03)_1px,transparent_1px)] bg-[size:30px_30px] pointer-events-none" />
      
      {/* Rotated container for rays — CSS-only animations for performance */}
      <div 
        className="absolute top-1/2 left-1/2 w-[200%] h-[200%] pointer-events-none"
        style={{ transform: `translate(-50%, -50%) rotate(${angle}deg)` }}
      >
        {rays.map((ray) => (
          <div
            key={ray.id}
            className="absolute ray-streak"
            style={{
              top: ray.top,
              height: ray.height,
              width: ray.width,
              background: `linear-gradient(to right, transparent, ${ray.color})`,
              opacity: ray.opacity,
              mixBlendMode: 'screen',
              animationDuration: `${ray.duration}s`,
              animationDelay: `${ray.delay}s`,
            }}
          />
        ))}
      </div>
      
      {/* Vignette effect to darken edges */}
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_0%,rgba(10,10,26,0.9)_100%)] pointer-events-none" />
    </div>
  );
}
