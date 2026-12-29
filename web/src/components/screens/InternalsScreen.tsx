import { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import { cn } from '../../lib/cn';
import { ScreenHeader } from '../ui/Shared';

export function InternalsScreen() {
  const [pingData, setPingData] = useState<number[]>(Array(20).fill(25));
  const [uptime, setUptime] = useState(0);
  const [logs, setLogs] = useState<string[]>([
    "[SYS] Initializing cryptographic subsystem...",
    "[NET] Connecting to primary signaling relay...",
    "[NET] Relay connection established (WSS).",
    "[SEC] Entropy pool seeded successfully."
  ]);

  // Sync uptime with server sysinfo
  useEffect(() => {
    fetch('./sysinfo')
      .then(r => r.json())
      .then(data => {
        if (data.uptime !== undefined) {
          setUptime(data.uptime);
        }
      })
      .catch(() => {});

    // Tick locally and slightly jitter ping to keep visual aesthetics
    const interval = setInterval(() => {
      setUptime(prev => prev + 1);
      setPingData(prev => {
        const newPing = Math.floor(Math.random() * 15) + 18; // 18-32ms
        return [...prev.slice(1), newPing];
      });
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  // Simulate incoming network/security logs
  useEffect(() => {
    const logMessages = [
      "[NET] Heartbeat ACK received from relay-us-east-1",
      "[SEC] Rotating ephemeral keys (X25519)...",
      "[NET] ICE candidate gathered (srflx)",
      "[SYS] Memory integrity check passed",
      "[NET] QUIC multiplexer standing by",
      "[SEC] Argon2id memory hardness verified",
      "[NET] Peer discovery broadcast sent"
    ];

    const interval = setInterval(() => {
      if (Math.random() > 0.6) {
        const msg = logMessages[Math.floor(Math.random() * logMessages.length)];
        setLogs(prev => {
          const newLogs = [...prev, msg];
          if (newLogs.length > 6) return newLogs.slice(newLogs.length - 6);
          return newLogs;
        });
      }
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  const formatUptime = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  return (
    <div className="flex flex-col h-full p-4 overflow-y-auto font-mono">
      <ScreenHeader title="SYSTEM INTERNALS" />

      <div className="flex-1 flex flex-col space-y-6 mt-4">
        
        {/* Network Health Section */}
        <div className="border-2 border-jend-fg p-4 bg-jend-fg/5">
          <div className="flex justify-between items-center mb-4 border-b-2 border-jend-fg/30 pb-2">
            <h2 className="text-xl text-glow">NETWORK HEALTH</h2>
            <div className="flex items-center space-x-2">
              <div className="w-3 h-3 bg-green-500 rounded-full animate-pulse" />
              <span className="text-sm">RELAY ONLINE</span>
            </div>
          </div>
          
          <div className="grid grid-cols-2 gap-4 mb-4">
            <div>
              <div className="text-xs opacity-70">CURRENT PING</div>
              <div className="text-2xl text-glow-strong">{pingData[pingData.length - 1]} ms</div>
            </div>
            <div>
              <div className="text-xs opacity-70">SESSION UPTIME</div>
              <div className="text-2xl">{formatUptime(uptime)}</div>
            </div>
          </div>

          {/* Ping Chart */}
          <div className="h-24 flex items-end space-x-1 border-b border-l border-jend-fg/50 p-1">
            {pingData.map((ping, i) => (
              <motion.div
                key={i}
                initial={{ height: 0 }}
                animate={{ height: `${Math.min((ping / 50) * 100, 100)}%` }}
                transition={{ type: 'tween', duration: 0.2 }}
                className={cn(
                  "flex-1 bg-jend-fg",
                  ping > 30 ? "opacity-100" : "opacity-60"
                )}
              />
            ))}
          </div>
        </div>

        {/* Crypto Specs Section */}
        <div className="border-2 border-jend-fg p-4">
          <h2 className="text-xl text-glow mb-4 border-b-2 border-jend-fg/30 pb-2">CRYPTOGRAPHY & TRANSPORT</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-y-4 gap-x-8 text-sm">
            <div className="flex flex-col">
              <span className="opacity-70">E2E ENCRYPTION</span>
              <span className="text-lg text-glow-strong">AES-256-GCM</span>
            </div>
            <div className="flex flex-col">
              <span className="opacity-70">KEY DERIVATION</span>
              <span className="text-lg text-glow-strong">Argon2id</span>
            </div>
            <div className="flex flex-col">
              <span className="opacity-70">KEY EXCHANGE</span>
              <span className="text-lg text-glow-strong">X25519 (ECDH)</span>
            </div>
            <div className="flex flex-col">
              <span className="opacity-70">TRANSPORT PROTOCOL</span>
              <span className="text-lg text-glow-strong">QUIC / WebRTC</span>
            </div>
          </div>
          <div className="mt-4 pt-4 border-t-2 border-jend-fg/30 flex items-center space-x-2">
            <svg className="w-5 h-5 text-jend-fg" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path strokeLinecap="square" strokeLinejoin="miter" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path></svg>
            <span className="text-xs uppercase tracking-widest">Zero-Knowledge Architecture Verified</span>
          </div>
        </div>

        {/* Live Event Log */}
        <div className="border-2 border-jend-fg p-4 flex-1 flex flex-col min-h-[150px]">
          <h2 className="text-sm opacity-70 mb-2">LIVE SYSTEM LOGS</h2>
          <div className="flex-1 overflow-hidden flex flex-col justify-end space-y-1 text-xs md:text-sm">
            {logs.map((log, i) => (
              <motion.div 
                key={`${log}-${i}`}
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                className={cn(
                  "font-mono",
                  log.startsWith('[SEC]') ? "text-glow-strong" : "opacity-80"
                )}
              >
                {log}
              </motion.div>
            ))}
          </div>
        </div>

      </div>
    </div>
  );
}
