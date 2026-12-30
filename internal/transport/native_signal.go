package transport

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"os"
	"sync"
	"time"

	"github.com/darkprince558/jend/internal/discovery"
	"github.com/darkprince558/jend/internal/signaling"
	"github.com/gorilla/websocket"
)

const hostedNative = "wss://www.jend.app/api/ws"

// HostedICE excludes old codes and explicitly configured MQTT brokers.
func HostedICE(legacy bool) bool {
	return !legacy && os.Getenv("JEND_MQTT_ENDPOINT") == "" && os.Getenv("JEND_IOT_ENDPOINT") == ""
}

// NativeICE uses hosted signaling for private invites. Only legacy invitations
// and explicitly configured MQTT deployments use the old broker.
func NativeICE(ctx context.Context, secret, lookup, role string, receiver, legacy bool, turn *CustomTurnConfig, status func(string)) (net.PacketConn, error) {
	var manager *P2PManager
	if !HostedICE(legacy) {
		sig, err := signaling.NewIoTClient(ctx, role+"-"+lookup)
		if err != nil {
			return nil, fmt.Errorf("MQTT signaling unavailable: %w", err)
		}
		defer sig.Disconnect()
		manager = NewP2PManager(sig, lookup, turn)
	} else {
		endpoint := os.Getenv("JEND_NATIVE_SIGNAL_URL")
		if endpoint == "" {
			endpoint = hostedNative
		}
		sig, err := matchNative(ctx, endpoint, secret, receiver, status)
		if err != nil {
			return nil, err
		}
		defer sig.close()
		// The room already has two peers. Fetch short-lived relay credentials
		// now, instead of spending a grant for each LAN transfer.
		attempt, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		ctx = attempt
		manager = &P2PManager{TurnConfig: turn, subscribe: sig.subscribe, publish: sig.publish}
	}
	conn, err := manager.EstablishConnection(ctx, receiver)
	if err != nil {
		return nil, err
	}
	status(manager.SelectedRoute())
	return conn, nil
}

// Separate room and key derivation from the public LAN lookup. The room
// service only forwards opaque, direction-bound ciphertext. The QUIC session
// still executes its normal authentication before accepting any file.
type nativeSocket struct {
	ws            *websocket.Conn
	stop          func() bool
	room          string
	local, remote string
	box           cipher.AEAD
	mu            sync.Mutex
}

func nativeSession(secret string, receiver bool) (*nativeSocket, error) {
	key := sha256.Sum256([]byte("jend/native/ice/v1/key/" + secret))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	box, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	s := &nativeSocket{room: discovery.ComputeHash("jend/native/ice/v1/room/" + secret)[:24], box: box, local: "answer", remote: "offer"}
	if receiver {
		s.local, s.remote = s.remote, s.local
	}
	return s, nil
}

func matchNative(ctx context.Context, endpoint, secret string, receiver bool, status func(string)) (*nativeSocket, error) {
	if !validSignalEndpoint(endpoint) {
		return nil, errors.New("native signaling requires WSS or loopback")
	}
	intent := "create"
	if receiver {
		intent = "join"
	}
	// A receiver may have copied the code before registration completed.
	// A waiting host can renew after the server's 270-second socket lifetime.
	for attempt := 0; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		started := time.Now()
		s, err := nativeSession(secret, receiver)
		if err != nil {
			return nil, err
		}
		dial, cancel := context.WithTimeout(ctx, 6*time.Second)
		ws, resp, err := websocket.DefaultDialer.DialContext(dial, endpoint, nil)
		cancel()
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close()
		}
		if err == nil {
			s.ws = ws
			s.stop = context.AfterFunc(ctx, func() { _ = ws.Close() })
			ws.SetReadLimit(16384)
			err = s.join(intent, status)
			if err == nil {
				return s, nil
			}
			s.close()
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if !receiver && time.Since(started) > time.Minute && websocket.IsCloseError(err, websocket.CloseNormalClosure) {
			attempt = 0
		} else if attempt >= 2 {
			if websocket.IsCloseError(err, 4004) {
				return nil, errors.New("no waiting sender. Check the code and use an updated JEND on both devices")
			}
			return nil, errors.New("native signaling unavailable. Check network access or try jend https for a small file")
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Duration(attempt+1) * 500 * time.Millisecond):
		}
	}
}

func (s *nativeSocket) join(intent string, status func(string)) error {
	_ = s.ws.SetWriteDeadline(time.Now().Add(5 * time.Second))
	err := s.ws.WriteJSON(wsPayload{Type: "join", Room: s.room, Mode: "transfer", Intent: intent, Ready: true})
	if err != nil {
		return err
	}
	_ = s.ws.SetReadDeadline(time.Now().Add(8 * time.Second))
	for {
		var frame struct{ Type string }
		if err := s.ws.ReadJSON(&frame); err != nil {
			return err
		}
		switch frame.Type {
		case "room-ready":
			if intent != "create" {
				return errors.New("unexpected signaling response")
			}
			status("Online signaling ready. Waiting for a peer.")
			_ = s.ws.SetReadDeadline(time.Now().Add(280 * time.Second))
		case "peer-joined":
			_ = s.ws.SetReadDeadline(time.Now().Add(26 * time.Second))
			return nil
		default:
			return errors.New("unexpected signaling response")
		}
	}
}

func (s *nativeSocket) close() {
	s.stop()
	_ = s.ws.Close()
}

type nativeEnvelope struct {
	Data []byte `json:"native"`
}

func (s *nativeSocket) publish(data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	payload := nativeEnvelope{Data: s.box.Seal(nil, nil, data, []byte(s.local))}
	_ = s.ws.SetWriteDeadline(time.Now().Add(4 * time.Second))
	return s.ws.WriteJSON(wsPayload{Type: s.local, Room: s.room, Payload: payload})
}

func (s *nativeSocket) subscribe(handle func([]byte)) error {
	go func() {
		for {
			var frame struct {
				Type    string
				Payload nativeEnvelope
			}
			if err := s.ws.ReadJSON(&frame); err != nil {
				return
			}
			if frame.Type != s.remote {
				continue
			}
			data, err := s.box.Open(nil, nil, frame.Payload.Data, []byte(s.remote))
			if err == nil {
				handle(data)
			}
		}
	}()
	return nil
}
