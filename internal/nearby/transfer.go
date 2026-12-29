package nearby

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/darkprince558/jend/internal/osutils"
)

type Offer struct {
	Sync             bool
	Name, From, Hash string
	Size             int64
	Clip             bool
}
type request struct {
	Offer
	ID, Sender string
	decision   chan bool
}
type ticket struct {
	Offer
	sender string
	until  time.Time
	auto   bool
}

func (o Offer) valid() bool {
	return (!o.Sync || o.Clip) && clean(o.Name, 200) && filepath.IsLocal(o.Name) && o.Name != "." && !strings.ContainsAny(o.Name, "/\\:") && !strings.HasSuffix(o.Name, ".") && clean(o.From, 60) && validID(o.Hash) && o.Size >= 0 && o.Size <= maxSize && (!o.Clip || o.Size <= 48000)
}
func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}
func (n *Node) checkPIN(value string) bool {
	if n.pin == "" {
		return true
	}
	if time.Now().Before(n.cooldown) {
		return false
	}
	if subtle.ConstantTimeCompare([]byte(n.pin), []byte(value)) != 1 {
		n.failures++
		if n.failures >= 5 {
			n.cooldown = time.Now().Add(time.Minute)
			n.failures = 0
		}
		return false
	}
	n.failures = 0
	return true
}
func (n *Node) peer(w http.ResponseWriter, r *http.Request) {
	if r.TLS == nil || len(r.TLS.PeerCertificates) != 1 {
		w.WriteHeader(403)
		return
	}
	id := digest(r.TLS.PeerCertificates[0].RawSubjectPublicKeyInfo)
	switch {
	case r.Method == "POST" && r.URL.Path == "/offer":
		var o Offer
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&o) != nil || !o.valid() {
			w.WriteHeader(400)
			return
		}
		n.mu.Lock()
		n.prune()
		if o.Sync && !n.allowed(id) {
			n.mu.Unlock()
			w.WriteHeader(403)
			return
		}
		if !n.checkPIN(r.Header.Get("X-Jend-Pin")) {
			n.mu.Unlock()
			w.WriteHeader(401)
			return
		}
		if len(n.pending)+len(n.tickets) >= 12 {
			n.mu.Unlock()
			w.WriteHeader(429)
			return
		}
		f, known := n.profile.Favorites[id]
		if known {
			o.From = f.Name
		}
		auto := known && f.Auto && !o.Clip
		if !auto && !o.Sync {
			q := &request{o, rand.Text(), id, make(chan bool, 1)}
			pinVersion := n.pinVersion
			n.pending[q.ID] = q
			n.mu.Unlock()
			var accepted bool
			select {
			case accepted = <-q.decision:
			case <-r.Context().Done():
			case <-time.After(90 * time.Second):
			}
			n.mu.Lock()
			delete(n.pending, q.ID)
			if !accepted || pinVersion != n.pinVersion {
				n.mu.Unlock()
				w.WriteHeader(403)
				return
			}
		}
		key := rand.Text()
		n.tickets[key] = ticket{o, id, time.Now().Add(time.Minute), auto}
		n.mu.Unlock()
		reply(w, key)
	case r.Method == "PUT" && strings.HasPrefix(r.URL.Path, "/drop/"):
		key := strings.TrimPrefix(r.URL.Path, "/drop/")
		n.mu.Lock()
		t, ok := n.tickets[key]
		if !ok || t.sender != id || time.Now().After(t.until) || t.auto && !n.profile.Favorites[id].Auto {
			n.mu.Unlock()
			w.WriteHeader(403)
			return
		}
		delete(n.tickets, key)
		n.mu.Unlock()
		if r.ContentLength != t.Size {
			w.WriteHeader(400)
			return
		}
		select {
		case n.slots <- struct{}{}:
			defer func() { <-n.slots }()
		default:
			w.WriteHeader(429)
			return
		}
		if t.Clip {
			b, err := io.ReadAll(io.LimitReader(r.Body, t.Size+1))
			if err != nil || int64(len(b)) != t.Size || digest(b) != t.Hash || !utf8.Valid(b) {
				w.WriteHeader(400)
				return
			}
			if t.Sync {
				if !n.acceptText(id, string(b)) {
					w.WriteHeader(409)
					return
				}
				reply(w, t.Hash)
				return
			}
			n.mu.Lock()
			n.clip = string(b)
			n.clipID = rand.Text()
			n.record("Text received", "Clipboard", t.From)
			n.mu.Unlock()
		} else {
			name := t.Name
			if osutils.IsDangerousExtension(name) {
				name += ".jend-quarantine"
			}
			file, err := osutils.BeginIncoming(n.inbox, name, t.Size, t.Hash, nil)
			if err != nil {
				w.WriteHeader(409)
				return
			}
			defer file.Abort()
			if _, err = io.Copy(file, io.LimitReader(r.Body, t.Size+1)); err != nil || file.Finish() != nil {
				w.WriteHeader(422)
				return
			}
			n.mu.Lock()
			n.record("Saved", file.Name(), t.From)
			n.mu.Unlock()
		}
		reply(w, t.Hash)
	default:
		http.NotFound(w, r)
	}
}

func (n *Node) deliver(ctx context.Context, id, addr, pin string, o Offer, body io.Reader) error {
	tr := &http.Transport{TLSClientConfig: n.clientTLS(id), DialContext: (&net.Dialer{Timeout: 5 * time.Second}).DialContext, TLSHandshakeTimeout: 6 * time.Second}
	defer tr.CloseIdleConnections()
	c := http.Client{Transport: tr, Timeout: 10 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	meta, err := json.Marshal(o)
	if err != nil {
		return err
	}
	url := "https://" + addr
	req, err := http.NewRequestWithContext(ctx, "POST", url+"/offer", bytes.NewReader(meta))
	if err != nil {
		return err
	}
	req.Header.Set("X-Jend-Pin", pin)
	res, err := c.Do(req)
	if err != nil {
		return errors.New("could not verify or reach device")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 401:
		return errors.New("PIN needed, incorrect or temporarily locked")
	case 403:
		return errors.New("declined or expired")
	case 200:
	default:
		return errors.New("receiver unavailable")
	}
	var key string
	if json.NewDecoder(io.LimitReader(res.Body, 512)).Decode(&key) != nil || len(key) != 26 || strings.ContainsAny(key, "/?.#%") {
		return errors.New("invalid transfer ticket")
	}
	if o.Size == 0 {
		body = http.NoBody
	}
	req, err = http.NewRequestWithContext(ctx, "PUT", url+"/drop/"+key, io.NopCloser(body))
	if err != nil {
		return err
	}
	if o.Size == 0 {
		req.Body = http.NoBody
	}
	req.ContentLength = o.Size
	res, err = c.Do(req)
	if err != nil {
		return errors.New("receipt missing, check the receiver before retrying")
	}
	defer res.Body.Close()
	var hash string
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 256)).Decode(&hash) != nil || hash != o.Hash {
		return errors.New("save unconfirmed, check receiver")
	}
	return nil
}
