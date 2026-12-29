import { useState, useEffect, useRef } from 'react';
import { JendWebRTC } from './lib/webrtc';

export interface ConnectMessage {
  id: string;
  sender: 'You' | 'Peer' | 'System';
  content: string;
  isFile?: boolean;
  fileName?: string;
  fileSize?: number;
}

export function useWebRTCConnect(token: string, isInitiator: boolean = false) {
  const [messages, setMessages] = useState<ConnectMessage[]>([]);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected" | "error">("disconnected");
  const webrtcRef = useRef<JendWebRTC | null>(null);

  const receivedChunksRef = useRef<ArrayBuffer[]>([]);
  const expectedChunksRef = useRef(0);
  const incomingMetaRef = useRef<any>(null);

  useEffect(() => {
    if (!token) return;
    
    setStatus("connecting");
    const rtc = new JendWebRTC();
    webrtcRef.current = rtc;

    rtc.onSignalDebug = () => {
       // Uncomment to debug payload exchange
       // setMessages(prev => [...prev, { id: Math.random().toString(), sender: 'System', content: msg }]);
    };
    
    rtc.onError = (err) => {
       setStatus("error");
       setMessages(prev => [...prev, { id: Math.random().toString(), sender: 'System', content: `Error: ${err}` }]);
    };
    
    rtc.onDataChannelOpen = () => {
       setStatus("connected");
       setMessages(prev => [...prev, { id: Math.random().toString(), sender: 'System', content: 'Connection securely established.' }]);
    };
    
    rtc.onDataChannelClose = () => {
       setStatus("disconnected");
       setMessages(prev => [...prev, { id: Math.random().toString(), sender: 'System', content: 'Peer disconnected.' }]);
    };
    
    rtc.onMessageReceived = (data) => {
       if (typeof data === 'string') {
          try {
             const parsed = JSON.parse(data);
             if (parsed.type === 'text') {
                setMessages(prev => [...prev, { id: Math.random().toString(), sender: 'Peer', content: parsed.payload }]);
             } else if (parsed.type === 'file-meta') {
                incomingMetaRef.current = parsed;
                expectedChunksRef.current = parsed.totalChunks;
                receivedChunksRef.current = [];
                setMessages(prev => [...prev, { 
                   id: Math.random().toString(), 
                   sender: 'System', 
                   content: `Receiving file: ${parsed.name} (${(parsed.size / 1024 / 1024).toFixed(2)} MB)...` 
                }]);
             }
          } catch(e) {}
       } else if (data instanceof ArrayBuffer) {
          receivedChunksRef.current.push(data);
          if (receivedChunksRef.current.length === expectedChunksRef.current) {
             const blob = new Blob(receivedChunksRef.current);
             const url = URL.createObjectURL(blob);
             setMessages(prev => [...prev, {
                 id: Math.random().toString(),
                 sender: 'Peer',
                 content: url,
                 isFile: true,
                 fileName: incomingMetaRef.current?.name || 'download',
                 fileSize: incomingMetaRef.current?.size || 0
             }]);
          }
       }
    };

    rtc.connectSignalingServer(token, isInitiator).then(() => {
        if (isInitiator && webrtcRef.current === rtc) {
           rtc.startAsSender();
        }
    }).catch(_err => {
        if (webrtcRef.current === rtc) setStatus("error");
    });

    return () => {
      webrtcRef.current = null;
      rtc.onError = rtc.onMessageReceived = rtc.onDataChannelClose = rtc.onDataChannelOpen = undefined;
      rtc.disconnect();
      receivedChunksRef.current = [];
      expectedChunksRef.current = 0;
      incomingMetaRef.current = null;
      setMessages([]);
      setStatus("disconnected");
    };
  }, [token, isInitiator]);

  const sendText = (text: string) => {
    if (webrtcRef.current && status === "connected") {
       webrtcRef.current.sendData(JSON.stringify({ type: 'text', payload: text }));
       setMessages(prev => [...prev, { id: Math.random().toString(), sender: 'You', content: text }]);
    }
  };

  const sendFile = async (file: File) => {
    if (webrtcRef.current && status === "connected") {
       setMessages(prev => [...prev, { 
           id: Math.random().toString(), 
           sender: 'You', 
           content: '', 
           isFile: true, 
           fileName: file.name, 
           fileSize: file.size 
       }]);

       const rtc = webrtcRef.current;
       const CHUNK_SIZE = 16384;
       const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
       webrtcRef.current.sendData(JSON.stringify({ 
          type: 'file-meta', 
          name: file.name, 
          size: file.size, 
          totalChunks 
       }));
       
       for (let i = 0; i < totalChunks; i++) {
          const start = i * CHUNK_SIZE;
          const end = Math.min(start + CHUNK_SIZE, file.size);
          const chunk = file.slice(start, end);
          const buffer = await chunk.arrayBuffer();
          if (webrtcRef.current !== rtc) return;
          rtc.sendData(buffer);
       }
    }
  };

  return { messages, status, sendText, sendFile };
}
