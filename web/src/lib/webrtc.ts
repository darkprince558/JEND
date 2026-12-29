/**
 * JEND WebRTC Manager
 * Handles P2P DataChannel communication and SDP signaling between browsers.
 */

export interface SignalingMessage {
  type: 'offer' | 'answer' | 'candidate' | 'peer-joined';
  payload: any;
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

    return new Promise((resolve, reject) => {
      // Use local WebSocket for development testing
      const wsUrl = window.location.hostname === 'localhost' 
        ? `ws://localhost:8080/ws`
        : `wss://signaler.jend.app/ws`;
      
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
           this.onSignalDebug?.('Disconnected from signaling server.');
        }
      } catch (e: any) {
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
        await this.peerConnection.setRemoteDescription(new RTCSessionDescription(msg.payload));
        for (const c of this.pendingCandidates.splice(0)) await this.peerConnection.addIceCandidate(c);
        const answer = await this.peerConnection.createAnswer();
        await this.peerConnection.setLocalDescription(answer);
        this.sendSignalingMessage({ type: 'answer', payload: answer });
      } 
      else if (msg.type === 'answer' && this.isInitiator) {
        this.onSignalDebug?.('Received SDP Answer, establishing connection...');
        await this.peerConnection.setRemoteDescription(new RTCSessionDescription(msg.payload));
        for (const c of this.pendingCandidates.splice(0)) await this.peerConnection.addIceCandidate(c);
      } 
      else if (msg.type === 'candidate' && msg.payload) {
        const candidate = new RTCIceCandidate(msg.payload);
        if (this.peerConnection.remoteDescription) await this.peerConnection.addIceCandidate(candidate);
        else if (this.pendingCandidates.length < 128) this.pendingCandidates.push(candidate);
      }
    } catch (err: any) {
      this.onError?.(`Signaling error: ${err.message}`);
    }
  }

  public async startAsSender(): Promise<void> {
    try {
      this.dataChannel = this.peerConnection.createDataChannel('jend-transfer', { ordered: true });
      this.setupDataChannel();
      this.onSignalDebug?.('DataChannel initialized. Waiting for receiver to join room...');
    } catch (err: any) {
      this.onError?.(err.message);
    }
  }

  // Send textual or binary data across the P2P pipe
  public sendData(data: string | ArrayBuffer) {
    if (this.dataChannel && this.dataChannel.readyState === 'open') {
      if (typeof data === 'string') {
        this.dataChannel.send(data);
      } else {
        this.dataChannel.send(data as any); 
      }
    } else {
      this.onError?.('Cannot send data; DataChannel is not open.');
    }
  }

  public disconnect() {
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
