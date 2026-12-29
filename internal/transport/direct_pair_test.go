package transport

import (
	"context"
	"net"
	"testing"
	"time"
)

func TestBoundPair(t *testing.T) {
	for _, tc := range []struct {
		local, peer string
		ok          bool
	}{
		{"100.81.2.1", "100.81.2.2", true}, {"fd7a:115c:a1e0::1", "[fd7a:115c:a1e0::2]", true},
		{"127.0.0.1", "127.0.0.1", true}, {"::1", "[::1]", true},
		{"100.81.2.1", "127.0.0.1", false}, {"0.0.0.0", "100.81.2.2", false},
		{"100.81.2.1", "host", false}, {"100.81.2.1", "100.81.2.1", false}, {"::1", "127.0.0.1", false},
	} {
		p, err := NewDirectPair(tc.local, tc.peer)
		if (err == nil) != tc.ok {
			t.Fatal(tc, err)
		}
		if err != nil {
			continue
		}
		if !p.Allows(&net.UDPAddr{IP: net.IP(p.peer.AsSlice())}) || p.Allows(&net.UDPAddr{IP: net.IPv4zero}) {
			t.Fatal("peer check")
		}
		if _, err := p.Dial(context.Background(), "192.0.2.1:9000"); err == nil {
			t.Fatal("peer was not pinned")
		}
	}
}

// Capture only our own loopback client's first UDP datagram, before any
// handshake response or path MTU probing can increase its packet size.
func TestDirectPairInitialDatagram(t *testing.T) {
	p, err := NewDirectPair("127.0.0.1", "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	dst, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer dst.Close()
	deadline := time.Now().Add(5 * time.Second)
	if err := dst.SetReadDeadline(deadline); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithDeadline(context.Background(), deadline)
	done := make(chan error, 1)
	go func() {
		conn, err := p.Dial(ctx, dst.LocalAddr().String())
		if conn != nil {
			_ = conn.CloseWithError(0, "fixture complete")
		}
		done <- err
	}()
	buf := make([]byte, 2048)
	n, _, readErr := dst.ReadFromUDP(buf)
	cancel()
	dialErr := <-done
	if readErr != nil {
		t.Fatalf("read initial: %v (dial: %v)", readErr, dialErr)
	}
	if n != 1200 {
		t.Fatalf("first QUIC datagram = %d bytes, want 1200", n)
	}
}

func TestDirectPairPathMTUDiscovery(t *testing.T) {
	cfg := directPairQUICConfig()
	if cfg.InitialPacketSize != 1200 || cfg.DisablePathMTUDiscovery {
		t.Fatalf("initial size %d, path MTU discovery disabled %v", cfg.InitialPacketSize, cfg.DisablePathMTUDiscovery)
	}
}
