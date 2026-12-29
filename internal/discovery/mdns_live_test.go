//go:build e2e

package discovery

import (
	"crypto/rand"
	"strings"
	"testing"
	"time"
)

// A real multicast advertisement with a synthetic hash. No registry, subnet
// probing or file transfer. Run only on a trusted local network.
func TestLocalMulticast(t *testing.T) {
	code := rand.Text()
	hash := ComputeHash(code)
	stop, e := NewMDNSProvider().Advertise("JendSender-"+hash[:8], ServiceType, "local.", 49181, []string{"hash=" + hash})
	if e != nil {
		t.Fatal(e)
	}
	defer stop()
	addresses, e := findSenderMDNS(t.Context(), code, 8*time.Second)
	if e != nil {
		t.Fatal(e)
	}
	for _, candidate := range addresses {
		if strings.HasSuffix(candidate, ":49181") {
			return
		}
	}
	t.Fatal("no eligible local record")
}
