package transport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"sync"
	"sync/atomic"
	"time"

	"github.com/darkprince558/jend/internal/osutils"
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v3"
)

type WebReceiveConfig struct {
	Endpoint, Code, Directory string
	Turn                      *CustomTurnConfig
	Pending                   func(string)
	Accept                    func(string, int64) bool
}

var requestLabel = regexp.MustCompile("^[A-F0-9]{6}$")

var relayedCandidate = regexp.MustCompile(`(?i)\btyp\s+relay\b`)

type webOffer struct {
	description webrtc.SessionDescription
	candidates  []webrtc.ICECandidateInit
	direct      bool
}

// Handle waiting and approval before fetching credentials or exposing ICE
// candidates. A stale invite, declined request or direct sender needs no TURN.
func awaitWebOffer(ws *websocket.Conn, cfg WebReceiveConfig) (webOffer, error) {
	var offer webOffer
	var matched, waiting bool
	for {
		var m struct {
			Type       string
			Payload    json.RawMessage
			DirectOnly bool
		}
		if err := ws.ReadJSON(&m); err != nil {
			return offer, errors.New("transfer closed or inactive. Check the code and capitalization")
		}
		switch m.Type {
		case "peer-joined":
			if matched {
				return offer, errors.New("unexpected second sender")
			}
			matched = true
			offer.direct = m.DirectOnly
			if offer.direct && os.Getenv("JEND_RELAY_ONLY") == "true" {
				return offer, errors.New("direct transfer conflicts with relay-only mode")
			}
		case "approval-pending":
			var label struct{ Label string }
			if !matched || waiting || json.Unmarshal(m.Payload, &label) != nil || !requestLabel.MatchString(label.Label) {
				return offer, errors.New("invalid sender approval notice")
			}
			waiting = true
			if cfg.Pending != nil {
				cfg.Pending(label.Label)
			}
		case "approval-declined":
			return offer, errors.New("sender declined the request")
		case "offer":
			if len(cfg.Code) == 24 && !waiting {
				return offer, errors.New("high security requires sender approval")
			}
			if json.Unmarshal(m.Payload, &offer.description) != nil || offer.description.Type != webrtc.SDPTypeOffer ||
				(offer.direct && relayedCandidate.MatchString(offer.description.SDP)) {
				return offer, errors.New("invalid web offer")
			}
			return offer, nil
		case "candidate":
			var c webrtc.ICECandidateInit
			if json.Unmarshal(m.Payload, &c) == nil && len(offer.candidates) < 128 && (!offer.direct || !relayedCandidate.MatchString(c.Candidate)) {
				offer.candidates = append(offer.candidates, c)
			}
		}
	}
}

