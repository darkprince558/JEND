package core

import (
	"strings"
	"testing"
)

func TestNativeLookupIDs(t *testing.T) {
	for _, mode := range []struct {
		newCode func() string
		prefix  string
		other   string
	}{
		{NewNativeCode, transferPrefix, connectPrefix},
		{NewConnectCode, connectPrefix, transferPrefix},
	} {
		code := mode.newCode()
		id, legacy, err := nativeLookup(code, mode.prefix, false)
		if err != nil || legacy || !strings.HasPrefix(id, "id1-") ||
			strings.Contains(id, strings.TrimPrefix(code, mode.prefix)) {
			t.Fatal("expected a non-secret discovery identifier")
		}
		peerID, legacy, err := nativeLookup(code, mode.prefix, true)
		if err != nil || legacy || peerID != id {
			t.Fatal("sender and receiver must discover the same ID")
		}
		next, _, err := nativeLookup(mode.newCode(), mode.prefix, false)
		if err != nil || next == id {
			t.Fatal("new transfer reused a discovery identifier")
		}
		for _, bad := range []string{"", id, mode.prefix + "bad", mode.prefix + "abc-def", mode.other + code[3:], strings.ToUpper(code), "n2-" + code[3:], "s3v1-" + code[3:]} {
			if out, fallback, err := nativeLookup(bad, mode.prefix, true); err == nil || out != "" || fallback {
				t.Fatal("invalid or wrong-mode code reached discovery")
			}
		}
	}
}

func TestLegacyDiscoveryOnlyForReceiver(t *testing.T) {
	for _, code := range []string{"blue-test-code", "Abcd12"} {
		if _, _, err := nativeLookup(code, transferPrefix, false); err == nil {
			t.Fatal("new sender must not offer a legacy code")
		}
		id, old, err := nativeLookup(code, transferPrefix, true)
		if err != nil || !old || id != code {
			t.Fatal("legacy receive must preserve the exact code")
		}
	}
	if _, _, err := nativeLookup("Abcd12", connectPrefix, true); err == nil {
		t.Fatal("cloud codes are not Connect invites")
	}
}
