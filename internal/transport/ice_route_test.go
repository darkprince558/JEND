package transport

import (
	"context"
	"errors"
	"net"
	"testing"
	"time"

	"github.com/pion/ice/v2"
)

func TestSelectedRoute(t *testing.T) {
	host, stun, relay := ice.CandidateTypeHost, ice.CandidateTypeServerReflexive, ice.CandidateTypeRelay
	if iceRoute(host, stun) != "ICE connected without a TURN relay" {
		t.Fatal("server reflexive path misclassified")
	}
	if iceRoute(host, relay) != "ICE selected a TURN relay" || iceRoute(relay, stun) != "ICE selected a TURN relay" {
		t.Fatal("missing TURN disclosure")
	}
	if new(P2PManager).SelectedRoute() != "ICE connected (relay status unknown)" {
		t.Fatal("unknown path should not be advertised as direct")
	}
}

func TestTurnURL(t *testing.T) {
	for _, uri := range []string{"turn:relay.test:3478?transport=udp", "turns:relay.test:5349?transport=tcp"} {
		url, err := turnURL(uri, "user", "pass")
		if err != nil || url.Username != "user" || url.Password != "pass" {
			t.Errorf("failed to configure %q", uri)
		}
	}
	if _, err := turnURL("stun:relay.test:3478", "user", "pass"); err == nil {
		t.Fatal("STUN must not be configured as an authenticated relay")
	}
}

func TestAnswererPartialOfferCancels(t *testing.T) {
	original := NewAgentFunc
	defer func() { NewAgentFunc = original }()
	NewAgentFunc = func(context.Context, bool, *CustomTurnConfig) (*ice.Agent, error) {
		return ice.NewAgent(&ice.AgentConfig{
			MulticastDNSMode: ice.MulticastDNSModeDisabled,
			CandidateTypes:   []ice.CandidateType{ice.CandidateTypeHost},
			IPFilter:         func(net.IP) bool { return false },
		})
	}
	sig := NewMockSignaler()
	mgr := NewP2PManager(sig, "fixture", nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := mgr.EstablishConnection(ctx, false)
		done <- err
	}()
	select {
	case <-sig.SubscribeChan:
	case err := <-done:
		t.Fatalf("setup failed: %v", err)
	case <-time.After(time.Second):
		t.Fatal("subscribe timeout")
	}
	sig.Handler(nil, &mockMessage{payload: []byte(`{"type":"offer","ufrag":"incomplete"}`)})
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected cancellation, got %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("blocked waiting for a missing password")
	}
	if len(sig.PublishChan) != 0 {
		t.Fatal("published before a complete offer")
	}
}
