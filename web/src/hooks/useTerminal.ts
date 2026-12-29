import { makeWebCode, receiveArgument } from '../lib/transferCode';
import { receiveOne, saveIncoming } from '../lib/incomingTransfer';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { JendWebRTC } from '../lib/webrtc';
import { generate3WordCode } from '../lib/petname';

export interface TerminalEntry {
  command: string;
  output: string | React.ReactNode;
}

export function useTerminal() {
  const [history, setHistory] = useState<TerminalEntry[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const webrtcRef = useRef<JendWebRTC | null>(null);

  useEffect(() => () => webrtcRef.current?.disconnect(), []);
  const clear = useCallback(() => {
    setHistory([]);
  }, []);

  const printRaw = useCallback((output: string | React.ReactNode) => {
    setHistory(prev => [...prev, { command: '', output }]);
  }, []);

  const executeCommand = useCallback(async (commandLine: string, mode: 'WEB' | 'CLI' = 'WEB') => {
    if (!commandLine.trim()) return;
    
    setIsProcessing(true);
    const cmd = commandLine.trim().toLowerCase();
    let output: string | React.ReactNode = '';

    const triggerFilePicker = (): Promise<File | null> => {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.onchange = (e) => {
          const file = (e.target as HTMLInputElement).files?.[0];
          resolve(file || null);
          input.remove();
        };
        input.oncancel = () => resolve(null);
        input.click();
      });
    };

    // If there's an active WebRTC session, allow them to 'exit'
    if (webrtcRef.current && cmd === 'exit') {
      webrtcRef.current.disconnect();
      webrtcRef.current = null;
      printRaw('Connection terminated.');
      setIsProcessing(false);
      return true;
    }

    switch (cmd) {
      case 'clear':
        clear();
        setIsProcessing(false);
        return true;
      case 'help':
        output = 'JEND - Modern P2P File Transfer\n\nUsage:\n  jend [command]\n\nAvailable Commands:\n  send    Send a file or directory\n  receive Receive a file using a code\n  clear   Clear terminal output\n  exit    Close active connection\n  help    Show this message\n\nShortcuts:\n  Use physical D-Pad to navigate menus.\n  Press (A) to Send, (B) to Receive.';
        break;
      case 'jend':
      case 'jend --help':
        output = 'JEND - Modern P2P File Transfer\n\nUsage:\n  jend [command]\n\nAvailable Commands:\n  send    Send a file or directory\n  receive Receive a file using a code\n  exit    Close active connection\n\nFlags:\n  -h, --help   help for jend';
        break;
      default:
        // Parse `jend send <file>` or just `jend send`
        // We'll simulate file passing by just using a random string for now if they type 'jend send'
        if (cmd.startsWith('jend send')) {
          output = `Waiting for file selection...\n`;
          setHistory(prev => [...prev, { command: commandLine, output }]);
          
          const file = await triggerFilePicker();
          if (!file) {
            printRaw(`\x1b[31m[error]\x1b[0m File selection cancelled.`);
            setIsProcessing(false);
            return true;
          }

          printRaw(`Selected: ${file.name} (${(file.size / 1024).toFixed(2)} KB)`);
          
          // Generate a 6 character alphanumeric code
          
          const rtc = new JendWebRTC();
          webrtcRef.current = rtc;
          
          rtc.onSignalDebug = (msg ) => printRaw(`\x1b[90m[debug]\x1b[0m ${msg}`);
          rtc.onError = (err ) => printRaw(`\x1b[31m[error]\x1b[0m ${err}`);
          rtc.onDataChannelOpen = async () => {
             printRaw(`\x1b[32m[success]\x1b[0m Connected to receiver! Starting transfer...`);
             
             try { await rtc.sendFile(file, () => {}); printRaw('Data sent. Waiting for browser receipt.'); }
             catch { printRaw('Transfer interrupted. Check both devices.'); }
          };
          rtc.onMessageReceived = data => {
            if (typeof data !== 'string') return;
            try {
              const msg = JSON.parse(data);
              if (msg.type === 'received' && msg.size === file.size) printRaw('Received in the other browser.');
            } catch { printRaw('Unknown response.'); }
          };
          try {
            printRaw(`Connecting to signaling server...`);
            const code = mode === 'CLI' ? generate3WordCode() : makeWebCode();
            await rtc.connectSignalingServer(code, true);
            
            printRaw(`Waiting for receiver... (Code: \x1b[32m${code}\x1b[0m)`);
            await rtc.startAsSender();
          } catch (e ) {
            printRaw(`\x1b[31m[error]\x1b[0m ${e instanceof Error ? e.message : 'Connection failed'}`);
          }
          
          setIsProcessing(false);
          return true;
          
        } 
        else if (cmd.startsWith('jend receive')) {
           const code = receiveArgument(commandLine);
           if (!code) {
             output = `Error: Missing or invalid code argument for 'receive'.\nUsage: jend receive <code>`;
           } else {
             output = `Connecting to sender using code '\x1b[32m${code}\x1b[0m'...\n`;
             setHistory(prev => [...prev, { command: commandLine, output }]);

             const rtc = new JendWebRTC();
             webrtcRef.current = rtc;
             
             rtc.onSignalDebug = (msg ) => printRaw(`\x1b[90m[debug]\x1b[0m ${msg}`);
             rtc.onError = (err ) => printRaw(`\x1b[31m[error]\x1b[0m ${err}`);
             receiveOne(rtc, () => {}, item => {
               printRaw(React.createElement('button', { className: 'btn-pixel', onClick: () => saveIncoming(item) }, 'Save ' + item.name));
             }, printRaw, size => rtc.sendData(JSON.stringify({type:'received',size})));
             try {
                await rtc.connectSignalingServer(code, false);
             } catch (e ) {
                printRaw(`\x1b[31m[error]\x1b[0m ${e instanceof Error ? e.message : 'Connection failed'}`);
             }

             setIsProcessing(false);
             return true; 
           }
        } else {
          output = `Command not found: ${commandLine.split(' ')[0]}\nType 'help' for a list of commands.`;
        }
    }

    setHistory(prev => [...prev, { command: commandLine, output }]);
    setIsProcessing(false);
    return true;
  }, [clear, printRaw]);

  return { history, isProcessing, executeCommand, clear, printRaw };
}
