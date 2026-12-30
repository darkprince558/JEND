package ui

import (
	"strings"
	"testing"
)

func TestConnectInvitationVisibility(t *testing.T) {
	const code = "c1-example"
	host := NewConnectModel(true, code)
	if !strings.Contains(host.View(), code) {
		t.Fatal("waiting host needs an invitation")
	}
	host.Sender = func(string, bool) error { return nil }
	client := NewConnectModel(false, code)
	if strings.Contains(host.View(), code) || strings.Contains(client.View(), code) {
		t.Fatal("invitation should only appear on the waiting host")
	}
}
