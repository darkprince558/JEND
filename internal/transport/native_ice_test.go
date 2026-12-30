package transport

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/ice/v2"
	"github.com/pion/turn/v2"
)

func TestNativeICEPrivateSignalersSkipHostedTURN(t *testing.T) {
	t.Setenv("JEND_TURN_AUTH_URL", "")
	if err := os.Unsetenv("JEND_TURN_AUTH_URL"); err != nil {
		t.Fatal(err)
	}
	settings := []string{"JEND_NATIVE_SIGNAL_URL", "JEND_MQTT_ENDPOINT", "JEND_IOT_ENDPOINT"}
	for _, setting := range settings {
		t.Setenv(setting, "")
	}
	if endpoint := webTURNEndpoint(hostedNativeTURN()); endpoint != "https://www.jend.app/api/turn" {
		t.Fatal("native ICE should use the hosted TURN endpoint by default")
	}
	for _, setting := range settings {
		t.Run(setting, func(t *testing.T) {
			t.Setenv(setting, "fixture")
			if webTURNEndpoint(hostedNativeTURN()) != "" {
				t.Fatal("private signaler used hosted credentials")
			}
		})
	}
}

func TestNativeICEAuthPolicy(t *testing.T) {
	var calls atomic.Int32
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.RequestURI() != "/turn" {
			t.Error("unexpected credential request")
		}
		calls.Add(1)
		fmt.Fprint(w, `{"ttl":900,"username":"local","password":"fixture","uris":["turn:test.invalid:53?transport=udp","turn:test.invalid:3478?transport=tcp","turns:test.invalid:443?transport=tcp","turns:test.invalid:443?transport=udp"]}`)
	}))
	defer auth.Close()
	t.Setenv("JEND_TURN_AUTH_URL", auth.URL+"/turn")
	t.Setenv("JEND_RELAY_ONLY", "true")
	t.Setenv("JEND_NATIVE_SIGNAL_URL", "ws://127.0.0.1/ws")
	cfg, err := nativeICEConfig(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(cfg.CandidateTypes, []ice.CandidateType{ice.CandidateTypeRelay}) ||
		!cfg.DisableActiveTCP || cfg.MulticastDNSMode != ice.MulticastDNSModeDisabled {
		t.Fatal("relay-only config permitted direct discovery")
	}
	if len(cfg.Urls) != 3 || cfg.Urls[0].Port != 53 || cfg.Urls[1].Proto.String() != "tcp" ||
		cfg.Urls[2].Scheme.String() != "turns" || cfg.Urls[2].Port != 443 {
		t.Fatal("lost TURN transport choices or accepted an invalid URI")
	}
	for _, u := range cfg.Urls {
		if u.Username != "local" || u.Password != "fixture" {
			t.Fatal("missing short-lived credentials")
		}
	}
	custom := &CustomTurnConfig{URL: "turns:custom.invalid:443?transport=tcp", Username: "custom", Password: "private"}
	cfg, err = nativeICEConfig(t.Context(), custom)
	if err != nil || len(cfg.Urls) != 1 || cfg.Urls[0].Host != "custom.invalid" {
		t.Fatal("custom relay was not authoritative")
	}
	custom.URL = "turn:bad@host"
	if _, err = nativeICEConfig(t.Context(), custom); err == nil || strings.Contains(err.Error(), custom.Password) {
		t.Fatal("invalid custom relay allowed or password logged")
	}
	if calls.Load() != 1 {
		t.Fatal("custom relay contacted the issuer")
	}
}

func TestNativeICEIssuerUnavailable(t *testing.T) {
	t.Setenv("JEND_TURN_AUTH_URL", "")
	t.Setenv("JEND_RELAY_ONLY", "false")
	cfg, err := nativeICEConfig(t.Context(), nil)
	if err != nil || !slices.Contains(cfg.CandidateTypes, ice.CandidateTypeHost) ||
		!slices.Contains(cfg.CandidateTypes, ice.CandidateTypeServerReflexive) ||
		len(cfg.Urls) == 0 || cfg.Urls[0].String() != StunServer {
		t.Fatal("ordinary direct fallback lost")
	}
	t.Setenv("JEND_RELAY_ONLY", "true")
	if _, err := NewICEAgent(t.Context(), false, nil); err == nil {
		t.Fatal("silent fallback to a direct connection")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := NewICEAgent(ctx, false, nil); !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation ignored")
	}
}

func TestNativeICEGathersOnlyRelayOverTCP(t *testing.T) {
	// Bind both the allocation and relay to loopback. No external credentials,
	// ICE peers, public addresses or DNS are needed for this check.
	const realm = "jend-loopback"
	secret := rand.Text()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	relay, err := turn.NewServer(turn.ServerConfig{
		Realm: realm,
		AuthHandler: func(user, requestedRealm string, _ net.Addr) ([]byte, bool) {
			return turn.GenerateAuthKey(user, realm, secret), user == "fixture" && requestedRealm == realm
		},
		ListenerConfigs: []turn.ListenerConfig{{
			Listener:              listener,
			PermissionHandler:     func(_ net.Addr, ip net.IP) bool { return ip.IsLoopback() },
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: net.IPv4(127, 0, 0, 1), Address: "127.0.0.1"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = relay.Close() }()
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"username":"fixture","password":"%s","ttl":900,"uris":["turn:%s?transport=tcp"]}`, secret, listener.Addr())
	}))
	defer auth.Close()
	t.Setenv("JEND_TURN_AUTH_URL", auth.URL)
	t.Setenv("JEND_RELAY_ONLY", "true")
	agent, err := NewICEAgent(t.Context(), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = agent.Close() }()
	done := make(chan struct{})
	if err := agent.OnCandidate(func(c ice.Candidate) {
		if c == nil {
			close(done)
		}
	}); err != nil {
		t.Fatal(err)
	}
	if err := agent.GatherCandidates(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("TURN/TCP allocation timed out")
	}
	candidates, err := agent.GetLocalCandidates()
	if err != nil || len(candidates) != 1 || candidates[0].Type() != ice.CandidateTypeRelay {
		t.Fatal("expected exactly one relay candidate")
	}
}
