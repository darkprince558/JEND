"use client";

import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
// @ts-ignore
import StickerPeel from '../retro/StickerPeel';
import TerminalScreen from '../screens/TerminalScreen';
import { useTerminal } from '../../hooks/useTerminal';
import { ScreenTabBar, type Tab } from '../retro/ScreenTabBar';
import { LoadingScreen } from '../retro/LoadingScreen';
import { RetroRays } from '../retro/RetroRays';
import { ActivityProvider } from '../../hooks/useActivity';
import { SidePanel } from '../retro/SidePanel';

import { SendScreen } from '../screens/SendScreen';
import { ReceiveScreen } from '../screens/ReceiveScreen';
import { QRScreen } from '../screens/QRScreen';
import { ConnectScreen } from '../screens/ConnectScreen';
import { InstallScreen } from '../screens/InstallScreen';
import { TutorialScreen } from '../screens/TutorialScreen';
import { InternalsScreen } from '../screens/InternalsScreen';

const ALL_TABS: Tab[] = ['TERMINAL', 'SEND', 'RECV', 'QR', 'CONNECT', 'INSTALL', 'GUIDE', 'SYSTEM'];

const LED_COLORS = [
  { color: '#ef4444', dim: 'rgba(239,68,68,0.1)', mid: 'rgba(239,68,68,0.7)', bright: 'rgba(239,68,68,1)', wide: 'rgba(239,68,68,0.3)' }, // red
  { color: '#eab308', dim: 'rgba(234,179,8,0.1)', mid: 'rgba(234,179,8,0.7)', bright: 'rgba(234,179,8,1)', wide: 'rgba(234,179,8,0.3)' }, // yellow
  { color: '#22c55e', dim: 'rgba(34,197,94,0.1)', mid: 'rgba(34,197,94,0.7)', bright: 'rgba(34,197,94,1)', wide: 'rgba(34,197,94,0.3)' }, // green
  { color: '#3b82f6', dim: 'rgba(59,130,246,0.1)', mid: 'rgba(59,130,246,0.7)', bright: 'rgba(59,130,246,1)', wide: 'rgba(59,130,246,0.3)' }, // blue
];

const PixelExpandIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6 sm:w-8 sm:h-8" style={{ shapeRendering: 'crispEdges' }}>
    <path d="M2 2 h 8 v 2 h -6 v 6 h -2 z"/>
    <rect x="4" y="4" width="2" height="2"/>
    <rect x="6" y="6" width="2" height="2"/>
    <rect x="8" y="8" width="2" height="2"/>
    
    <path d="M22 2 h -8 v 2 h 6 v 6 h 2 z"/>
    <rect x="18" y="4" width="2" height="2"/>
    <rect x="16" y="6" width="2" height="2"/>
    <rect x="14" y="8" width="2" height="2"/>
    
    <path d="M2 22 h 8 v -2 h -6 v -6 h -2 z"/>
    <rect x="4" y="18" width="2" height="2"/>
    <rect x="6" y="16" width="2" height="2"/>
    <rect x="8" y="14" width="2" height="2"/>
    
    <path d="M22 22 h -8 v -2 h 6 v -6 h 2 z"/>
    <rect x="18" y="18" width="2" height="2"/>
    <rect x="16" y="16" width="2" height="2"/>
    <rect x="14" y="14" width="2" height="2"/>
  </svg>
);

const PixelCollapseIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6 sm:w-8 sm:h-8" style={{ shapeRendering: 'crispEdges' }}>
    <path d="M10 10 h -8 v -2 h 6 v -6 h 2 z"/>
    <rect x="8" y="8" width="2" height="2"/>
    <rect x="6" y="6" width="2" height="2"/>
    
    <path d="M14 10 h 8 v -2 h -6 v -6 h -2 z"/>
    <rect x="14" y="8" width="2" height="2"/>
    <rect x="16" y="6" width="2" height="2"/>
    
    <path d="M10 14 h -8 v 2 h 6 v 6 h 2 z"/>
    <rect x="8" y="14" width="2" height="2"/>
    <rect x="6" y="16" width="2" height="2"/>
    
    <path d="M14 14 h 8 v 2 h -6 v 6 h -2 z"/>
    <rect x="14" y="14" width="2" height="2"/>
    <rect x="16" y="16" width="2" height="2"/>
  </svg>
);

