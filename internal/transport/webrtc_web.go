package transport

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v3"
)

// WebRTCWebSender establishes a WebRTC DataChannel with a browser peer
// using the simple JSON WebSocket signaling server (JEND Signaler).
type WebRTCWebSender struct {
	wsURL      string
	turnConfig *CustomTurnConfig
	token      string
	filePath   string
	fileName   string
	fileSize   int64
	fileHash   string
	isText     bool
	textData   string
	onProgress func(sent, total int64)
	onComplete func(downloadCount int)
	approve    func(context.Context, string) bool
	onReady    func()

	mu sync.Mutex
	pc *webrtc.PeerConnection
	ws *websocket.Conn
}

type WebRTCWebConfig struct {
	SignalerURL string
	TurnConfig  *CustomTurnConfig
	Token       string
	FilePath    string
	FileName    string
	FileSize    int64
	FileHash    string
	IsText      bool
	TextContent string
	OnProgress  func(sent, total int64)
	OnComplete  func(downloadCount int)
	Approve     func(context.Context, string) bool
	OnReady     func()
}

func NewWebRTCWebSender(cfg WebRTCWebConfig) *WebRTCWebSender {
	return &WebRTCWebSender{
		wsURL:      cfg.SignalerURL,
		turnConfig: cfg.TurnConfig,
		token:      cfg.Token,
		filePath:   cfg.FilePath,
		fileName:   cfg.FileName,
		fileSize:   cfg.FileSize,
		fileHash:   cfg.FileHash,
		isText:     cfg.IsText,
		textData:   cfg.TextContent,
		onProgress: cfg.OnProgress,
		onComplete: cfg.OnComplete,
		approve:    cfg.Approve,
		onReady:    cfg.OnReady,
	}
}

type wsPayload struct {
	Room    string      `json:"room"`
	Ready   bool        `json:"ready,omitempty"`
	Type    string      `json:"type"`
	Mode    string      `json:"mode,omitempty"`
	Intent  string      `json:"intent,omitempty"`
	Payload interface{} `json:"payload"`
}

func (s *WebRTCWebSender) writeSignal(msg wsPayload) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return s.ws.WriteJSON(msg)
}

// Private invites must not travel over plaintext signaling outside loopback.
func validSignalEndpoint(endpoint string) bool {
	u, err := url.Parse(endpoint)
	if err != nil || u.User != nil || u.Hostname() == "" || u.Fragment != "" {
		return false
	}
	addr, _ := netip.ParseAddr(u.Hostname())
	return u.Scheme == "wss" || u.Scheme == "ws" && (addr.IsLoopback() || u.Hostname() == "localhost")
}

func (s *WebRTCWebSender) waitForReceiver(ctx context.Context, hosted bool) error {
	// Custom signalers predating room-ready only support the join write.
	ready := sync.OnceFunc(func() {
		if s.onReady != nil {
			s.onReady()
		}
	})
	if !hosted {
		ready()
	}
	for {
		var msg wsPayload
		if err := s.ws.ReadJSON(&msg); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return fmt.Errorf("web invite closed or expired. Create a new code")
		}
		switch msg.Type {
		case "room-ready":
			ready()
		case "peer-joined":
			ready()
			if s.approve == nil {
				return nil
			}
			var raw [3]byte
			_, _ = rand.Read(raw[:])
			label := fmt.Sprintf("%X", raw)
			notice := wsPayload{Room: s.token, Type: "approval-pending", Payload: map[string]string{"label": label}}
			if err := s.writeSignal(notice); err != nil {
				return err
			}
			wait, stop := context.WithTimeout(ctx, time.Minute)
			defer stop()
			if !s.approve(wait, label) || wait.Err() != nil {
				notice.Type = "approval-declined"
				_ = s.writeSignal(notice)
				return fmt.Errorf("sender declined or approval expired")
			}
			return nil
		default:
			return fmt.Errorf("unexpected signaling message before receiver joined")
		}
	}
}

