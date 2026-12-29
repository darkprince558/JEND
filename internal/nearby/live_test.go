//go:build e2e

package nearby

import (
	"context"
	"net"
	"strconv"
	"testing"
	"time"
)

// Exercise the actual Bonjour provider on a trusted LAN. Only synthetic
// identifiers are announced. No offer is sent or accepted.
func TestNearbyMulticast(t *testing.T) {
	a, b := newTest(t, "JEND A"), newTest(t, "JEND B")
	a.local = false
	b.local = false
	ctx, stop := context.WithTimeout(context.Background(), 25*time.Second)
	defer stop()
	go a.discover(ctx, 41891)
	go b.discover(ctx, 41892)
	check := func(n, peer *Node, port int) bool {
		n.mu.Lock()
		defer n.mu.Unlock()
		addr := n.found[peer.id].addr
		if addr == "" {
			return false
		}
		_, actual, e := net.SplitHostPort(addr)
		return e == nil && actual == strconv.Itoa(port)
	}
	for ctx.Err() == nil {
		if check(a, b, 41892) && check(b, a, 41891) {
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatal("both mDNS advertisements must be discovered")
}
