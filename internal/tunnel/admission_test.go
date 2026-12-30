package tunnel

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v3"
)

const (
	hostID  = "aabbcc00-1111-2222-3333-444444444444"
	guestID = "ddeeff00-1111-2222-3333-444444444444"
)

func TestRoomRelayConfiguration(t *testing.T) {
	t.Setenv("JEND_RELAY_ONLY", "")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = fmt.Fprint(w, `{"username":"fixture","password":"fixture","ttl":600,"uris":["turn:127.0.0.1:1234"]}`)
	}))
	defer server.Close()
	t.Setenv("JEND_TURN_AUTH_URL", server.URL)
	cfg, err := configuration(context.Background(), false)
	if err != nil || cfg.ICETransportPolicy != webrtc.ICETransportPolicyRelay ||
		len(cfg.ICEServers) != 1 || len(cfg.ICEServers[0].URLs) != 1 || cfg.ICEServers[0].URLs[0] != "turn:127.0.0.1:1234" {
		t.Fatalf("expected only the configured relay, got error %v", err)
	}
}

// Exercise the actual JSON over a loopback websocket, with no live signaling or TURN.
func fixtureRoom(t *testing.T, host bool, out io.Writer) (*room, *websocket.Conn) {
	t.Helper()
	sockets := make(chan *websocket.Conn, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		u := websocket.Upgrader{}
		s, err := u.Upgrade(w, req, nil)
		if err != nil {
			t.Errorf("upgrade: %v", err)
			return
		}
		sockets <- s
	}))
	t.Cleanup(server.Close)
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	s := <-sockets
	t.Cleanup(func() { _ = ws.Close(); _ = s.Close() })
	_ = s.SetReadDeadline(time.Now().Add(3 * time.Second))
	return &room{ctx: t.Context(), socket: ws, out: out, code: "0123456789abcdef0123", host: host, inviting: true, requests: map[string]string{}, peers: map[string]*peer{}}, s
}

func TestApprovalHandshake(t *testing.T) {
	pending := signal{Type: "pending", ID: guestID, ExpiresInMS: 2000}
	admitted := signal{Type: "members", ID: guestID, Peers: []string{hostID}, Approval: true}
	for _, tc := range []struct {
		name      string
		frames    []signal
		closeCode int
		wantErr   string
	}{
		{"approved", []signal{pending, admitted}, 0, ""},
		{"old signaler", []signal{{Type: "members", ID: guestID}}, 0, "approval support"},
		{"alias changed", []signal{pending, {Type: "members", ID: hostID, Approval: true}}, 0, "invalid room assignment"},
		{"invalid wait", []signal{{Type: "pending", ID: guestID, ExpiresInMS: 999999}}, 0, "invalid approval"},
		{"duplicate pending", []signal{pending, pending}, 0, "invalid approval"},
		{"declined", []signal{pending}, 4010, "declined"},
		{"update required", nil, 4012, "updated room clients"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var out bytes.Buffer
			r, s := fixtureRoom(t, false, &out)
			for _, m := range tc.frames {
				if err := s.WriteJSON(m); err != nil {
					t.Fatal(err)
				}
			}
			if tc.closeCode != 0 {
				if err := s.WriteMessage(websocket.CloseMessage, websocket.FormatCloseMessage(tc.closeCode, "")); err != nil {
					t.Fatal(err)
				}
			}
			got, err := r.admission("group-chat")
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("expected %q, got %v", tc.wantErr, err)
				}
				return
			}
			if err != nil || got.ID != guestID || !strings.Contains(out.String(), "Waiting for host approval as Guest-ddeeff") {
				t.Fatal(err, out.String())
			}
			var req signal
			if err := s.ReadJSON(&req); err != nil || req.Intent != "join" || req.Mode != "group-chat" || !req.Approval {
				t.Fatal("approval was not required", err)
			}
		})
	}
}

func TestHostDecisions(t *testing.T) {
	var out bytes.Buffer
	r, s := fixtureRoom(t, true, &out)
	if err := s.WriteJSON(signal{Type: "members", ID: hostID, Approval: true}); err != nil {
		t.Fatal(err)
	}
	init, err := r.admission("tunnel")
	if err != nil {
		t.Fatal(err)
	}
	r.me = alias(init.ID)
	var req signal
	if err := s.ReadJSON(&req); err != nil || req.Intent != "create" || req.Mode != "tunnel" || !req.Approval {
		t.Fatal("host did not request approval", err)
	}
	for _, verb := range []string{"approve", "deny"} {
		r.signal(signal{Type: "request", ID: guestID})
		r.signal(signal{Type: "withdraw", ID: guestID})
		r.command("/approve Guest-ddeeff")
		r.signal(signal{Type: "request", ID: guestID})
		r.command("/peers")
		r.command("/approve Guest-abcdef")
		if len(r.requests) != 1 || !strings.Contains(out.String(), "Waiting for approval: Guest-ddeeff") {
			t.Fatal("incorrect pending state")
		}
		r.command("/" + verb + " Guest-ddeeff")
		var decision signal
		if err := s.ReadJSON(&decision); err != nil || decision.Type != verb || decision.Room != r.code || decision.To != guestID || len(r.requests) != 0 {
			t.Fatalf("wrong host decision %+v, %v", decision, err)
		}
	}
	r.host = false
	r.signal(signal{Type: "request", ID: guestID})
	r.command("/approve Guest-ddeeff")
	if len(r.requests) != 0 || !strings.Contains(out.String(), "Only the host") {
		t.Fatal("unexpected guest approval")
	}
}