func (s *WebRTCWebSender) Run(ctx context.Context) error {
	if len(s.token) == 24 && s.approve == nil {
		return fmt.Errorf("high security requires sender approval")
	}
	if !validSignalEndpoint(s.wsURL) {
		return fmt.Errorf("use secure web signaling or loopback for local testing")
	}
	var err error
	s.ws, _, err = websocket.DefaultDialer.DialContext(ctx, s.wsURL, nil)
	if err != nil {
		return fmt.Errorf("failed to connect to signaler: %w", err)
	}
	defer s.ws.Close()
	stopWS := context.AfterFunc(ctx, func() { _ = s.ws.Close() })
	defer stopWS()
	s.ws.SetReadLimit(65536)

	// 1. Join the room
	joinMsg := wsPayload{
		Room:    s.token,
		Type:    "join",
		Mode:    "transfer",
		Intent:  "create",
		Ready:   true,
		Payload: nil,
	}
	if err := s.writeSignal(joinMsg); err != nil {
		return err
	}

	done := make(chan error, 4)

	// 2. Setup PeerConnection
	hosted := s.wsURL == "wss://www.jend.app/api/ws" || s.wsURL == "wss://jend.app/api/ws"
	// Fetch short-lived credentials only after approval, even on a long wait.
	if err := s.waitForReceiver(ctx, hosted); err != nil {
		return err
	}
	cfg, err := webRTCConfiguration(ctx, hosted, s.turnConfig)
	if err != nil {
		return err
	}
	s.pc, err = webrtc.NewPeerConnection(cfg)
	if err != nil {
		return err
	}
	defer s.pc.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	// Signaling only establishes the channel. A proxy or the room expiry
	// can close the WebSocket while the data path remains healthy.
	var opened atomic.Bool
	s.pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil || opened.Load() {
			return
		}
		if err := s.writeSignal(wsPayload{
			Room:    s.token,
			Type:    "candidate",
			Payload: c.ToJSON(),
		}); err != nil && !opened.Load() {
			select {
			case done <- err:
			default:
			}
		}
	})

	s.pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed {
			done <- fmt.Errorf("connection lost")
		}
	})

	// Web Sender is the Offerer, so it MUST create the DataChannel.
	dc, err := s.pc.CreateDataChannel("jend-transfer", &webrtc.DataChannelInit{})
	if err != nil {
		return err
	}

	sentAll := make(chan struct{})
	dc.OnMessage(func(msg webrtc.DataChannelMessage) {
		var receipt struct {
			Type string `json:"type"`
			Size *int64 `json:"size"`
		}
		if msg.IsString && json.Unmarshal(msg.Data, &receipt) == nil && receipt.Type == "received" && receipt.Size != nil && *receipt.Size == s.fileSize {
			select {
			case <-sentAll:
				select {
				case done <- nil:
				default:
				}
			default:
			}
		}
	})
	dc.OnOpen(func() {
		opened.Store(true)
		go s.sendMetaAndWait(ctx, dc, done, sentAll)
	})
	dc.OnClose(func() {
		select {
		case done <- fmt.Errorf("transfer channel closed before receipt. Ask the receiver to reconnect with a new code"):
		default:
		}
	})

	offer, err := s.pc.CreateOffer(nil)
	if err != nil {
		return err
	}
	if err := s.pc.SetLocalDescription(offer); err != nil {
		return err
	}
	if err := s.writeSignal(wsPayload{Room: s.token, Type: "offer", Payload: offer}); err != nil {
		return err
	}

	// Only accept a response to this one approved offer.
	go func() {
		var pending []webrtc.ICECandidateInit

		for {
			var msg wsPayload
			if err := s.ws.ReadJSON(&msg); err != nil {
				if opened.Load() {
					return
				}
				if websocket.IsCloseError(err, 4004) {
					err = fmt.Errorf("inactive transfer code")
				}
				done <- err
				return
			}

			switch msg.Type {
			case "peer-joined":
				done <- fmt.Errorf("unexpected second receiver")
				return
			case "answer":
				payloadBytes, _ := json.Marshal(msg.Payload)
				var answer webrtc.SessionDescription
				if err := json.Unmarshal(payloadBytes, &answer); err == nil {
					if err := s.pc.SetRemoteDescription(answer); err != nil {
						done <- err
						return
					}
					for _, c := range pending {
						_ = s.pc.AddICECandidate(c)
					}
					pending = nil
				}

			case "candidate":
				payloadBytes, _ := json.Marshal(msg.Payload)
				var candidate webrtc.ICECandidateInit
				if err := json.Unmarshal(payloadBytes, &candidate); err == nil {
					if s.pc.RemoteDescription() == nil {
						if len(pending) < 128 {
							pending = append(pending, candidate)
						}
					} else {
						_ = s.pc.AddICECandidate(candidate)
					}
				}
			}
		}
	}()

	select {
	case <-ctx.Done():
		return ctx.Err()
	case err := <-done:
		if err == nil && s.onComplete != nil {
			s.onComplete(1)
		}
		return err
	}
}