// ReceiveWeb joins only the WebSocket transfer service. In particular, never
// send a web invite to the native discovery providers on a lookup miss.
func ReceiveWeb(ctx context.Context, cfg WebReceiveConfig) (string, error) {
	if !validSignalEndpoint(cfg.Endpoint) {
		return "", errors.New("use secure web signaling or loopback for local testing")
	}
	ws, _, err := websocket.DefaultDialer.DialContext(ctx, cfg.Endpoint, nil)
	if err != nil {
		return "", fmt.Errorf("cannot reach web signaling: %w", err)
	}
	defer ws.Close()
	stopWS := context.AfterFunc(ctx, func() { _ = ws.Close() })
	defer stopWS()
	ws.SetReadLimit(65536)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var mu sync.Mutex
	send := func(kind string, payload any) error {
		mu.Lock()
		defer mu.Unlock()
		_ = ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return ws.WriteJSON(wsPayload{Room: cfg.Code, Mode: "transfer", Intent: "join", Type: kind, Payload: payload})
	}
	if err = send("join", nil); err != nil {
		return "", err
	}
	offer, err := awaitWebOffer(ws, cfg)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if err != nil {
		return "", err
	}
	var conf webrtc.Configuration
	if offer.direct {
		conf.ICEServers = []webrtc.ICEServer{{URLs: []string{StunServer, "stun:stun1.l.google.com:19302"}}}
	} else {
		conf, err = webRTCConfiguration(ctx, cfg.Endpoint == "wss://www.jend.app/api/ws" || cfg.Endpoint == "wss://jend.app/api/ws", cfg.Turn)
		if err != nil {
			return "", err
		}
	}
	pc, err := webrtc.NewPeerConnection(conf)
	if err != nil {
		return "", err
	}
	defer pc.Close()
	ch := make(chan *webrtc.DataChannel, 1)
	frames := make(chan webrtc.DataChannelMessage, 16)
	failed := make(chan error, 1)
	fail := func(err error) {
		select {
		case failed <- err:
		default:
		}
	}
	var attached atomic.Bool
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		if dc.Label() != "jend-transfer" || !dc.Ordered() || !attached.CompareAndSwap(false, true) {
			_ = dc.Close()
			return
		}
		dc.OnMessage(func(m webrtc.DataChannelMessage) {
			select {
			case frames <- m:
			case <-ctx.Done():
			}
		})
		dc.OnClose(func() { fail(errors.New("sender disconnected")) })
		ch <- dc
	})
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			if e := send("candidate", c.ToJSON()); e != nil && !attached.Load() {
				fail(e)
			}
		}
	})
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed {
			fail(errors.New("web connection failed"))
		}
	})
	if pc.SetRemoteDescription(offer.description) != nil {
		return "", errors.New("invalid web offer")
	}
	for _, c := range offer.candidates {
		_ = pc.AddICECandidate(c)
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil || pc.SetLocalDescription(answer) != nil || send("answer", answer) != nil {
		return "", errors.New("could not answer web offer")
	}
	go func() {
		for {
			var m struct {
				Type    string
				Payload json.RawMessage
			}
			if err := ws.ReadJSON(&m); err != nil {
				if !attached.Load() {
					fail(errors.New("signaling disconnected before the transfer opened"))
				}
				return
			}
			if m.Type == "candidate" {
				var c webrtc.ICECandidateInit
				if json.Unmarshal(m.Payload, &c) == nil && (!offer.direct || !relayedCandidate.MatchString(c.Candidate)) {
					_ = pc.AddICECandidate(c)
				}
			}
		}
	}()
	var dc *webrtc.DataChannel
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case e := <-failed:
		return "", e
	case dc = <-ch:
	}
	defer cancel()
	var incoming *osutils.IncomingFile
	defer func() { incoming.Abort() }()
	var total, written int64
	for {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case err := <-failed:
			return "", err
		case m := <-frames:
			if incoming == nil {
				var meta struct {
					Type, Name        string
					Size, TotalChunks *int64
					Payload           *string
				}
				if !m.IsString || json.Unmarshal(m.Data, &meta) != nil {
					return "", errors.New("missing transfer header")
				}
				var data []byte
				switch meta.Type {
				case "text":
					if meta.Payload == nil || len(*meta.Payload) > 48000 {
						return "", errors.New("invalid text")
					}
					data = []byte(*meta.Payload)
					total = int64(len(data))
					meta.Name = "jend-text.txt"
				case "file-meta":
					if meta.Name == "" || len(meta.Name) > 255 || meta.Size == nil || *meta.Size < 0 || *meta.Size > 512<<20 || meta.TotalChunks == nil || *meta.TotalChunks != (*meta.Size+16383)/16384 {
						return "", errors.New("invalid transfer header")
					}
					total = *meta.Size
				case "disk-offer":
					_ = dc.SendText(`{"type":"disk-declined"}`)
					return "", errors.New("use a desktop browser for web files over 512 MiB")
				default:
					return "", errors.New("unsupported transfer")
				}
				incoming, err = osutils.BeginIncoming(cfg.Directory, sanitizeUploadFilename(meta.Name), total, "", func(name string, size int64, _ string) bool {
					return (cfg.Accept == nil || cfg.Accept(name, size)) && ctx.Err() == nil
				})
				if err != nil {
					return "", err
				}
				if data != nil {
					if _, err = incoming.Write(data); err != nil {
						return "", err
					}
					written = total
				}
			} else {
				if m.IsString || int64(len(m.Data)) != min(16384, total-written) {
					return "", errors.New("invalid file chunk")
				}
				if _, err = incoming.Write(m.Data); err != nil {
					return "", err
				}
				written += int64(len(m.Data))
			}
			if written == total {
				if err = incoming.Finish(); err != nil {
					return "", err
				}
				if err = dc.SendText(fmt.Sprintf(`{"type":"received","size":%d}`, total)); err != nil {
					return incoming.Name(), err
				}
				// Let the other end consume the receipt before closing the data channel.
				select {
				case <-failed:
				case <-time.After(1500 * time.Millisecond):
				case <-ctx.Done():
				}
				return incoming.Name(), nil
			}
		}
	}
}
