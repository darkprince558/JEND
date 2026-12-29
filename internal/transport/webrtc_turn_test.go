package transport

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/webrtc/v3"
)

func TestWebTURNEndpoint(t *testing.T) {
	t.Setenv("JEND_TURN_AUTH_URL", "")
	if err := os.Unsetenv("JEND_TURN_AUTH_URL"); err != nil {
		t.Fatal(err)
	}
	if webTURNEndpoint(false) != "" || webTURNEndpoint(true) != webTURNAuth {
		t.Fatal("default TURN endpoint enabled for an unrelated signaler or missing in production")
	}
	for _, endpoint := range []string{"https://auth.example.test/issue", "http://127.0.0.1:7501/turn", "http://[::1]/turn"} {
		t.Setenv("JEND_TURN_AUTH_URL", endpoint)
		if webTURNEndpoint(false) != endpoint {
			t.Errorf("explicit endpoint rejected %s", endpoint)
		}
	}
	for _, endpoint := range []string{"", "http://relay.test", "https://u:p@relay.test", "ftp://localhost", "/api/turn", "http://127.0.0.1.example.test", "https://bad.test/#fragment"} {
		t.Setenv("JEND_TURN_AUTH_URL", endpoint)
		if webTURNEndpoint(true) != "" {
			t.Error("should reject unsafe endpoint or disable on empty override")
		}
	}
}

func TestWebTURNManagedAndCustom(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.URL.Path != "/turn" || r.URL.RawQuery != "" {
			t.Error("incorrect credential request")
		}
		calls.Add(1)
		fmt.Fprint(w, `{"ttl":900,"username":"short","password":"fixture","uris":["stun:invalid.org","turn:relay.test:3478?transport=udp","turns:relay.test:443?transport=tcp","turns:bad:443?transport=udp","turn:user:pass@bad:3478","turn:bad:90999","turn:bad:3478#fragment"]}`)
	}))
	defer srv.Close()
	t.Setenv("JEND_TURN_AUTH_URL", srv.URL+"/turn")
	t.Setenv("JEND_RELAY_ONLY", "")
	cfg, err := webRTCConfiguration(t.Context(), false, nil)
	if err != nil || len(cfg.ICEServers) != 2 || cfg.ICEServers[0].URLs[0] != StunServer {
		t.Fatalf("missing fallback: %v", err)
	}
	relay := cfg.ICEServers[1]
	if strings.Join(relay.URLs, ",") != "turn:relay.test:3478?transport=udp,turns:relay.test:443?transport=tcp" || relay.Username != "short" || relay.Credential != "fixture" {
		t.Fatal("wrong relay configuration")
	}
	pc, err := webrtc.NewPeerConnection(cfg)
	if err != nil {
		t.Fatal(err)
	}
	_ = pc.Close()

	t.Setenv("JEND_RELAY_ONLY", "true")
	custom := &CustomTurnConfig{URL: "turn:custom.test:3478", Username: "private", Password: "never-send"}
	cfg, err = webRTCConfiguration(t.Context(), true, custom)
	if err != nil || len(cfg.ICEServers) != 1 || cfg.ICEServers[0].URLs[0] != custom.URL || cfg.ICETransportPolicy != webrtc.ICETransportPolicyRelay {
		t.Fatal("missing relay-only policy or custom relay")
	}
	custom.URL = "turn:invalid@host"
	if _, err = webRTCConfiguration(t.Context(), true, custom); err == nil || strings.Contains(err.Error(), custom.Password) {
		t.Fatal("invalid custom relay accepted or leaked")
	}
	if calls.Load() != 1 {
		t.Fatal("custom relay contacted the provider")
	}
}

func TestWebTURNFailureFallsBackExceptWhenRequired(t *testing.T) {
	var redirects atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/redirect":
			http.Redirect(w, r, "/followed", http.StatusTemporaryRedirect)
		case "/followed":
			redirects.Add(1)
		case "/offline":
			w.WriteHeader(http.StatusServiceUnavailable)
		case "/junk":
			fmt.Fprint(w, "{")
		case "/huge":
			fmt.Fprint(w, `{"ttl":900,"username":"user","password":"pass","uris":["turn:r.test:3478"]}`+strings.Repeat(" ", 16<<10))
		case "/expired":
			fmt.Fprint(w, `{"ttl":0,"username":"user","password":"pass","uris":["turn:r.test:3478"]}`)
		case "/missing":
			fmt.Fprint(w, `{"ttl":900,"username":"user","uris":["turn:r.test:3478"]}`)
		case "/urls":
			fmt.Fprint(w, `{"ttl":900,"username":"user","password":"pass","uris":["http://bad.test"]}`)
		case "/slow":
			<-r.Context().Done()
		}
	}))
	defer srv.Close()
	for _, name := range []string{"redirect", "offline", "junk", "huge", "expired", "missing", "urls"} {
		t.Setenv("JEND_TURN_AUTH_URL", srv.URL+"/"+name)
		t.Setenv("JEND_RELAY_ONLY", "false")
		cfg, err := webRTCConfiguration(t.Context(), false, nil)
		if err != nil || len(cfg.ICEServers) != 1 || cfg.ICEServers[0].URLs[0] != StunServer {
			t.Errorf("no direct fallback for %s", name)
		}
		t.Setenv("JEND_RELAY_ONLY", "true")
		if _, err := webRTCConfiguration(t.Context(), false, nil); err == nil {
			t.Errorf("relay-only leak for %s", name)
		}
	}
	if redirects.Load() != 0 {
		t.Fatal("followed redirect")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Millisecond)
	defer cancel()
	t.Setenv("JEND_TURN_AUTH_URL", srv.URL+"/slow")
	if _, err := webRTCConfiguration(ctx, false, nil); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("cancellation ignored")
	}
}

func TestMQTTWebRTCOfflineAndExpiry(t *testing.T) {
	t.Setenv("JEND_MQTT_ENDPOINT", "tcp://127.0.0.1:1883")
	t.Setenv("JEND_TURN_AUTH_URL", "")
	if err := os.Unsetenv("JEND_TURN_AUTH_URL"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("JEND_RELAY_ONLY", "false")
	local, err := mqttWebRTCConfiguration(t.Context())
	if err != nil || len(local.cfg.ICEServers) != 1 || local.cfg.ICEServers[0].URLs[0] != StunServer {
		t.Fatal("local signaler should skip managed TURN")
	}

	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		fmt.Fprintf(w, `{"ttl":900,"username":"session-%d","password":"fixture","uris":["turn:r.test:3478"]}`, n)
	}))
	defer srv.Close()
	t.Setenv("JEND_TURN_AUTH_URL", srv.URL)
	t.Setenv("JEND_RELAY_ONLY", "true")
	initial, err := mqttWebRTCConfiguration(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 2; i++ {
		if i == 2 {
			initial.refresh = time.Now().Add(-time.Second)
		}
		pc, err := initial.peer(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		servers := pc.GetConfiguration().ICEServers
		_ = pc.Close()
		if len(servers) != 1 || servers[0].Username != fmt.Sprintf("session-%d", i) {
			t.Fatal("missing or stale relay credentials")
		}
	}
}
