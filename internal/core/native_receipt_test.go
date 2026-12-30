package core

import (
	"bytes"
	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/pkg/protocol"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestHostedNativeReceipt(t *testing.T) {
	for _, kind := range []string{"text", "file", "empty"} {
		t.Run(kind, func(t *testing.T) {
			content := "hosted native transfer"
			if kind == "empty" {
				content = ""
			}
			offer := testOffer(content)
			tx, rx := net.Pipe()
			defer rx.Close()
			if err := rx.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() {
				defer tx.Close()
				_, err := handleConnection(t.Context(), tx, strings.NewReader(content), kind == "text", "sample.txt", "private", offer.Hash, 0, offer.Size, time.Time{}, time.Time{}, func(tea.Msg) {}, false, true)
				done <- err
			}()
			ok, _, hash, err := handleReceiveSession(nil, rx, "private", t.TempDir(), false, true, func(tea.Msg) {}, 1, true, nil, false, t.Context())
			if err != nil || !ok || hash != offer.Hash {
				t.Fatalf("receive failed: %v", err)
			}
			if err := <-done; err != nil {
				t.Fatal(err)
			}
		})
	}
}
func TestHostedNativeMissingReceipt(t *testing.T) {
	for _, count := range []int64{-1, 2, 3} {
		var input bytes.Buffer
		if err := protocol.EncodeHeader(&input, protocol.TypeAck, 0); err != nil {
			t.Fatal(err)
		}
		if count >= 0 {
			if err := sendOffset(&input, count); err != nil {
				t.Fatal(err)
			}
		}
		done, err := handleConnection(t.Context(), testStream{&input, io.Discard}, strings.NewReader("abc"), false, "sample.txt", "", testOffer("abc").Hash, 0, 3, time.Time{}, time.Time{}, func(tea.Msg) {}, true, true)
		if done != (count == 3) || (err == nil) != done {
			t.Fatalf("receipt %d: done=%v err=%v", count, done, err)
		}
	}
}
