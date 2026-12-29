/**
 * JEND WebRTC Manager
 * Handles P2P DataChannel communication and SDP signaling between browsers.
 */

export interface SignalingMessage {
  type: 'offer' | 'answer' | 'candidate' | 'peer-joined';
  payload: RTCSessionDescriptionInit | RTCIceCandidateInit;
}

export class JendWebRTC {
  private peerConnection: RTCPeerConnection;
  public dataChannel: RTCDataChannel | null = null;
  private signalingSocket: WebSocket | null = null;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private roomCode: string = '';
  public isInitiator: boolean = false;

  // Callbacks
  public onConnectionStateChange?: (state: RTCIceConnectionState) => void;
  public onMessageReceived?: (data: string | ArrayBuffer) => void;
  public onError?: (err: string) => void;
  public onDataChannelOpen?: () => void;
  public onDataChannelClose?: () => void;
  public onSignalDebug?: (msg: string) => void; // For printing logic to the terminal UI

  private closed = false;
  constructor() {
    this.peerConnection = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    });
    this.setupPeerConnection();
  }

  private setupPeerConnection() {
    this.peerConnection.oniceconnectionstatechange = () => {
      if (!this.closed && this.peerConnection.iceConnectionState === 'failed') this.onError?.('Could not reach the other device. Try the same Wi-Fi or a fresh code.');
      this.onConnectionStateChange?.(this.peerConnection.iceConnectionState);
      this.onSignalDebug?.(`ICE State Changed: ${this.peerConnection.iceConnectionState}`);
    };

    // When the remote peer creates a data channel (if we are the receiver)
    this.peerConnection.ondatachannel = (event) => {
      this.dataChannel = event.channel;
      this.setupDataChannel();
    };

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignalingMessage({ type: 'candidate', payload: event.candidate });
      }
    };
  }

  private setupDataChannel() {
    if (!this.dataChannel) return;
    this.dataChannel.binaryType = 'arraybuffer';

    this.dataChannel.onopen = () => {
      this.onSignalDebug?.('P2P Data Channel Opened successfully.');
      this.onDataChannelOpen?.();
    };

    this.dataChannel.onclose = () => {
      this.onSignalDebug?.('P2P Data Channel Closed.');
      this.onDataChannelClose?.();
    };

    this.dataChannel.onmessage = (event) => {
      this.onMessageReceived?.(event.data);
    };
  }

  public async connectSignalingServer(roomCode: string, isSender: boolean): Promise<void> {
    this.roomCode = roomCode;
    this.isInitiator = isSender;

    const env = import.meta.env;
    const local = ['localhost','127.0.0.1','[::1]'].includes(window.location.hostname);
    const wsUrl = env?.VITE_SIGNAL_URL || (local ? 'ws://127.0.0.1:8080/ws' : 'wss://'+window.location.host+'/api/ws');
    if (env?.VITE_TURN_AUTH_URL) {
      const config = await iceConfiguration(env.VITE_TURN_AUTH_URL, env.VITE_RELAY_ONLY === 'true');
      if (!this.closed) this.peerConnection.setConfiguration(config);
    } else if (env?.VITE_RELAY_ONLY === 'true') throw Error('Relay unavailable.');
    if (this.closed) throw Error('Cancelled');
    return new Promise((resolve, reject) => {
      try {
        this.signalingSocket = new WebSocket(wsUrl);

        this.signalingSocket.onopen = () => {
          this.onSignalDebug?.(`Connected to Signaling Server at ${wsUrl}`);

          // Join the specific room code
          this.signalingSocket?.send(JSON.stringify({
            room: this.roomCode,
            type: 'join',
            payload: null
          }));

          resolve();
        };

        let signals = Promise.resolve();
        this.signalingSocket.onmessage = event => {
          // Older signalers could send several newline-separated objects.
          signals = signals.then(async () => {
            for (const line of String(event.data).split('\n')) {
              if (line.trim()) await this.handleSignalingMessage(JSON.parse(line));
            }
          }).catch(() => this.onError?.('Invalid signaling response.'));
        };

        this.signalingSocket.onerror = (e) => {
          this.onError?.("Signaling WebSocket encountered an error.");
          reject(e);
        };

        this.signalingSocket.onclose = () => {
           if (!this.closed && this.dataChannel?.readyState !== 'open') {
             const error = 'Room unavailable. Check the code or create a new one.';
             this.onError?.(error);
             reject(Error(error));
           }
        }
      } catch (e) {
        reject(e);
      }
    });
  }

  private async handleSignalingMessage(msg: SignalingMessage) {
    try {
      if (msg.type === 'peer-joined' && this.isInitiator) {
        this.onSignalDebug?.('Receiver joined! Creating SDP Offer...');
        const offer = await this.peerConnection.createOffer();
        await this.peerConnection.setLocalDescription(offer);
        this.sendSignalingMessage({ type: 'offer', payload: offer });
      }
      else if (msg.type === 'offer' && !this.isInitiator) {
        this.onSignalDebug?.('Received SDP Offer, sending Answer...');
        await this.peerConnection.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
        for (const c of this.pendingCandidates.splice(0)) await this.peerConnection.addIceCandidate(c);
        const answer = await this.peerConnection.createAnswer();
        await this.peerConnection.setLocalDescription(answer);
        this.sendSignalingMessage({ type: 'answer', payload: answer });
      }
      else if (msg.type === 'answer' && this.isInitiator) {
        this.onSignalDebug?.('Received SDP Answer, establishing connection...');
        await this.peerConnection.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
        for (const c of this.pendingCandidates.splice(0)) await this.peerConnection.addIceCandidate(c);
      }
      else if (msg.type === 'candidate' && msg.payload) {
        const candidate = new RTCIceCandidate(msg.payload as RTCIceCandidateInit);
        if (this.peerConnection.remoteDescription) await this.peerConnection.addIceCandidate(candidate);
        else if (this.pendingCandidates.length < 128) this.pendingCandidates.push(candidate);
      }
    } catch (err) {
      this.onError?.(`Signaling error: ${err instanceof Error ? err.message : 'Connection failed'}`);
    }
  }

  public async startAsSender(): Promise<void> {
    try {
      this.dataChannel = this.peerConnection.createDataChannel('jend-transfer', { ordered: true });
      this.setupDataChannel();
      this.onSignalDebug?.('DataChannel initialized. Waiting for receiver to join room...');
    } catch (err) {
      this.onError?.(err instanceof Error ? err.message : 'Connection failed');
    }
  }

  // Send textual or binary data across the P2P pipe
  public sendData(data: string | ArrayBuffer) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      if (typeof data === 'string') {
        this.dataChannel.send(data);
      } else {
        this.dataChannel.send(data);
      }
    } else {
      this.onError?.('Cannot send data; DataChannel is not open.');
    }
  }

  async sendFile(file: File, progress: (n: number) => void) {
    const channel = this.dataChannel;
    if (!channel || channel.readyState !== 'open') throw Error('Peer disconnected.');
    const totalChunks = Math.ceil(file.size / 16384);
    channel.send(JSON.stringify({type:'file-meta', name:file.name, size:file.size, totalChunks}));
    let last = 0;
    for (let pos = 0; pos < file.size; pos += 16384) {
      const deadline = Date.now() + 30000;
      while (channel.bufferedAmount > 1024 * 1024) {
        if (channel.readyState !== 'open' || Date.now() > deadline) throw Error('Transfer stalled. Try again.');
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      const data = await file.slice(pos, pos+16384).arrayBuffer();
      if (data.byteLength !== Math.min(16384, file.size-pos)) throw Error('File changed while reading.');
      channel.send(data);
      const n = Math.floor(99 * (pos+data.byteLength)/file.size);
      if (n !== last) progress(last = n);
    }
  }

  public disconnect() {
    this.closed = true;
    this.pendingCandidates = [];
    this.dataChannel?.close();
    this.peerConnection.close();
    if (this.signalingSocket) {
      this.signalingSocket.close();
    }
  }

  private sendSignalingMessage(msg: SignalingMessage) {
    if (this.signalingSocket && this.signalingSocket.readyState === WebSocket.OPEN) {
      this.signalingSocket.send(JSON.stringify({
        room: this.roomCode,
        ...msg
      }));
    }
  }
}

export async function iceConfiguration(endpoint: string, only = false): Promise<RTCConfiguration> {
  const direct = [{urls: 'stun:stun.l.google.com:19302'}]
  try {
    const response = await fetch(endpoint, { cache: 'no-store', signal: AbortSignal.timeout(4500) })
    if (!response.ok) throw Error()
    const {uris, username, password} = await response.json()
    if (!Array.isArray(uris) || !uris.length || !uris.every(u => typeof u === 'string' && /^turns?:/.test(u)) ||
        typeof username !== 'string' || !username || typeof password !== 'string' || !password) throw Error()
    const relays = uris.map(urls => ({urls, username, credential: password}))
    return {iceServers: only ? relays : [...direct, ...relays], iceTransportPolicy: only ? 'relay' : 'all'}
  } catch {
    if (only) throw Error('Relay unavailable. Try again later.')
    return {iceServers: direct}
  }
}
