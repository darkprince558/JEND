import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';

interface SidePanelProps {
  isDarkMode: boolean;
  onToggleDark: () => void;
  isAppMode: boolean;
  onToggleAppMode: () => void;
  onShowGuide: () => void;
}

function SideBtn({ 
  onClick, 
  title, 
  children, 
  isExpanded, 
  href 
}: { 
  onClick?: () => void; 
  title: string; 
  children: React.ReactNode; 
  isExpanded: boolean;
  href?: string;
}) {
  const content = (
    <>
      <div className="w-10 h-10 flex items-center justify-center shrink-0">
        {children}
      </div>
      <AnimatePresence>
        {isExpanded && (
          <motion.span
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -10 }}
            className="whitespace-nowrap pr-4 font-pixel text-xs uppercase tracking-widest"
          >
            {title}
          </motion.span>
        )}
      </AnimatePresence>
    </>
  );

  const className = `flex items-center w-full transition-colors hover:bg-white/10 rounded-sm text-white/60 hover:text-white overflow-hidden`;

  if (href) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
        {content}
      </a>
    );
  }

  return (
    <button onClick={onClick} className={className}>
      {content}
    </button>
  );
}

export function SidePanel({ isDarkMode, onToggleDark, isAppMode, onToggleAppMode, onShowGuide }: SidePanelProps) {
  const [isHovered, setIsHovered] = useState(false);

  return (
    <motion.div
      initial={{ opacity: 0, x: -20 }}
      animate={{ 
        opacity: 1, 
        x: 0,
        width: isHovered ? '160px' : '48px'
      }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="fixed left-4 top-1/2 -translate-y-1/2 z-[100] flex flex-col items-start gap-1 py-3 px-1 rounded-md shadow-[0_0_30px_rgba(0,0,0,0.8)] overflow-hidden"
      style={{
        background: isAppMode ? '#1a1a1a' : 'rgba(255, 255, 255, 0.12)',
        border: '1px solid rgba(255, 255, 255, 0.25)',
        backdropFilter: 'blur(20px)',
      }}
    >
      {/* JEND Logo */}
      <div className={`w-full flex ${isHovered ? 'flex-row items-center px-4 gap-1' : 'flex-col items-center'} mb-3 py-1 transition-all`}>
        {isHovered ? (
          <span className="font-pixel text-white text-3xl tracking-wider font-bold">JEND</span>
        ) : (
          <>
            <span className="font-pixel text-white/90 text-xl leading-none">J</span>
            <span className="font-pixel text-white/90 text-xl leading-none">E</span>
            <span className="font-pixel text-white/90 text-xl leading-none">N</span>
            <span className="font-pixel text-white/90 text-xl leading-none">D</span>
          </>
        )}
      </div>

      <div className="w-full h-px bg-white/10 my-1 px-1" />

      {/* App Mode */}
      <SideBtn 
        onClick={onToggleAppMode} 
        title={isAppMode ? "Show Console" : "Focus Mode"} 
        isExpanded={isHovered}
      >
        {isAppMode ? (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M10 10H4V8h4V4h2v6zm4 0h6V8h-4V4h-2v6zm-4 4H4v2h4v4h2v-6zm4 0h6v2h-4v4h-2v-6z"/>
          </svg>
        ) : (
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm16 0h-2v4h-4v2h6v-6z"/>
          </svg>
        )}
      </SideBtn>

      {/* Dark Mode */}
      <SideBtn 
        onClick={onToggleDark} 
        title={isDarkMode ? "Light Mode" : "Dark Mode"} 
        isExpanded={isHovered}
      >
        {isDarkMode ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 7a5 5 0 1 0 0 10A5 5 0 0 0 12 7zm0-5a1 1 0 0 0-1-1V1a1 1 0 0 0-2 0v1a1 1 0 0 0 1 1zm0 18a1 1 0 0 0-1 1v1a1 1 0 0 0 2 0v-1a1 1 0 0 0-1-1zm10-9h-1a1 1 0 0 0 0 2h1a1 1 0 0 0 0-2H22zM2 11H1a1 1 0 1 0 0 2h1a1 1 0 0 0 0-2zm17.07-6.07-.71-.71a1 1 0 1 0-1.41 1.41l.71.71a1 1 0 1 0 1.41-1.41zM6.34 17.66l-.71.71a1 1 0 1 0 1.41 1.41l.71-.71a1 1 0 0 0-1.41-1.41zm12.73.71-.71-.71a1 1 0 0 0-1.41 1.41l.71.71a1 1 0 0 0 1.41-1.41zM6.34 6.34l-.71-.71a1 1 0 1 0-1.41 1.41l.71.71A1 1 0 0 0 6.34 6.34z"/>
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 1 0 9.79 9.79z"/>
          </svg>
        )}
      </SideBtn>

      <div className="w-full h-px bg-white/10 my-1 px-1" />

      {/* Guide */}
      <SideBtn onClick={onShowGuide} title="Tutorial" isExpanded={isHovered}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H8c0-2.21 1.79-4 4-4s4 1.79 4 4c0 .88-.36 1.68-.93 2.25z"/>
        </svg>
      </SideBtn>

      {/* FAQ */}
      <SideBtn 
        title="FAQ" 
        isExpanded={isHovered} 
        href="https://jend.app/faq"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-7 12h-2v-2h2v2zm0-4h-2V6h2v4z"/>
        </svg>
      </SideBtn>

      {/* GitHub */}
      <SideBtn 
        title="GitHub" 
        isExpanded={isHovered} 
        href="https://github.com/darkprince558/JEND"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2A10 10 0 0 0 2 12c0 4.42 2.87 8.17 6.84 9.5.5.08.66-.23.66-.5v-1.69c-2.77.6-3.36-1.34-3.36-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.87 1.52 2.34 1.07 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.92 0-1.11.38-2 1.03-2.71-.1-.25-.45-1.29.1-2.64 0 0 .84-.27 2.75 1.02.79-.22 1.65-.33 2.5-.33.85 0 1.71.11 2.5.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.35.2 2.39.1 2.64.65.71 1.03 1.6 1.03 2.71 0 3.82-2.34 4.66-4.57 4.91.36.31.69.92.69 1.85V21c0 .27.16.59.67.5C19.14 20.16 22 16.42 22 12A10 10 0 0 0 12 2z"/>
        </svg>
      </SideBtn>
    </motion.div>
  );
}
