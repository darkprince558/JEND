package core

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

func TestNativeSenderDeclineBeforeMetadata(t *testing.T) {
	const code = "n2-AbCdEfGhIjKlMnOpQrStUvWxYz123456"
	id, old, err := nativeLookup(code, transferPrefix, true)
	if err != nil || old || !strings.HasPrefix(id, "id1-") || strings.Contains(id, code[3:]) {
		t.Fatal("expected a private lookup")
	}
	if alt, _, _ := nativeLookup(strings.ToLower(code), transferPrefix, true); alt == id {
		t.Fatal("case folding changed strong invitation")
	}
	if _, _, err := nativeLookup(code, connectPrefix, true); err == nil {
		t.Fatal("Connect confused with transfer")
	}
	tx, rx := net.Pipe()
	defer rx.Close()
	if err := rx.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		defer tx.Close()
		ctx := context.WithValue(t.Context(), approvedPeerKey{}, func() bool { return false })
		_, err := handleConnection(ctx, tx, strings.NewReader("private"), false, "private.txt", code, testOffer("private").Hash, 0, 7, time.Time{}, time.Time{}, func(tea.Msg) {}, false, false)
		result <- err
	}()
	key, err := authenticateNative(rx, code, 1)
	if err != nil {
		t.Fatal(err)
	}
	stream, err := NewSecureStream(rx, key)
	if err != nil {
		t.Fatal(err)
	}
	meta, err := readOffer(stream)
	_ = rx.Close()
	if meta.Name != "" || !errors.Is(err, errReceive) || !errors.Is(err, errSenderDeclined) {
		t.Fatalf("expected terminal refusal before offer, got %v", err)
	}
	if !errors.Is(<-result, errSenderDeclined) {
		t.Fatal("sender did not report refusal")
	}
}
