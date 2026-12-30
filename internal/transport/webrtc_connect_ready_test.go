package transport

import (
	"strings"
	"testing"
)

func TestQRChatCannotSendWithoutPeer(t *testing.T) {
	server := NewWebRTCConnectServer(nil, "test")
	for _, err := range []error{server.SendMessage("hello"), server.SendFile("missing.txt")} {
		if err == nil || !strings.Contains(err.Error(), "no browser connected") {
			t.Fatalf("expected a connection error, got %v", err)
		}
	}
}
