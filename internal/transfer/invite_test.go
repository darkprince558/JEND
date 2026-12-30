package transfer

import (
	"strings"
	"testing"
)

func TestWebInviteFormats(t *testing.T) {
	for range 100 {
		a := NewWebInvite(false)
		if got, ok := WebInvite(strings.ToLower(a), false); !ok || len(a) != 8 || got != a {
			t.Fatal("standard code")
		}
		b := NewWebInvite(true)
		if got, ok := WebInvite(b, false); !ok || len(b) != 24 || b != got || b == strings.ToLower(b) || b == strings.ToUpper(b) {
			t.Fatal("high security code")
		}
	}
	for _, s := range []string{"n1-" + strings.Repeat("a", 26), "n2-" + strings.Repeat("b", 32), "bad/tag!", "one-two-three", "AbC012"} {
		if _, ok := WebInvite(s, false); ok {
			t.Fatal("ambiguous or invalid invite auto-routed")
		}
	}
}
