import { makeWebCode, receiveArgument } from '../lib/transferCode';
import React, { useState, useCallback, useRef } from 'react';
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
        input.click();
      });
    };

    const CHUNK_SIZE = 16384; // 16KB chunks to avoid WebRTC max message size issues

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
          
          rtc.onSignalDebug = (msg: any) => printRaw(`\x1b[90m[debug]\x1b[0m ${msg}`);
          rtc.onError = (err: any) => printRaw(`\x1b[31m[error]\x1b[0m ${err}`);
          rtc.onDataChannelOpen = async () => {
             printRaw(`\x1b[32m[success]\x1b[0m Connected to receiver! Starting transfer...`);
             
             const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
             
             // Send metadata first
             rtc.sendData(JSON.stringify({ 
               type: 'file-meta', 
               name: file.name, 
               size: file.size, 
               totalChunks 
             }));

             // Send file chunks
             for (let i = 0; i < totalChunks; i++) {
               const start = i * CHUNK_SIZE;
               const end = Math.min(start + CHUNK_SIZE, file.size);
               const chunk = file.slice(start, end);
               const buffer = await chunk.arrayBuffer();
               rtc.sendData(buffer);
             }

             printRaw(`\x1b[32m[success]\x1b[0m File transfer complete!`);
          };
          
          rtc.onMessageReceived = (data: any) => printRaw(`\x1b[36m[peer]\x1b[0m ${data}`);

          try {
            printRaw(`Connecting to signaling server...`);
            const code = mode === 'CLI' ? generate3WordCode() : makeWebCode();
            await rtc.connectSignalingServer(code, true);
            
            printRaw(`Waiting for receiver... (Code: \x1b[32m${code}\x1b[0m)`);
            await rtc.startAsSender();
          } catch (e: any) {
            printRaw(`\x1b[31m[error]\x1b[0m ${e.message}`);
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
             
             rtc.onSignalDebug = (msg: any) => printRaw(`\x1b[90m[debug]\x1b[0m ${msg}`);
             rtc.onError = (err: any) => printRaw(`\x1b[31m[error]\x1b[0m ${err}`);
             let receivedChunks: ArrayBuffer[] = [];
             let expectedChunks = 0;
             let incomingFileName = 'download';
             
             rtc.onDataChannelOpen = () => {
                printRaw(`\x1b[32m[success]\x1b[0m Connected to sender! Waiting for file...`);
             };
             rtc.onMessageReceived = (data: any) => {
                if (typeof data === 'string') {
                  try {
                    const parsed = JSON.parse(data);
                    if (parsed.type === 'file-meta') {
                      incomingFileName = parsed.name;
                      expectedChunks = parsed.totalChunks;
                      printRaw(`Receiving: ${incomingFileName} (${(parsed.size / 1024).toFixed(2)} KB)`);
                      receivedChunks = [];
                    } else if (parsed.type === 'text') {
                      printRaw(`\x1b[36m[peer text]\x1b[0m ${parsed.payload}`);
                    }
                  } catch {
                    printRaw(`\x1b[36m[peer raw string]\x1b[0m ${data}`);
                  }
                } else if (data instanceof ArrayBuffer) {
                  // It's a binary chunk
                  receivedChunks.push(data);
                  
                  if (receivedChunks.length === expectedChunks) {
                    printRaw(`\x1b[32m[success]\x1b[0m Transfer complete. Assembling file...`);
                    const blob = new Blob(receivedChunks);
                    const url = URL.createObjectURL(blob);
                    
                    // Create a simulated click to download the file natively
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = incomingFileName;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                    
                    printRaw(`\x1b[32m[download complete]\x1b[0m Saved ${incomingFileName} to your computer.`);
                  }
                }
             };

             try {
                await rtc.connectSignalingServer(code, false);
             } catch (e: any) {
                printRaw(`\x1b[31m[error]\x1b[0m ${e.message}`);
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
