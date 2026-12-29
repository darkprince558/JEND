package transfer

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type mockStore struct {
	mu sync.Mutex
	m  map[string][]byte
}

func (s *mockStore) put(_ context.Context, key string, b []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m[key] != nil {
		return errors.New("exists")
	}
	s.m[key] = bytes.Clone(b)
	return nil
}
func (s *mockStore) get(_ context.Context, key string, max int64) ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b := s.m[key]
	if b == nil {
		return nil, errMissing
	}
	if int64(len(b)) > max {
		return nil, errors.New("size")
	}
	return bytes.Clone(b), nil
}
func TestPickupNeedsReceipt(t *testing.T) {
	for _, tc := range []string{"verified", "tamper", "reject", "wrong-code", "forged", "cancel", "empty", "write-failure", "receipt-failure"} {
		t.Run(tc, func(t *testing.T) {
			s := &mockStore{m: map[string][]byte{}}
			dir := t.TempDir()
			file := filepath.Join(dir, "東京.txt")
			plain := []byte("synthetic file contents")
			if tc == "empty" {
				plain = nil
			}
			if err := os.WriteFile(file, plain, 0600); err != nil {
				t.Fatal(err)
			}
			code := NewCode()
			m, err := open(code)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			ready := make(chan struct{})
			done := make(chan error, 1)
			go func() { done <- Send(ctx, s, code, file, time.Millisecond, func() { close(ready) }) }()
			select {
			case <-ready:
			case e := <-done:
				t.Fatal(e)
			case <-ctx.Done():
				t.Fatal("upload timed out")
			}
			sealed, _ := s.get(ctx, m.key, maxObject)
			if bytes.Contains(sealed, []byte("東京")) || strings.Contains(m.key, code) || (len(plain) > 0 && bytes.Contains(sealed, plain)) {
				t.Fatal("plaintext leak")
			}
			switch tc {
			case "forged":
				if err := s.put(ctx, m.key+".receipt", make([]byte, 32)); err != nil {
					t.Fatal(err)
				}
			case "cancel":
				cancel()
			default:
				if tc == "wrong-code" {
					code = NewCode()
				}
				if tc == "tamper" {
					s.mu.Lock()
					s.m[m.key][0] ^= 1
					s.mu.Unlock()
				}
				if tc == "receipt-failure" {
					if err := s.put(ctx, m.key+".receipt", []byte("x")); err != nil {
						t.Fatal(err)
					}
				}
				out := dir
				if tc == "write-failure" {
					out = file
				}
				name, err := Receive(ctx, s, code, out, func(string, int64, string) bool { return tc != "reject" })
				if tc == "verified" || tc == "empty" || tc == "receipt-failure" {
					if (err != nil) != (tc == "receipt-failure") || name != "東京 (1).txt" {
						t.Fatal(name, err)
					}
					got, e := os.ReadFile(filepath.Join(dir, name))
					if e != nil || !bytes.Equal(got, plain) {
						t.Fatal("wrong bytes")
					}
				} else {
					if err == nil || name != "" {
						t.Fatal("accepted invalid transfer")
					}
					cancel()
				}
			}
			e := <-done
			if (e == nil) != (tc == "verified" || tc == "empty") {
				t.Fatalf("sender result %v", e)
			}
		})
	}
}
