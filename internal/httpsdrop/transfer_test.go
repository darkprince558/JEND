package httpsdrop

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestOriginsAndPrivateLink(t *testing.T) {
	for _, origin := range []string{"https://example.com", "http://localhost.example", "http://user@127.0.0.1", "http://127.0.0.1/path", "https://localhost?x", "ftp://localhost"} {
		if _, err := New(origin); err == nil {
			t.Errorf("accepted %q", origin)
		}
	}
	c, err := New("")
	if err != nil {
		t.Fatal(err)
	}
	fragment := "/receive#drop=" + encoding.EncodeToString(random(16)) + "." + encoding.EncodeToString(random(32))
	for _, origin := range []string{production, "https://jend.app"} {
		if _, err = c.parse(origin + fragment); err != nil {
			t.Fatal(err)
		}
	}
	for _, link := range []string{"https://example.com" + fragment, "http://jend.app" + fragment, production + fragment + "=", production + fragment + "?x=1", production + strings.Replace(fragment, "#", "?", 1)} {
		if _, err = c.parse(link); err == nil {
			t.Error("accepted invalid link")
		}
	}
}

func TestRelayExchange(t *testing.T) {
	payload := bytes.Repeat([]byte("private data"), chunkSize/12+1)
	chunks := map[int]string{}
	var receipt string
	var wire bytes.Buffer
	var key string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		wire.Write(body)
		if r.Method != "POST" || r.RequestURI != "/api/drop" || r.Header.Get("Content-Type") != "application/json" ||
			bytes.Contains(body, []byte("private")) {
			t.Error("unexpected request or plaintext leaked")
		}
		var req struct {
			Op, Body, Receipt string
			Index             int
		}
		if err := json.Unmarshal(body, &req); err != nil {
			t.Error(err)
			return
		}
		res := fields{}
		switch req.Op {
		case "put":
			chunks[req.Index] = req.Body
		case "claim":
			res = fields{"body": chunks[0], "size": len(payload)}
		case "get":
			res = fields{"body": chunks[req.Index]}
		case "ack":
			receipt = req.Receipt
		case "status":
			res = fields{"state": "received", "receipt": receipt}
		case "create", "seal":
		default:
			t.Errorf("unexpected %q", req.Op)
		}
		if err := json.NewEncoder(w).Encode(res); err != nil {
			t.Error(err)
			return
		}
	}))
	defer srv.Close()
	c, err := New(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	err = c.Send(ctx, "private.txt", false, payload, func(link string) error {
		_, key, _ = strings.Cut(link, "#drop=")
		_, key, _ = strings.Cut(key, ".")
		return c.Receive(ctx, link, func(name string, b []byte) error {
			if name != "private.txt" || !bytes.Equal(b, payload) {
				t.Error("incorrect file")
			}
			return nil
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	srv.Close()
	if key == "" || bytes.Contains(wire.Bytes(), []byte(key)) {
		t.Error("private key missing or leaked")
	}
}

func TestUnverifiedDelivery(t *testing.T) {
	var cancelled atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Op string }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		switch req.Op {
		case "status":
			if _, err := io.WriteString(w, `{"state":"received","receipt":"bogus"}`); err != nil {
				t.Error(err)
				return
			}
			return
		case "cancel":
			cancelled.Store(true)
		}
		if _, err := io.WriteString(w, "{}"); err != nil {
			t.Error(err)
			return
		}
	}))
	defer srv.Close()
	c, err := New(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	err = c.Send(context.Background(), "x", false, nil, func(string) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "receipt") || !cancelled.Load() {
		t.Error("missing receipt verification or cleanup")
	}
}

func TestNoAckAfterFailedSaveOrCorruption(t *testing.T) {
	key := random(32)
	p, err := newParcel(encoding.EncodeToString(random(16)), key)
	if err != nil {
		t.Fatal(err)
	}
	data := []byte("abc")
	for _, mode := range []string{"bad hash", "wrong index", "disk full"} {
		t.Run(mode, func(t *testing.T) {
			m := metadata{Name: "x", Kind: "file", Size: len(data), Hash: digest(data)}
			if mode == "bad hash" {
				m.Hash = digest(nil)
			}
			header, _ := json.Marshal(m)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var req struct{ Op string }
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					t.Error(err)
					return
				}
				switch req.Op {
				case "claim":
					if err := json.NewEncoder(w).Encode(fields{"body": p.encrypt(0, header), "size": len(data)}); err != nil {
						t.Error(err)
						return
					}
				case "get":
					i := 1
					if mode == "wrong index" {
						i = 2
					}
					if err := json.NewEncoder(w).Encode(fields{"body": p.encrypt(i, data)}); err != nil {
						t.Error(err)
						return
					}
				default:
					t.Error("unexpected operation")
				}
			}))
			defer srv.Close()
			c, err := New(srv.URL)
			if err != nil {
				t.Fatal(err)
			}
			saved := false
			err = c.Receive(context.Background(), srv.URL+"/receive#drop="+p.id+"."+encoding.EncodeToString(key), func(string, []byte) error {
				saved = true
				return errors.New("disk full")
			})
			if err == nil || saved != (mode == "disk full") {
				t.Fatal("failed verification or save handling")
			}
		})
	}
}

func TestRejectRedirect(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/drop" {
			t.Error("redirect followed")
		}
		http.Redirect(w, r, "/elsewhere", http.StatusTemporaryRedirect)
	}))
	defer srv.Close()
	c, err := New(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = c.post(context.Background(), "status", "id", fields{"owner": "private"}); err == nil || strings.Contains(err.Error(), "private") {
		t.Error("unsafe redirect")
	}
}