func (s *WebRTCWebSender) sendMetaAndWait(ctx context.Context, dc *webrtc.DataChannel, done chan error, sentAll chan struct{}) {
	// Web peers validate the exact chunk count before offering a download.
	const chunkSize = 16 * 1024
	if s.isText {
		s.streamFile(ctx, dc, int64(chunkSize), done, sentAll)
		return
	}
	totalChunks := (s.fileSize + int64(chunkSize) - 1) / int64(chunkSize)

	type reactMetaMsg struct {
		Type        string `json:"type"`
		Name        string `json:"name"`
		Size        int64  `json:"size"`
		TotalChunks int64  `json:"totalChunks"`
	}

	reactMeta := reactMetaMsg{
		Type:        "file-meta",
		Name:        s.fileName,
		Size:        s.fileSize,
		TotalChunks: totalChunks,
	}

	metaJSON, _ := json.Marshal(reactMeta)
	if s.fileSize == 0 {
		close(sentAll)
	}
	if err := dc.SendText(string(metaJSON)); err != nil {
		done <- err
		return
	}

	// In the new React Receiver, we don't send "ready", it just accepts chunks directly.
	// So we can stream the file immediately after meta.
	time.Sleep(100 * time.Millisecond)
	s.streamFile(ctx, dc, int64(chunkSize), done, sentAll)
}

func (s *WebRTCWebSender) streamFile(ctx context.Context, dc *webrtc.DataChannel, chunkSize int64, done chan error, sentAll chan struct{}) {
	if s.isText {
		// New React receiver expects text natively as JS strings with "text" type
		type textMsg struct {
			Type    string `json:"type"`
			Payload string `json:"payload"`
		}
		tm := textMsg{Type: "text", Payload: s.textData}
		b, _ := json.Marshal(tm)
		close(sentAll)
		if err := dc.SendText(string(b)); err != nil {
			done <- err
			return
		}

		return
	}

	f, err := os.Open(s.filePath)
	if err != nil {
		done <- err
		return
	}
	defer f.Close()

	buf := make([]byte, chunkSize)
	var sent int64
	for {
		n, err := f.Read(buf)
		if n > 0 {
			if sent+int64(n) > s.fileSize {
				done <- fmt.Errorf("file changed during transfer")
				return
			}
			for dc.BufferedAmount() > 4<<20 {
				select {
				case <-ctx.Done():
					return
				case <-time.After(5 * time.Millisecond):
				}
			}
			if sent+int64(n) == s.fileSize {
				close(sentAll)
			}
			if sendErr := dc.Send(buf[:n]); sendErr != nil {
				done <- sendErr
				return
			}
			sent += int64(n)
			if s.onProgress != nil {
				s.onProgress(sent, s.fileSize)
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			done <- err
			return
		}
	}

	if sent != s.fileSize {
		done <- io.ErrUnexpectedEOF
	}
	// Wait for the browser's byte-count receipt in Run.
}
