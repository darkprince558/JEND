package core

import (
	"context"
	"errors"
	"slices"
	"testing"

	"github.com/darkprince558/jend/internal/discovery"
	"github.com/quic-go/quic-go"
)

func TestReceiverFailover(t *testing.T) {
	for _, tc := range []struct {
		name string
		ip   string
		want []string
	}{
		{"unreachable", "192.0.2.3", []string{"192.0.2.1:9000", "192.0.2.3:9000", "ICE"}},
		{"repeated", "192.0.2.1", []string{"192.0.2.1:9000", "ICE"}},
		{"loopback", "127.0.0.1", []string{"192.0.2.1:9000", "ICE"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			wantErr := errors.New("synthetic ICE failure")
			r := receiverRoutes{
				status: func(string) {},
				local: func(context.Context) ([]string, error) {
					return []string{"192.0.2.1:9000"}, nil
				},
				registry: func(context.Context) (*discovery.RegistryItem, error) {
					return &discovery.RegistryItem{IP: tc.ip, Port: 9000}, nil
				},
				dial: func(ctx context.Context, addr string) (*quic.Conn, error) {
					if _, ok := ctx.Deadline(); !ok {
						t.Fatal("unbounded QUIC attempt")
					}
					got = append(got, addr)
					return nil, context.DeadlineExceeded
				},
				ice: func(ctx context.Context) (*quic.Conn, error) {
					if _, ok := ctx.Deadline(); !ok {
						t.Fatal("unbounded ICE attempt")
					}
					got = append(got, "ICE")
					return nil, wantErr
				},
			}
			_, _, err := r.connect(context.Background(), "", "9000")
			if !errors.Is(err, wantErr) || !slices.Equal(got, tc.want) {
				t.Fatalf("got %v, %v, want %v then ICE failure", got, err, tc.want)
			}
		})
	}
}

func TestExplicitHostCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	calls := 0
	r := receiverRoutes{
		status: func(string) {},
		dial: func(_ context.Context, addr string) (*quic.Conn, error) {
			calls++
			if addr != "[fd7a:115c:a1e0::1]:9000" {
				t.Fatalf("unexpected dial %s", addr)
			}
			cancel()
			return nil, context.Canceled
		},
	}
	if _, _, err := r.connect(ctx, "fd7a:115c:a1e0::1", "9000"); !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatalf("got %d attempts and error %v", calls, err)
	}
}

func TestS3RecordBeforeAddressValidation(t *testing.T) {
	r := receiverRoutes{
		status: func(string) {},
		local:  func(context.Context) ([]string, error) { return nil, context.DeadlineExceeded },
		registry: func(context.Context) (*discovery.RegistryItem, error) {
			return &discovery.RegistryItem{PublicKey: []byte(`{"type":"s3","key":"test"}`)}, nil
		},
	}
	if conn, meta, err := r.connect(context.Background(), "", "9000"); conn != nil || meta["key"] != "test" || err != nil {
		t.Fatalf("expected S3 metadata, got %v, %v, %v", conn, meta, err)
	}
}

func TestActiveBrowserCompletesAfterNativeFailure(t *testing.T) {
	result := make(chan error, 1)
	result <- nil
	if err := awaitBrowser(context.Background(), nil, result); err != nil {
		t.Fatal(err)
	}
}

func TestExpiredRegistryRecordSkipsDirectAndS3(t *testing.T) {
	expected := new(quic.Conn)
	r := receiverRoutes{
		status: func(string) {},
		local:  func(context.Context) ([]string, error) { return nil, context.DeadlineExceeded },
		registry: func(context.Context) (*discovery.RegistryItem, error) {
			return &discovery.RegistryItem{
				IP: "192.0.2.1", Port: 9000, ExpiresAt: 1,
				PublicKey: []byte(`{"type":"s3","key":"expired"}`),
			}, nil
		},
		ice: func(context.Context) (*quic.Conn, error) { return expected, nil },
	}
	if conn, meta, err := r.connect(context.Background(), "", "9000"); conn != expected || meta != nil || err != nil {
		t.Fatalf("stale record should fall through to ICE, got %v, %v", meta, err)
	}
}
