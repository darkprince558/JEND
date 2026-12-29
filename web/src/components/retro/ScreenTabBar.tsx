import React from 'react';
import { motion } from 'motion/react';
import { cn } from '../ui/Shared';

export type Tab = 'TERMINAL' | 'SEND' | 'RECV' | 'QR' | 'CONNECT' | 'INSTALL' | 'GUIDE' | 'SYSTEM';
const TABS: Tab[] = ['TERMINAL', 'SEND', 'RECV', 'QR', 'CONNECT', 'INSTALL', 'GUIDE', 'SYSTEM'];

export function ScreenTabBar({ 
  activeTab, 
  setTab,
  isFullScreen,
  setIsFullScreen
}: { 
  activeTab: Tab; 
  setTab: (t: Tab) => void;
  isFullScreen: boolean;
  setIsFullScreen: (v: boolean) => void;
}) {
  return (
    <div className="sticky top-0 z-50 bg-jend-bg border-b-2 border-jend-fg flex items-center justify-between px-2 py-1">
      <div className="flex items-center overflow-x-auto whitespace-nowrap scrollbar-hide space-x-2 flex-1">
        {activeTab !== 'TERMINAL' && (
          <button 
            onClick={() => setTab('TERMINAL')}
            className="mr-2 flex items-center space-x-1 text-jend-fg opacity-70 hover:opacity-100 transition-opacity uppercase tracking-widest shrink-0"
          >
            <span className="text-xl leading-none">&lt;</span>
            <span className="hidden md:inline">BACK</span>
          </button>
        )}
        {isFullScreen ? TABS.map((tab, idx) => (
          <React.Fragment key={tab}>
            <button
              onClick={() => setTab(tab)}
              className={cn(
                "relative px-2 py-1 text-sm md:text-base uppercase transition-opacity",
                activeTab === tab ? "opacity-100 text-glow" : "opacity-40 hover:opacity-80"
              )}
            >
              {tab}
              {activeTab === tab && (
                <motion.div
                  layoutId="tab-underline"
                  className="absolute left-0 right-0 bottom-0 h-[2px] bg-jend-fg"
                  transition={{ type: "spring", stiffness: 300, damping: 30 }}
                />
              )}
            </button>
            {idx < TABS.length - 1 && <span className="opacity-30">|</span>}
          </React.Fragment>
        )) : (
          <div className="px-2 py-1 text-sm md:text-base uppercase opacity-100 text-glow">
            {activeTab}
          </div>
        )}
      </div>

      <button 
        onClick={() => setIsFullScreen(!isFullScreen)}
        className="p-1 ml-2 text-jend-fg opacity-70 hover:opacity-100 transition-opacity shrink-0"
        title="Toggle Full Screen"
      >
        {isFullScreen ? (
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
            <path d="M10 10H4V8h4V4h2v6zm4 0h6V8h-4V4h-2v6zm-4 4H4v2h4v4h2v-6zm4 0h6v2h-4v4h-2v-6z"/>
          </svg>
        ) : (
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
            <path d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm16 0h-2v4h-4v2h6v-6z"/>
          </svg>
        )}
      </button>
    </div>
  );
}
