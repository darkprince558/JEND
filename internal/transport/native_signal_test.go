package transport

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestNativeServiceSelection(t *testing.T) {
	t.Setenv("JEND_IDENTITY_POOL_ID", "separate-storage-pool")
	t.Setenv("JEND_IOT_ENDPOINT", "")
	t.Setenv("JEND_MQTT_ENDPOINT", "")
	if !HostedICE(false) || HostedICE(true) {
		t.Fatal("incorrect broker for current or legacy invite")
	}
	for _, key := range []string{"JEND_IOT_ENDPOINT", "JEND_MQTT_ENDPOINT"} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, "private-deployment")
			if HostedICE(false) {
				t.Fatal("private override ignored")
			}
		})
	}
	if _, err := matchNative(t.Context(), "ws://example.invalid/ws", "test", false, func(string) {}); err == nil {
		t.Fatal("cleartext signaling accepted")
	}
}

func TestNativeSocketFrames(t *testing.T) {
	const code = "n1-test-only-never-send-this-invite"
	sender, err := nativeSession(code, false)
	if err != nil {
		t.Fatal(err)
	}
	other, err := nativeSession("different", false)
	if err != nil {
		t.Fatal(err)
	}
	if sender.room == other.room || len(sender.room) != 24 {
		t.Fatal("room collision or incompatible length")
	}
	offer := []byte("fixture-ICE-offer")
	answer := []byte("fixture-ICE-answer")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrade := websocket.Upgrader{}
		ws, err := upgrade.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		_ = ws.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, raw, err := ws.ReadMessage()
		var msg wsPayload
		if err != nil || json.Unmarshal(raw, &msg) != nil || msg.Room != sender.room || msg.Mode != "transfer" || msg.Intent != "join" || bytes.Contains(raw, []byte(code)) {
			t.Error("bad join envelope")
			return
		}
		if err := ws.WriteJSON(wsPayload{Type: "peer-joined"}); err != nil {
			t.Error(err)
			return
		}
		_, raw, err = ws.ReadMessage()
		var received struct {
			Type    string
			Payload nativeEnvelope
		}
		if err != nil || json.Unmarshal(raw, &received) != nil || received.Type != "offer" || bytes.Contains(raw, offer) {
			t.Error("invalid encrypted offer")
			return
		}
		got, err := sender.box.Open(nil, nil, received.Payload.Data, []byte(sender.remote))
		if err != nil || !bytes.Equal(got, offer) {
			t.Error("unreadable offer")
			return
		}
		sender.ws = ws
		// Reflected offers, forged replies and wrong-session data never
		// reach ICE, even when sent as legitimate WebSocket envelopes.
		for _, payload := range [][]byte{received.Payload.Data, []byte("invalid"), other.box.Seal(nil, nil, offer, []byte("answer"))} {
			if err := ws.WriteJSON(wsPayload{Type: "answer", Payload: nativeEnvelope{Data: payload}}); err != nil {
				t.Error(err)
				return
			}
		}
		if err := sender.publish(answer); err != nil {
			t.Error(err)
		}
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	actual, err := matchNative(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), code, true, func(string) {})
	if err != nil {
		t.Fatal(err)
	}
	defer actual.close()
	incoming := make(chan []byte, 5)
	if err := actual.subscribe(func(b []byte) { incoming <- b }); err != nil {
		t.Fatal(err)
	}
	if err := actual.publish(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case payload := <-incoming:
		if !bytes.Equal(payload, answer) {
			t.Fatal("accepted invalid signaling")
		}
	case <-ctx.Done():
		t.Fatal("missing decrypted answer")
	}
}

func TestNativeCancelBeforePeerSkipsTURN(t *testing.T) {
	t.Setenv("JEND_IOT_ENDPOINT", "")
	t.Setenv("JEND_MQTT_ENDPOINT", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/ws" {
			t.Error("requested TURN before a peer arrived")
			return
		}
		upgrade := websocket.Upgrader{}
		ws, err := upgrade.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		var msg wsPayload
		if ws.ReadJSON(&msg) != nil || msg.Intent != "create" || !msg.Ready {
			t.Error("expected host registration")
			return
		}
		if err := ws.WriteJSON(wsPayload{Type: "room-ready"}); err != nil {
			t.Error(err)
		}
	}))
	defer srv.Close()
	t.Setenv("JEND_NATIVE_SIGNAL_URL", "ws"+strings.TrimPrefix(srv.URL, "http")+"/ws")
	t.Setenv("JEND_TURN_AUTH_URL", srv.URL+"/turn")
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	_, err := NativeICE(ctx, "private", "public", "sender", false, false, nil, func(string) { cancel() })
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation on host registration, got %v", err)
	}
}

// An immediate normal close is an unusable endpoint, not the routine
// expiration of a long-lived sender room.
func TestNativeRepeatedImmediateClose(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := websocket.Upgrader{}
		ws, err := u.Upgrade(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.Close()
		var join wsPayload
		if err := ws.ReadJSON(&join); err != nil {
			t.Error(err)
			return
		}
		if err := ws.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "")); err != nil {
			t.Error(err)
		}
	}))
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	_, err := matchNative(ctx, "ws"+strings.TrimPrefix(srv.URL, "http"), "test", false, func(string) {})
	if err == nil || !strings.Contains(err.Error(), "signaling unavailable") {
		t.Fatal("expected bounded retries and diagnosis", err)
	}
}
