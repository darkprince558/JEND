package nearby

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTest(t *testing.T, name string) *Node {
	t.Helper()
	n, err := Open(t.TempDir(), t.TempDir(), name, true)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(n.Close)
	return n
}
func serve(t *testing.T, n *Node) string {
	t.Helper()
	s := httptest.NewUnstartedServer(http.HandlerFunc(n.peer))
	s.TLS = n.serverTLS()
	s.StartTLS()
	t.Cleanup(s.Close)
	return s.Listener.Addr().String()
}
func favorite(t *testing.T, n, other *Node, addr string, auto bool) {
	t.Helper()
	if !n.observe(other.id, other.profile.Name, addr) || !n.change(change{Action: "favorite", ID: other.id}) || !n.change(change{Action: "auto", ID: other.id, Allow: auto}) {
		t.Fatal("favorite")
	}
}
func until(t *testing.T, f func() bool) {
	t.Helper()
	end := time.Now().Add(6 * time.Second)
	for !f() {
		if time.Now().After(end) {
			t.Fatal("condition timed out")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
func TestQueueReconnect(t *testing.T) {
	a, b := newTest(t, "Sender"), newTest(t, "Receiver")
	addr := serve(t, b)
	favorite(t, b, a, "127.0.0.1:10000", true)
	favorite(t, a, b, addr, false)
	delete(a.found, b.id)
	payload := "data that must be absent from the queue ciphertext"
	send := func(pin string, clip bool) error {
		return a.submit(context.Background(), b.id, pin, "x.txt", int64(len(payload)), strings.NewReader(payload), clip, true)
	}
	if send("", true) == nil || send("123456", false) == nil {
		t.Fatal("queued clip or PIN")
	}
	if err := send("", false); err != nil {
		t.Fatal(err)
	}
	for id := range a.queue {
		raw, e := os.ReadFile(a.path(id) + ".age")
		if e != nil || bytes.Contains(raw, []byte(payload)) {
			t.Fatal("missing encrypted job")
		}
	}
	a.Close()
	again, err := Open(a.home, a.inbox, "", true)
	if err != nil {
		t.Fatal(err)
	}
	defer again.Close()
	if a.id != again.id || len(again.queue) != 1 || !again.observe(b.id, "spoof", addr) {
		t.Fatal("restore")
	}
	again.tick(context.Background())
	until(t, func() bool { again.mu.Lock(); defer again.mu.Unlock(); return len(again.queue) == 0 })
	data, e := os.ReadFile(filepath.Join(b.inbox, "x.txt"))
	if e != nil || string(data) != payload {
		t.Fatal("delivery")
	}
	again.tick(context.Background())
	if ls, _ := os.ReadDir(b.inbox); len(ls) != 1 {
		t.Fatal("repeated delivery")
	}
}
func TestPINAndTrust(t *testing.T) {
	a, b, c := newTest(t, "One"), newTest(t, "Two"), newTest(t, "Two")
	addr := serve(t, b)
	fake := serve(t, c)
	favorite(t, b, a, "127.0.0.1:1234", true)
	favorite(t, a, b, addr, false)
	if a.observe(b.id, "Other", "192.168.1.3:1234") {
		t.Fatal("escaped loopback")
	}
	if b.change(change{Action: "pin", Pin: "1"}) || !b.change(change{Action: "pin", Pin: "876543"}) {
		t.Fatal("pin")
	}
	send := func(pin string) error {
		return a.submit(context.Background(), b.id, pin, "safe.sh", 0, bytes.NewReader(nil), false, false)
	}
	if send("123456") == nil {
		t.Fatal("accepted wrong pin")
	}
	a.observe(b.id, "Two", fake)
	if err := send("876543"); err == nil || !strings.Contains(err.Error(), "verify") {
		t.Fatal(err)
	}
	a.observe(b.id, "Two", addr)
	if err := send("876543"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(b.inbox, "safe.sh.jend-quarantine")); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		if send("123456") == nil {
			t.Fatal("wrong pin")
		}
	}
	if send("876543") == nil {
		t.Fatal("throttle")
	}
	if b.change(change{Action: "auto", ID: c.id, Allow: true}) {
		t.Fatal("auto accepted stranger")
	}
}
func TestDeskIsolation(t *testing.T) {
	n := newTest(t, "Owner")
	desk := n.desk("127.0.0.1:8877")
	for _, row := range []struct {
		origin, token string
		status        int
	}{{"http://127.0.0.1:8877", n.token, 200}, {"https://elsewhere.invalid", n.token, 403}, {"http://127.0.0.1:8877", "", 403}} {
		r := httptest.NewRequest("POST", "http://127.0.0.1:8877/state", nil)
		r.Header.Set("Origin", row.origin)
		r.Header.Set("Authorization", "Bearer "+row.token)
		w := httptest.NewRecorder()
		desk.ServeHTTP(w, r)
		if w.Code != row.status || strings.Contains(w.Body.String(), n.profile.Storage) {
			t.Fatal(w.Code)
		}
	}
}
func TestReplayAndIntegrity(t *testing.T) {
	a, b := newTest(t, "Sender"), newTest(t, "Receiver")
	favorite(t, b, a, "127.0.0.1:1234", true)
	addr := serve(t, b)
	bad := Offer{false, "file", "Sender", digest([]byte("bbb")), 3, false}
	if a.deliver(context.Background(), b.id, addr, "", bad, strings.NewReader("aaa")) == nil {
		t.Fatal("corruption accepted")
	}
	if ls, _ := os.ReadDir(b.inbox); len(ls) != 0 {
		t.Fatal("partial left")
	}
	for _, name := range []string{"../foo", "a/b", "bad\r.exe", "evil.exe ", "a:b", "..", "\u202eabc"} {
		bad.Name = name
		if bad.valid() {
			t.Fatal(name)
		}
	}
	conn, err := tls.Dial("tcp", addr, a.clientTLS(b.id))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	b.tickets["used"] = ticket{Offer: Offer{false, "file", "Sender", digest(nil), 0, false}, sender: a.id, until: time.Now().Add(time.Minute)}
	for _, want := range []int{200, 403} {
		req := httptest.NewRequest("PUT", "/drop/used", http.NoBody)
		tlsState := conn.ConnectionState()
		tlsState.PeerCertificates = []*x509.Certificate{a.cert.Leaf}
		req.TLS = &tlsState
		req.ContentLength = 0
		w := httptest.NewRecorder()
		b.peer(w, req)
		if w.Code != want {
			t.Fatal(w.Code)
		}
	}
}
func TestDiscardAndExpire(t *testing.T) {
	a, b := newTest(t, "A"), newTest(t, "B")
	favorite(t, a, b, "127.0.0.1:1234", false)
	delete(a.found, b.id)
	for _, action := range []string{"expire", "cancel", "forget"} {
		if err := a.submit(context.Background(), b.id, "", "file", 1, io.LimitReader(strings.NewReader("A"), 1), false, true); err != nil {
			t.Fatal(err)
		}
		for k, j := range a.queue {
			switch action {
			case "expire":
				j.Expires = 0
				a.queue[k] = j
				a.tick(context.Background())
			case "cancel":
				a.change(change{Action: "cancel", ID: k})
			case "forget":
				a.change(change{Action: "forget", ID: b.id})
			}
			if _, e := os.Stat(a.path(k) + ".age"); !os.IsNotExist(e) {
				t.Fatal("job not removed")
			}
		}
	}
}

func TestTemporaryClipboard(t *testing.T) {
	a, b := newTest(t, "A"), newTest(t, "B")
	addrA, addrB := serve(t, a), serve(t, b)
	favorite(t, a, b, addrB, true)
	favorite(t, b, a, addrA, true)
	// Fake clipboards. Never read the test runner's system clipboard.
	left, right := "prior A", "prior B"
	if err := a.enableClip(b.id, func() (string, error) { return left, nil }, func(s string) error { left = s; return nil }); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if err := a.syncOnce(ctx, b.id); err != nil || right != "prior B" {
		t.Fatal("preexisting clipboard")
	}
	left = "first"
	if a.syncOnce(ctx, b.id) == nil {
		t.Fatal("one sided grant accepted")
	}
	if err := b.enableClip(a.id, func() (string, error) { return right, nil }, func(s string) error { right = s; return nil }); err != nil {
		t.Fatal(err)
	}
	left = "hello"
	if err := a.syncOnce(ctx, b.id); err != nil || right != "hello" {
		t.Fatal("a-b", err)
	}
	right = "東京"
	if err := b.syncOnce(ctx, a.id); err != nil || left != "東京" {
		t.Fatal("b-a", err)
	}
	if len(a.queue)+len(a.history)+len(b.queue)+len(b.history) > 0 || a.clip != "" || b.clip != "" {
		t.Fatal("text retained")
	}
	b.change(change{Action: "forget", ID: a.id})
	left = "after revoke"
	if a.syncOnce(ctx, b.id) == nil || right != "東京" {
		t.Fatal("revocation")
	}
	a.syncClip.until = time.Now().Add(-time.Second)
	if a.syncOnce(ctx, b.id) == nil {
		t.Fatal("expiry")
	}
}
