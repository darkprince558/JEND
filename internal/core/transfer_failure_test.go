package core

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"

	"github.com/darkprince558/jend/internal/transport"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"
)

type shortDestination struct{}

func (shortDestination) Write(p []byte) (int, error) { return len(p) - 1, nil }
func TestShortDestinationWrite(t *testing.T) {
	var data bytes.Buffer
	if err := protocol.EncodeHeader(&data, protocol.TypeData, 3); err != nil {
		t.Fatal(err)
	}
	data.WriteString("abc")
	err := receiveRange(&data, shortDestination{}, 3, func(int64) { t.Fatal("counted failed write") })
	if !errors.Is(err, io.ErrShortWrite) || !errors.Is(err, errReceive) {
		t.Fatalf("short write: %v", err)
	}
}

func TestSenderRefusal(t *testing.T) {
	var req bytes.Buffer
	if err := protocol.EncodeHeader(&req, protocol.TypeCancel, 0); err != nil {
		t.Fatal(err)
	}
	done, err := handleConnection(context.Background(), testStream{&req, io.Discard}, strings.NewReader("abc"), false, "report.txt", "", testOffer("abc").Hash, 0, 3, time.Time{}, time.Time{}, func(tea.Msg) {}, true, false)
	if done || !errors.Is(err, errPeerDeclined) {
		t.Fatalf("refusal not terminal: %v %v", done, err)
	}
}

func TestArchiveFailureAfterPublication(t *testing.T) {
	dir := t.TempDir()
	const content = "invalid archive"
	meta := testOffer(content)
	sender, receiver := net.Pipe()
	defer receiver.Close()
	if err := receiver.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		defer sender.Close()
		_, err := handleConnection(context.Background(), sender, strings.NewReader(content), false, "test.zip", "local-test", meta.Hash, 0, meta.Size, time.Time{}, time.Time{}, func(tea.Msg) {}, false, false)
		result <- err
	}()
	complete := false
	done, _, hash, err := handleReceiveSession(nil, receiver, "local-test", dir, true, true, func(m tea.Msg) {
		if p, ok := m.(ui.ProgressMsg); ok && p.SentBytes == p.TotalBytes {
			complete = true
		}
	}, 1, true, nil, false, context.Background())
	if !done || complete || hash != meta.Hash || !errors.Is(err, zip.ErrFormat) {
		t.Fatalf("done=%v, complete=%v, err=%v", done, complete, err)
	}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "test.zip")); err != nil || string(b) != content {
		t.Fatal("lost verified archive")
	}
}

func TestExtractionSafety(t *testing.T) {
	for _, name := range []string{"nested/ok.txt", "existing", "../outside", "link/conflict", "/absolute", "blocked/entry"} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			existing := filepath.Join(dir, "existing")
			if err := os.WriteFile(existing, []byte("original"), 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, "blocked"), []byte("file"), 0600); err != nil {
				t.Fatal(err)
			}
			if name == "link/conflict" {
				if err := os.Symlink(t.TempDir(), filepath.Join(dir, "link")); err != nil {
					t.Skip(err)
				}
			}
			var b bytes.Buffer
			z := zip.NewWriter(&b)
			f, err := z.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.Write([]byte("new")); err != nil {
				t.Fatal(err)
			}
			if err := z.Close(); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(dir, "test.zip")
			if err := os.WriteFile(path, b.Bytes(), 0600); err != nil {
				t.Fatal(err)
			}
			err = extractArchive(path, "test.zip", dir)
			if name == "nested/ok.txt" {
				if err != nil {
					t.Fatal(err)
				}
				if got, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(got) != "new" {
					t.Fatal("extraction failed")
				}
			} else if err == nil {
				t.Fatal("accepted unsafe or conflicting entry")
			}
			if got, err := os.ReadFile(existing); err != nil || string(got) != "original" {
				t.Fatal("overwrote existing entry")
			}
		})
	}
}

// Only a loopback DirectPair. Never start discovery, registration or history.
func localFixture(t *testing.T) (*transport.DirectPair, string, string, string) {
	t.Helper()
	pair, err := transport.NewDirectPair("127.0.0.1", "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	sock, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	addr := sock.LocalAddr().String()
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	if err := sock.Close(); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "fixture.txt")
	if err := os.WriteFile(file, []byte("test"), 0600); err != nil {
		t.Fatal(err)
	}
	return pair, port, addr, file
}

