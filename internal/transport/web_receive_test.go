package transport

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestWebReceiverApprovalAndRoute(t *testing.T) {
	for _, tc := range []struct{ name, code, relay, frames, want string }{
		{"sender declined", "AbCdEfGHiJKLmNoPQRsTuvWX", "", "{\"type\":\"peer-joined\"}\n{\"type\":\"approval-pending\",\"payload\":{\"label\":\"51EF2A\"}}\n{\"type\":\"approval-declined\"}", "sender declined"},
		{"high security missing approval", "AbCdEfGHiJKLmNoPQRsTuvWX", "", "{\"type\":\"peer-joined\"}\n{\"type\":\"offer\"}", "requires sender approval"},
		{"route conflict", "ABCDEFGH", "true", "{\"type\":\"peer-joined\",\"directOnly\":true}", "conflicts"},
		{"direct offer contains relay", "ABCDEFGH", "", "{\"type\":\"peer-joined\",\"directOnly\":true}\n{\"type\":\"offer\",\"payload\":{\"type\":\"offer\",\"sdp\":\"a=candidate:0 typ relay\"}}", "invalid web offer"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var requests atomic.Int32
			turn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests.Add(1) }))
			defer turn.Close()
			t.Setenv("JEND_TURN_AUTH_URL", turn.URL)
			t.Setenv("JEND_RELAY_ONLY", tc.relay)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				u := websocket.Upgrader{}
				ws, err := u.Upgrade(w, r, nil)
				if err != nil {
					t.Error(err)
					return
				}
				defer ws.Close()
				_ = ws.SetReadDeadline(time.Now().Add(2 * time.Second))
				var join wsPayload
				if ws.ReadJSON(&join) != nil || join.Intent != "join" || join.Room != tc.code {
					t.Error("invalid join")
					return
				}
				for _, s := range strings.Split(tc.frames, "\n") {
					if err := ws.WriteMessage(websocket.TextMessage, []byte(s)); err != nil {
						t.Error(err)
						return
					}
				}
			}))
			defer srv.Close()
			var label string
			name, err := ReceiveWeb(t.Context(), WebReceiveConfig{Endpoint: "ws" + strings.TrimPrefix(srv.URL, "http"), Code: tc.code, Directory: t.TempDir(), Pending: func(s string) { label = s }})
			if name != "" || err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("bad result: %v", err)
			}
			if tc.name == "sender declined" && label != "51EF2A" {
				t.Fatal("approval label missing")
			}
			if requests.Load() != 0 {
				t.Fatal("unexpected TURN request")
			}
		})
	}
}

func TestPrivateWebSignaling(t *testing.T) {
	for url, want := range map[string]bool{
		"wss://www.jend.app/api/ws": true, "ws://127.0.0.1:2222": true,
		"ws://[::1]/ws": true, "ws://jend.app/api/ws": false, "wss://x@jend.app/api/ws": false,
	} {
		if validSignalEndpoint(url) != want {
			t.Fatalf("unexpected validation for %q", url)
		}
	}
}