export default function Device() {
  const [activeTab, setActiveTab] = useState<Tab>('TERMINAL');
  const [leds, setLeds] = useState(Array(12).fill(false));
  const [command, setCommand] = useState('');
  const [selectionStart, setSelectionStart] = useState(0);
  const [selectionEnd, setSelectionEnd] = useState(0);
  const [isExpanded, setIsExpanded] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isTransferring, setIsTransferring] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(true);
  const [isAppMode, setIsAppMode] = useState(false);

  const handleActiveChange = useCallback((active: boolean) => {
    setIsTransferring(active);
  }, []);

  // Apply dark/light mode to root
  useEffect(() => {
    document.documentElement.classList.toggle('light-mode', !isDarkMode);
  }, [isDarkMode]);

  // Initialize active tab based on URL path
  useEffect(() => {
    const path = window.location.pathname;
    if (path.startsWith('/u/')) {
      setActiveTab('SEND');
    } else if (path.startsWith('/d/') || path === '/receive') {
      setActiveTab('RECV');
    } else if (path.startsWith('/c/')) {
      setActiveTab('CONNECT');
    }
  }, []);

  const handleShowGuide = useCallback(() => {
    setActiveTab('GUIDE');
    setIsExpanded(true);
  }, []);

  // Real Terminal Logic
  const { history, executeCommand } = useTerminal();

  const [ledColorIdx, setLedColorIdx] = useState(0);
  const ledColor = LED_COLORS[ledColorIdx];

  // LED Loading Bar Animation — slowed to reduce re-renders
  useEffect(() => {
    let current = 0;
    const interval = setInterval(() => {
      setLeds(() => {
        const next = Array(12).fill(false);
        next[current] = true;
        current = (current + 1) % 12;
        return next;
      });
    }, 400);
    return () => clearInterval(interval);
  }, []);

  // Power LED color cycle
  useEffect(() => {
    const interval = setInterval(() => {
      setLedColorIdx(i => (i + 1) % LED_COLORS.length);
    }, 8000);
    return () => clearInterval(interval);
  }, []);

  if (isAppMode) {
    return (
      <div className="relative w-full min-h-screen flex bg-[#0a0a0a] overflow-hidden">
        <RetroRays rayCount={isTransferring ? 8 : 3} angle={-45} className="opacity-20" />
        <SidePanel
          isDarkMode={isDarkMode}
          onToggleDark={() => setIsDarkMode(d => !d)}
          isAppMode={isAppMode}
          onToggleAppMode={() => setIsAppMode(false)}
          onShowGuide={handleShowGuide}
        />
        {/* Full-screen screen panel */}
        <div className="relative z-10 flex flex-col w-full h-screen ml-[64px] transition-all duration-300 border-l border-white/5 shadow-[0_0_40px_rgba(0,0,0,0.5)]">
          <div className="text-jend-fg">
            <ScreenTabBar
              activeTab={activeTab}
              setTab={setActiveTab}
              isFullScreen={true}
              setIsFullScreen={() => setIsAppMode(false)}
            />
          </div>
          <div className="flex-1 overflow-hidden relative bg-jend-bg text-jend-fg">
            <ActivityProvider onActiveChange={handleActiveChange}>
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeTab}
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  transition={{ duration: 0.15 }}
                  className="absolute inset-0"
                >
                  {activeTab === 'TERMINAL' && (
                    <TerminalScreen
                      history={history}
                      command={command}
                      setCommand={setCommand}
                      selectionStart={selectionStart}
                      selectionEnd={selectionEnd}
                      setSelectionStart={setSelectionStart}
                      setSelectionEnd={setSelectionEnd}
                      onExecute={(cmd, mode) => { executeCommand(cmd, mode); setCommand(''); }}
                    />
                  )}
                  {activeTab === 'SEND' && <SendScreen />}
                  {activeTab === 'RECV' && <ReceiveScreen />}
                  {activeTab === 'QR' && <QRScreen />}
                  {activeTab === 'CONNECT' && <ConnectScreen />}
                  {activeTab === 'INSTALL' && <InstallScreen />}
                  {activeTab === 'GUIDE' && <TutorialScreen />}
                  {activeTab === 'SYSTEM' && <InternalsScreen />}
                </motion.div>
              </AnimatePresence>
            </ActivityProvider>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full min-h-screen flex items-center justify-center bg-[#0a0a0a] p-4 sm:p-8 overflow-hidden">
      {/* RetroRays background — subtle idle, intense during loading/transfer */}
      <RetroRays 
        rayCount={!hasLoaded ? 10 : isTransferring ? 10 : 4} 
        angle={-45}
        className="opacity-30"
      />

      {/* Sidebar */}
      <SidePanel
        isDarkMode={isDarkMode}
        onToggleDark={() => setIsDarkMode(d => !d)}
        isAppMode={isAppMode}
        onToggleAppMode={() => setIsAppMode(true)}
        onShowGuide={handleShowGuide}
      />

      {/* Main Device Container */}
      <motion.div
        initial={{ scale: 0.95, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.5, ease: "easeOut" }}
        className="relative z-10 w-full max-w-[800px] h-[85vh] min-h-[650px] max-h-[800px] plastic-casing rounded-[30px] sm:rounded-[40px] p-4 sm:p-8 flex flex-col"
      >
        {/* PCB Background */}
        <div className="absolute inset-3 sm:inset-5 rounded-[20px] sm:rounded-[30px] pcb-pattern pointer-events-none z-0 overflow-hidden">
          {/* Internal Electronic Components */}
          {/* Top Edge (Visible above screen) */}
          <div className="absolute top-4 left-1/4 w-12 h-12 ic-chip" />
          <div className="absolute top-6 left-12 w-4 h-2 smd-resistor" />
          <div className="absolute top-10 left-12 w-4 h-2 smd-cap" />
          <div className="absolute top-8 left-16 w-4 h-2 smd-cap" />
          <div className="absolute top-4 right-1/4 w-8 h-8 ic-chip" />
          <div className="absolute top-6 right-1/3 w-4 h-2 smd-resistor" />
          <div className="absolute top-12 right-1/4 w-4 h-2 smd-cap" />
          <div className="absolute top-4 right-[30%] w-6 h-6 ic-chip" />

          {/* Left Edge (Moved down to be visible beside/below screen) */}
          <div className="absolute bottom-[40%] left-4 w-6 h-16 ic-chip" />
          <div className="absolute bottom-[45%] left-6 w-4 h-2 smd-resistor rotate-90" />
          <div className="absolute bottom-[50%] left-6 w-4 h-2 smd-cap rotate-90" />
          <div className="absolute bottom-[35%] left-4 w-8 h-8 ic-chip" />

          {/* Right Edge (Moved down) */}
          <div className="absolute bottom-[40%] right-4 w-10 h-10 ic-chip" />
          <div className="absolute bottom-[45%] right-6 w-12 h-12 battery-cell" />
          <div className="absolute bottom-[55%] right-4 w-4 h-2 smd-cap rotate-90" />
          <div className="absolute bottom-[35%] right-4 w-6 h-12 ic-chip" />

          {/* Bottom Left (Around D-Pad) */}
          <div className="absolute bottom-[160px] sm:bottom-[120px] left-6 sm:left-12 w-10 h-10 ic-chip" />
          <div className="absolute bottom-[180px] sm:bottom-[140px] left-10 w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[180px] sm:bottom-[140px] left-14 w-4 h-2 smd-cap" />
          <div className="absolute bottom-[100px] sm:bottom-[60px] left-32 sm:left-48 w-6 h-6 capacitor" />
          <div className="absolute bottom-[80px] sm:bottom-[40px] left-36 sm:left-52 w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[100px] sm:bottom-[60px] left-4 w-8 h-8 ic-chip" />
          <div className="absolute bottom-[140px] sm:bottom-[100px] left-32 sm:left-44 w-4 h-2 smd-cap" />
          <div className="absolute bottom-[130px] sm:bottom-[90px] left-32 sm:left-44 w-4 h-2 smd-resistor" />

          {/* Bottom Right (Around Action Buttons) */}
          <div className="absolute bottom-[160px] sm:bottom-[120px] right-28 sm:right-40 w-12 h-12 ic-chip" />
          <div className="absolute bottom-[140px] sm:bottom-[100px] right-40 w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[130px] sm:bottom-[90px] right-40 w-4 h-2 smd-cap" />
          <div className="absolute bottom-[80px] sm:bottom-[40px] right-32 sm:right-48 w-8 h-8 ic-chip rotate-45" />
          <div className="absolute bottom-[180px] sm:bottom-[140px] right-8 w-6 h-6 capacitor" />
          <div className="absolute bottom-[140px] sm:bottom-[100px] right-20 sm:right-32 w-6 h-6 ic-chip" />
          <div className="absolute bottom-[120px] sm:bottom-[80px] right-20 sm:right-32 w-4 h-2 smd-resistor" />

          {/* Bottom Center (Under Media Controls) */}
          <div className="absolute bottom-[60px] sm:bottom-[30px] left-1/2 -translate-x-1/2 w-20 h-10 ic-chip" />
          <div className="absolute bottom-[40px] sm:bottom-[10px] left-[45%] w-4 h-2 smd-cap" />
          <div className="absolute bottom-[40px] sm:bottom-[10px] left-[55%] w-4 h-2 smd-cap" />
          <div className="absolute bottom-[100px] sm:bottom-[70px] left-[48%] w-5 h-5 capacitor" />
          <div className="absolute bottom-[120px] sm:bottom-[90px] left-[52%] w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[120px] sm:bottom-[90px] left-[44%] w-4 h-2 smd-resistor" />

          {/* LED Strip Controller */}
          <div className="absolute bottom-[210px] sm:bottom-[174px] left-1/2 -translate-x-1/2 w-40 sm:w-56 h-8 ic-chip" />
          <div className="absolute bottom-[222px] sm:bottom-[186px] left-[42%] w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[222px] sm:bottom-[186px] left-[58%] w-4 h-2 smd-resistor" />
          <div className="absolute bottom-[206px] sm:bottom-[170px] left-[35%] w-6 h-6 ic-chip" />
          <div className="absolute bottom-[206px] sm:bottom-[170px] right-[35%] w-6 h-6 ic-chip" />

          {/* Speaker Box */}
          <div className="absolute top-6 right-8 sm:right-12 w-32 h-12 metal-box" />

          {/* D-Pad Contacts */}
          <div className="absolute bottom-20 sm:bottom-3 left-3 sm:left-9 w-24 sm:w-32 h-24 sm:h-32 rounded-full border-2 border-[#b8860b] opacity-50 flex items-center justify-center">
            <div className="w-16 sm:w-20 h-16 sm:h-20 border-2 border-[#b8860b] rounded-full" />
            <div className="absolute w-2 h-20 sm:h-28 bg-[#b8860b]" />
            <div className="absolute w-20 sm:w-28 h-2 bg-[#b8860b]" />
          </div>

          {/* Action Button Contacts */}
          {/* Button A */}
          <div className="absolute bottom-[116px] sm:bottom-[60px] right-[68px] sm:right-[116px] w-12 sm:w-16 h-12 sm:h-16 rounded-full border-2 border-[#b8860b] opacity-50 flex items-center justify-center">
            <div className="w-8 sm:w-10 h-8 sm:h-10 border-2 border-[#b8860b] rounded-full" />
            <div className="absolute w-1 h-10 sm:h-12 bg-[#b8860b] rotate-45" />
            <div className="absolute w-10 sm:w-12 h-1 bg-[#b8860b] rotate-45" />
          </div>
          {/* Button B */}
          <div className="absolute bottom-[92px] sm:bottom-7 right-3 sm:right-9 w-12 sm:w-16 h-12 sm:h-16 rounded-full border-2 border-[#b8860b] opacity-50 flex items-center justify-center">
            <div className="w-8 sm:w-10 h-8 sm:h-10 border-2 border-[#b8860b] rounded-full" />
            <div className="absolute w-1 h-10 sm:h-12 bg-[#b8860b] rotate-45" />
            <div className="absolute w-10 sm:w-12 h-1 bg-[#b8860b] rotate-45" />
          </div>
        </div>

        {/* Screws */}
        <div className="absolute top-4 left-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center rotate-45">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>
        <div className="absolute top-4 right-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center -rotate-45">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>
        <div className="absolute bottom-4 left-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center -rotate-12">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>
        <div className="absolute bottom-4 right-4 w-5 h-5 rounded-full screw-hole flex items-center justify-center z-10">
          <div className="w-3.5 h-3.5 rounded-full screw-head flex items-center justify-center rotate-90">
            <div className="w-full h-[1.5px] screw-slot" />
          </div>
        </div>

        {/* JEND Branding — etched CLI block-art + arrow sticker */}
        <div className="absolute z-50 flex items-center" style={{ top: '6px', left: '13%', gap: '4px' }}>
          {/* Block-art JEND — same as the CLI banner, etched into plastic */}
          <pre
            className="select-none m-0 p-0 leading-none"
            style={{
              position: 'relative',
              top: '-15px',
              fontFamily: "'Courier New', Courier, monospace",
              fontSize: '7px',
              lineHeight: '1.1',
              letterSpacing: '0',
              color: 'rgba(231, 220, 255, 0.94)',
              textShadow: `
                -1px -1px 1px rgba(0,0,0,0.95),
                1px 1px 1px rgba(255,255,255,0.1),
                0px 2px 4px rgba(0,0,0,0.8)
              `,
              whiteSpace: 'pre',
              userSelect: 'none',
            }}
          >{`     ██╗███████╗███╗   ██╗██████╗ 
     ██║██╔════╝████╗  ██║██╔══██╗
     ██║█████╗  ██╔██╗ ██║██║  ██║
██   ██║██╔══╝  ██║╚██╗██║██║  ██║
╚█████╔╝███████╗██║ ╚████║██████╔╝
 ╚════╝ ╚══════╝╚═╝  ╚═══╝╚═════╝`}</pre>

          {/* Arrow sticker */}
          <a
            href="https://jend.app"
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'block',
              width: '200px',
              height: '100px',
              transform: 'scale(0.405)',
              transformOrigin: 'top left',
              flexShrink: 0,
              marginRight: '-119px',
            }}
          >
            <StickerPeel
              imageSrc="/sticker.png"
              width={200}
              rotate={0}
              peelBackHoverPct={25}
              peelBackActivePct={35}
              shadowIntensity={0.5}
              lightingIntensity={0.1}
              initialPosition={{ x: 0, y: 0 }}
              peelDirection={0}
            />
          </a>
        </div>

        {/* Content Wrapper */}
        <div className="relative z-10 flex flex-col h-full font-pixel">
          {/* Device Header/Branding */}
          <div className="flex justify-between items-center mb-6 px-4 relative">
            <div className="font-pixel font-bold text-white/90 tracking-widest text-xl flex items-center gap-3 drop-shadow-md">
              <div
                className="w-3.5 h-3.5 rounded-full power-led"
                style={{
                  '--led-color': ledColor.color,
                  '--led-glow-dim': ledColor.dim,
                  '--led-glow-mid': ledColor.mid,
                  '--led-glow-bright': ledColor.bright,
                  '--led-glow-wide': ledColor.wide,
                } as React.CSSProperties}
              />
            </div>
            <div className="flex gap-2">
              <div className="w-12 h-2.5 rounded-full speaker-grill" />
              <div className="w-12 h-2.5 rounded-full speaker-grill" />
              <div className="w-12 h-2.5 rounded-full speaker-grill" />
            </div>
          </div>

          {/* The Screen Area */}
          <div className="flex-1 min-h-0 screen-bezel rounded-2xl p-2 sm:p-3 relative">
            <div className="w-full h-full screen-inner rounded-xl relative flex flex-col">
              {/* Screen Bezel Reflection */}
              <div className="absolute inset-0 rounded-xl border border-white/10 pointer-events-none z-20" />
              <div className="absolute top-0 left-0 right-0 h-32 bg-gradient-to-b from-white/10 to-transparent pointer-events-none z-20" />

              <div className="flex-1 overflow-hidden relative z-10 flex flex-col">
                {!hasLoaded ? (
                  <LoadingScreen onComplete={() => setHasLoaded(true)} />
                ) : (
                  <>
                    {/* Tab bar — only visible in expanded mode */}
                    {isExpanded && (
                      <ScreenTabBar
                        activeTab={activeTab}
                        setTab={setActiveTab}
                        isFullScreen={isExpanded}
                        setIsFullScreen={setIsExpanded}
                      />
                    )}

                    {/* Screen header — only when tab bar is NOT shown */}
                    {!isExpanded && (
                      <div className="flex justify-between items-start pt-6 px-6 mb-4 border-b-2 border-current pb-2 shrink-0 font-pixel text-xl">
                        <h1 className="text-4xl uppercase tracking-widest leading-none m-0 pt-1">
                          {activeTab}
                        </h1>
                        <button 
                          onClick={(e) => {
                            e.stopPropagation();
                            setIsExpanded(!isExpanded);
                          }}
                          className="p-2 -mt-2 -mr-2 text-current/60 hover:text-current transition-colors flex items-center justify-center cursor-pointer"
                          title={isExpanded ? "Minimize" : "Expand"}
                        >
                          {isExpanded ? <PixelCollapseIcon /> : <PixelExpandIcon />}
                        </button>
                      </div>
                    )}

                    {/* Screen content */}
                    <div className="flex-1 overflow-hidden relative">
                      <ActivityProvider onActiveChange={handleActiveChange}>
                      <AnimatePresence mode="wait">
                        <motion.div
                          key={activeTab}
                          initial={{ opacity: 0, x: 20 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: -20 }}
                          transition={{ duration: 0.2 }}
                          className="absolute inset-0"
                        >
                          {activeTab === 'TERMINAL' && (
                            <TerminalScreen 
                              history={history}
                              command={command}
                              setCommand={setCommand}
                              selectionStart={selectionStart}
                              selectionEnd={selectionEnd}
                              setSelectionStart={setSelectionStart}
                              setSelectionEnd={setSelectionEnd}
                              onExecute={(cmd, mode) => {
                                executeCommand(cmd, mode);
                                setCommand('');
                              }}
                            />
                          )}
                          {activeTab === 'SEND' && <SendScreen />}
                          {activeTab === 'RECV' && <ReceiveScreen />}
                          {activeTab === 'QR' && <QRScreen />}
                          {activeTab === 'CONNECT' && <ConnectScreen />}
                          {activeTab === 'INSTALL' && <InstallScreen />}
                          {activeTab === 'GUIDE' && <TutorialScreen />}
                          {activeTab === 'SYSTEM' && <InternalsScreen />}
                        </motion.div>
                      </AnimatePresence>
                      </ActivityProvider>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Lower Control Area */}
          {!isExpanded && (
            <div className="mt-6 flex flex-col gap-6">
              {/* LED Loading Bar */}
              <div className="flex justify-center relative">
              <div className="absolute inset-0 bg-red-500/10 blur-xl rounded-full pointer-events-none" />
              <div className="led-strip p-1.5 flex gap-1.5 rounded-md relative z-10">
                {leds.map((isActive, i) => (
                  <div key={i} className={`led-pixel w-2 h-4 sm:w-3 sm:h-5 rounded-sm bg-[#111] ${isActive ? 'active' : ''}`} />
                ))}
              </div>
            </div>

            {/* Controls */}
            <div className="flex flex-wrap sm:flex-nowrap justify-between items-center sm:items-end px-2 sm:px-6 gap-y-6 sm:gap-0">
              {/* D-Pad */}
              <div className="recessed-hole rounded-full p-2 w-24 h-24 sm:w-32 sm:h-32 relative flex items-center justify-center shrink-0">
                <div className="relative w-full h-full">
                  {/* Up — previous tab */}
                  <div className="absolute top-0 left-1/2 -translate-x-1/2 w-7 h-9 sm:w-10 sm:h-12 z-10">
                    <button onClick={() => { const idx = ALL_TABS.indexOf(activeTab); setActiveTab(ALL_TABS[(idx - 1 + ALL_TABS.length) % ALL_TABS.length]); }} className="w-full h-full btn-3d rounded-t-md flex items-start justify-center pt-1 sm:pt-2">
                      <span className="font-pixel etched-text text-xl sm:text-2xl leading-none">^</span>
                    </button>
                  </div>
                  {/* Down — next tab */}
                  <div className="absolute bottom-0 left-1/2 -translate-x-1/2 w-7 h-9 sm:w-10 sm:h-12 z-10">
                    <button onClick={() => { const idx = ALL_TABS.indexOf(activeTab); setActiveTab(ALL_TABS[(idx + 1) % ALL_TABS.length]); }} className="w-full h-full btn-3d rounded-b-md flex items-end justify-center pb-1 sm:pb-2">
                      <span className="font-pixel etched-text text-xl sm:text-2xl leading-none">v</span>
                    </button>
                  </div>
                  {/* Left — previous tab */}
                  <div className="absolute left-0 top-1/2 -translate-y-1/2 w-9 h-7 sm:w-12 sm:h-10 z-10">
                    <button onClick={() => { const idx = ALL_TABS.indexOf(activeTab); setActiveTab(ALL_TABS[(idx - 1 + ALL_TABS.length) % ALL_TABS.length]); }} className="w-full h-full btn-3d rounded-l-md flex items-center justify-start pl-1 sm:pl-2">
                      <span className="font-pixel etched-text text-xl sm:text-2xl leading-none">&lt;</span>
                    </button>
                  </div>
                  {/* Right — next tab */}
                  <div className="absolute right-0 top-1/2 -translate-y-1/2 w-9 h-7 sm:w-12 sm:h-10 z-10">
                    <button onClick={() => { const idx = ALL_TABS.indexOf(activeTab); setActiveTab(ALL_TABS[(idx + 1) % ALL_TABS.length]); }} className="w-full h-full btn-3d rounded-r-md flex items-center justify-end pr-1 sm:pr-2">
                      <span className="font-pixel etched-text text-xl sm:text-2xl leading-none">&gt;</span>
                    </button>
                  </div>
                  {/* Center — go home */}
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 sm:w-10 sm:h-10 z-20">
                    <button onClick={() => setActiveTab('TERMINAL')} className="w-full h-full btn-3d flex items-center justify-center">
                      <span className="font-pixel etched-text text-xl sm:text-2xl leading-none">O</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Media Controls */}
              <div className="recessed-hole rounded-full p-1.5 sm:p-3 flex gap-1.5 sm:gap-3 order-last sm:order-none w-full sm:w-auto justify-center mt-2 sm:mt-0">
                <button className="btn-3d w-8 h-8 sm:w-10 sm:h-10 rounded-full flex items-center justify-center">
                  <span className="font-pixel etched-text text-sm sm:text-base leading-none">&lt;&lt;</span>
                </button>
                <button className="btn-3d w-10 h-10 sm:w-12 sm:h-12 rounded-full flex items-center justify-center">
                  <span className="font-pixel etched-text text-lg sm:text-xl leading-none ml-1">|&gt;</span>
                </button>
                <button className="btn-3d w-8 h-8 sm:w-10 sm:h-10 rounded-full flex items-center justify-center">
                  <span className="font-pixel etched-text text-sm sm:text-base leading-none">[]</span>
                </button>
                <button className="btn-3d w-8 h-8 sm:w-10 sm:h-10 rounded-full flex items-center justify-center">
                  <span className="font-pixel etched-text text-sm sm:text-base leading-none">&gt;&gt;</span>
                </button>
              </div>

              {/* Action Buttons */}
              <div className="recessed-hole rounded-[30px] sm:rounded-[40px] p-2 sm:p-4 flex gap-2 sm:gap-4 rotate-[-15deg] shrink-0">
                <div className="flex flex-col items-center gap-1">
                  <button onClick={() => setActiveTab('SEND')} className="btn-3d w-10 h-10 sm:w-12 sm:h-12 rounded-full flex items-center justify-center font-pixel text-xl sm:text-2xl etched-text">A</button>
                  <span className="text-[8px] sm:text-[10px] text-white/60 font-bold tracking-widest etched-text">SEND</span>
                </div>
                <div className="flex flex-col items-center gap-1 mt-4 sm:mt-6">
                  <button onClick={() => setActiveTab('RECV')} className="btn-3d w-10 h-10 sm:w-12 sm:h-12 rounded-full flex items-center justify-center font-pixel text-xl sm:text-2xl etched-text">B</button>
                  <span className="text-[8px] sm:text-[10px] text-white/60 font-bold tracking-widest etched-text">RECV</span>
                </div>
              </div>
            </div>
          </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}