func TestSenderConnectedDeadline(t *testing.T) {
	pair, port, addr, file := localFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		result <- RunSender(ctx, nil, ui.RoleSender, file, "", false, "synthetic", port, 2*time.Second, false, false, true, nil, false, pair)
	}()
	for {
		attempt, stop := context.WithTimeout(ctx, 300*time.Millisecond)
		conn, err := pair.Dial(attempt, addr)
		stop()
		if err == nil {
			defer func() { _ = conn.CloseWithError(0, "test ended") }()
			break
		}
		select {
		case err := <-result:
			t.Fatalf("sender exited before test connection: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(25 * time.Millisecond):
		}
	}
	// The peer has connected but deliberately never opens a stream.
	select {
	case err := <-result:
		if !errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
			t.Fatalf("wrong session result: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("connected sender hung")
	}
}

func TestReceiverConnectedDeadline(t *testing.T) {
	pair, port, _, _ := localFixture(t)
	listener, err := pair.Listen(port)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	dir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() {
		result <- RunReceiver(ctx, nil, "synthetic", "127.0.0.1", port, dir, false, true, true, 1, nil, true, pair)
	}()
	conn, err := listener.Accept(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.CloseWithError(0, "test ended") }()
	// Leave the receiver blocked in authentication, then cancel the session.
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("wrong cancellation result: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("receiver hung after cancellation")
	}
}

func TestDirectLocalDecisions(t *testing.T) {
	for _, decision := range []string{"decline", "accept"} {
		t.Run(decision, func(t *testing.T) {
			pair, port, _, file := localFixture(t)
			dir := t.TempDir()
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			result := make(chan error, 1)
			go func() {
				result <- RunSender(ctx, nil, ui.RoleSender, file, "", false, "synthetic", port, 8*time.Second, false, false, true, nil, false, pair)
			}()
			p := tea.NewProgram(ui.NewModel(ui.RoleReceiver, "", "synthetic"), tea.WithInput(nil), tea.WithOutput(io.Discard), tea.WithoutRenderer(), tea.WithoutSignalHandler(), tea.WithFilter(func(_ tea.Model, msg tea.Msg) tea.Msg {
				if req, ok := msg.(ui.RequestApprovalMsg); ok {
					req.Resp <- decision == "accept"
				}
				return msg
			}))
			uiDone := make(chan error, 1)
			go func() { _, err := p.Run(); uiDone <- err }()
			recvErr := RunReceiver(ctx, p, "synthetic", "127.0.0.1", port, dir, false, true, true, 1, nil, false, pair)
			p.Quit()
			if err := <-uiDone; err != nil {
				t.Fatal(err)
			}
			sendErr := <-result
			data, readErr := os.ReadFile(filepath.Join(dir, filepath.Base(file)))
			if decision == "decline" {
				if !errors.Is(recvErr, errReceive) || !errors.Is(sendErr, errPeerDeclined) || !os.IsNotExist(readErr) {
					t.Fatalf("decline: receive=%v send=%v read=%v", recvErr, sendErr, readErr)
				}
			} else if recvErr != nil || sendErr != nil || readErr != nil || string(data) != "test" {
				t.Fatalf("receipt: receive=%v send=%v read=%v", recvErr, sendErr, readErr)
			}
		})
	}
}

func TestTarExtraction(t *testing.T) {
	var b bytes.Buffer
	gz := gzip.NewWriter(&b)
	tw := tar.NewWriter(gz)
	if err := tw.WriteHeader(&tar.Header{Name: "nested/test", Mode: 0600, Size: 3}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write([]byte("abc")); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []bool{false, true} {
		dir := t.TempDir()
		path := filepath.Join(dir, "test.tar.gz")
		data := b.Bytes()
		if bad {
			data[len(data)-8] ^= 1
		}
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		err := extractArchive(path, "test.tar.gz", dir)
		if bad {
			if !errors.Is(err, gzip.ErrChecksum) {
				t.Fatalf("missing trailer check: %v", err)
			}
		} else if err != nil {
			t.Fatal(err)
		}
	}
}

// Exercise the CLI's ordinary listener, without the DirectPair or hosted
// flags. A successful stream write alone cannot establish delivery.
func TestLoopbackWaitsForVerifiedDelivery(t *testing.T) {
	for _, confirm := range []bool{false, true} {
		name := "disconnected"
		if confirm {
			name = "confirmed"
		}
		t.Run(name, func(t *testing.T) {
			pair, port, addr, file := localFixture(t)
			ctx, cancel := context.WithTimeout(Loopback(t.Context()), 10*time.Second)
			defer cancel()
			result := make(chan error, 1)
			go func() {
				result <- RunSender(ctx, nil, ui.RoleSender, file, "", false, "synthetic", port, 8*time.Second, false, false, true, nil, false, nil)
			}()
			for {
				attempt, stop := context.WithTimeout(ctx, 400*time.Millisecond)
				conn, err := pair.Dial(attempt, addr)
				stop()
				if err != nil {
					if ctx.Err() != nil {
						t.Fatal(err)
					}
					continue
				}
				defer func() { _ = conn.CloseWithError(0, "test ended") }()
				raw, err := conn.OpenStreamSync(ctx)
				if err != nil {
					t.Fatal(err)
				}
				key, err := authenticateNative(raw, "synthetic", 1)
				if err != nil {
					t.Fatal(err)
				}
				stream, err := NewSecureStream(raw, key)
				if err != nil {
					t.Fatal(err)
				}
				offer, err := readOffer(stream)
				if err != nil {
					t.Fatal(err)
				}
				if !offer.Receipt {
					t.Fatal("ordinary sender does not request a delivery receipt")
				}
				if err := sendOffset(stream, 0); err != nil {
					t.Fatal(err)
				}
				var data bytes.Buffer
				if err := receiveRange(stream, &data, offer.Size, func(int64) {}); err != nil || data.String() != "test" {
					t.Fatalf("payload: %v", err)
				}
				select {
				case err := <-result:
					t.Fatalf("sender finished before verification: %v", err)
				case <-time.After(100 * time.Millisecond):
				}
				if confirm {
					if err := sendOffset(stream, offer.Size); err != nil {
						t.Fatal(err)
					}
				} else if err := raw.Close(); err != nil {
					t.Fatal(err)
				}
				select {
				case err := <-result:
					if confirm && err != nil || !confirm && !errors.Is(err, errUnconfirmedDelivery) {
						t.Fatalf("unexpected delivery result: %v", err)
					}
				case <-time.After(3 * time.Second):
					t.Fatal("sender did not resolve receipt")
				}
				return
			}
		})
	}
}
