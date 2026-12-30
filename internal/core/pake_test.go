package core

import (
	"bytes"
	"net"
	"testing"
	"time"
)

func TestNativeCodeAuthentication(t *testing.T) {
	for _, match := range []bool{true, false} {
		code := NewNativeCode()
		peerCode := code
		if !match {
			peerCode = NewNativeCode()
		}
		a, b := net.Pipe()
		for _, conn := range []net.Conn{a, b} {
			if err := conn.SetDeadline(time.Now().Add(10 * time.Second)); err != nil {
				t.Fatal(err)
			}
		}
		type result struct {
			key []byte
			err error
		}
		done := make(chan result, 1)
		go func() {
			defer func() { _ = a.Close() }()
			key, err := authenticateNative(a, code, 0)
			done <- result{key, err}
		}()
		key, err := authenticateNative(b, peerCode, 1)
		_ = b.Close()
		sender := <-done
		if match {
			if err != nil || sender.err != nil || len(key) != ArgonKeyLen || !bytes.Equal(sender.key, key) {
				t.Fatalf("matching codes did not establish the same key: %v %v", sender.err, err)
			}
		} else if err == nil || sender.err == nil || sender.key != nil || key != nil {
			t.Fatal("mismatched codes must not establish a session")
		}
	}
}
