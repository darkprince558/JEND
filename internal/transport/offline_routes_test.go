package transport

import (
	"context"
	"errors"
	"github.com/darkprince558/jend/internal/osutils"
	"net"
	"testing"
	"time"

	"github.com/pion/ice/v2"
	"github.com/quic-go/quic-go"
)

// Fail at the factory boundary, before a real agent can bind or gather candidates.
// A nil config requests dynamic credentials. It does not mean direct-only.
func TestOfflineICEConfiguration(t *testing.T) {
	original := NewAgentFunc
	t.Cleanup(func() { NewAgentFunc = original })

	custom := CustomTurnConfig{URL: "turn:relay.invalid:3478", Username: "fixture", Password: "fixture-only"}
	for _, tc := range []struct {
		name    string
		offerer bool
		config  *CustomTurnConfig
	}{
		{"sender-custom", false, &custom},
		{"receiver-dynamic", true, nil},
		{"receiver-custom", true, &custom},
	} {
		t.Run(tc.name, func(t *testing.T) {
			unavailable := errors.New("fixture ICE unavailable")
			calls := 0
			NewAgentFunc = func(_ context.Context, controlling bool, got *CustomTurnConfig) (*ice.Agent, error) {
				calls++
				if controlling != tc.offerer || (got == nil) != (tc.config == nil) || (got != nil && *got != custom) {
					t.Fatal("incorrect ICE role or TURN configuration")
				}
				return nil, unavailable
			}
			sig := NewMockSignaler()
			manager := NewP2PManager(sig, "fixture", tc.config)
			conn, err := manager.EstablishConnection(t.Context(), tc.offerer)
			if !errors.Is(err, unavailable) || conn != nil || manager.Agent != nil || calls != 1 {
				t.Fatalf("expected one unsuccessful ICE attempt, got %d calls, err %v", calls, err)
			}
			if len(sig.SubscribeChan) != 0 || len(sig.PublishChan) != 0 {
				t.Fatal("signaling started despite agent failure")
			}
		})
	}
}

// One in-memory connection or an immediate route failure. No sockets are opened.
type fixtureListener struct {
	addr *net.UDPAddr
	next *quic.Conn
}

func (l *fixtureListener) Addr() net.Addr { return l.addr }
func (l *fixtureListener) Close() error   { return nil }

func (l *fixtureListener) Accept(context.Context) (*quic.Conn, error) {
	if l.next == nil {
		return nil, net.ErrClosed
	}
	conn := l.next
	l.next = nil
	return conn, nil
}

func TestOfflineDirectAndICEListeners(t *testing.T) {
	for _, failed := range []string{"direct", "ICE"} {
		t.Run(failed+" unavailable", func(t *testing.T) {
			m := NewMultiListener()
			t.Cleanup(func() { _ = m.Close() })
			direct := &fixtureListener{addr: &net.UDPAddr{IP: net.ParseIP("192.168.1.42"), Port: 9000}}
			iceRoute := &fixtureListener{addr: &net.UDPAddr{IP: net.ParseIP("fd7a:115c:a1e0::42"), Port: 9000}}
			want := new(quic.Conn)
			if failed == "direct" {
				iceRoute.next = want
			} else {
				direct.next = want
			}
			m.Add(direct)
			m.Add(iceRoute)

			ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
			defer cancel()
			got, err := m.Accept(ctx)
			if err != nil || got != want {
				t.Fatalf("surviving listener failed: %v", err)
			}
			if err := m.Close(); err != nil {
				t.Fatal(err)
			}
			if _, err := m.Accept(ctx); !errors.Is(err, net.ErrClosed) {
				t.Fatalf("accept after close returned %v", err)
			}
		})
	}
}

func TestOfflineUploadNames(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"../Résumé 42.zip", "Résumé 42.zip"},
		{"folder/旅行.jpg", "旅行.jpg"},
		{"folder/setup.Ps1", "setup.Ps1.jend-quarantine"},
		{"installer.COMMAND", "installer.COMMAND.jend-quarantine"},
		{"photo.jpg.exe", "photo.jpg.exe.jend-quarantine"},
		{"", "upload"},
	} {
		if got := sanitizeUploadFilename(tc.raw); got != tc.want {
			t.Errorf("sanitizeUploadFilename(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}

	dir := t.TempDir()
	for _, want := range []string{"photo.jpg", "photo (1).jpg", "photo (2).jpg"} {
		file, err := osutils.BeginIncoming(dir, "photo.jpg", 0, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		if file.Name() != want {
			file.Abort()
			t.Fatalf("unexpected collision path %q, want %q", file.Name(), want)
		}
		if err := file.Finish(); err != nil {
			t.Fatal(err)
		}
	}
}
