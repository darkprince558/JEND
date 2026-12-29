package nearby

import (
	"context"
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/darkprince558/jend/internal/web"
)

type change struct {
	Action, ID, Name, Address, Pin string
	Allow                          bool
}

var pinRE = regexp.MustCompile("^[0-9]{6,12}$")

func (n *Node) change(c change) bool {
	if c.Action == "add" {
		return n.observe(c.ID, c.Name, c.Address)
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	switch c.Action {
	case "pin":
		if c.Pin != "" && !pinRE.MatchString(c.Pin) {
			return false
		}
		n.syncClip = nil
		n.pinVersion++
		n.pin = c.Pin
		n.failures = 0
		n.cooldown = time.Time{}
		n.tickets = map[string]ticket{}
		for _, q := range n.pending {
			select {
			case q.decision <- false:
			default:
			}
		}
	case "clear":
		n.history = nil
	case "dismiss":
		if n.clipID == c.ID {
			n.clip = ""
			n.clipID = ""
		}
	case "answer":
		q, ok := n.pending[c.ID]
		if !ok {
			return false
		}
		select {
		case q.decision <- c.Allow:
		default:
			return false
		}
	case "cancel", "retry":
		j, ok := n.queue[c.ID]
		if !ok {
			return false
		}
		if c.Action == "cancel" {
			if stop := n.active[c.ID]; stop != nil {
				stop()
			}
			n.remove(c.ID)
		} else {
			if n.active[c.ID] != nil {
				return false
			}
			j.Tried = false
			if save(n.path(c.ID)+".json", j) != nil {
				return false
			}
			n.queue[c.ID] = j
		}
	case "favorite", "forget", "auto":
		f, known := n.profile.Favorites[c.ID]
		next := n.profile
		next.Favorites = make(map[string]Favorite)
		for k, v := range n.profile.Favorites {
			next.Favorites[k] = v
		}
		if c.Action == "favorite" {
			d := n.device(c.ID)
			if !d.Online || known {
				return false
			}
			next.Favorites[c.ID] = Favorite{Name: d.Name}
		} else if !known {
			return false
		} else if c.Action == "auto" {
			f.Auto = c.Allow
			next.Favorites[c.ID] = f
		} else {
			delete(next.Favorites, c.ID)
		}
		if save(filepath.Join(n.home, "profile.json"), next) != nil {
			return false
		}
		// Name and key remain immutable while this profile is running.
		n.profile.Favorites = next.Favorites
		if c.Action == "forget" {
			if n.syncClip != nil && n.syncClip.peer == c.ID {
				n.syncClip = nil
			}
			for id, j := range n.queue {
				if j.Target == c.ID {
					if stop := n.active[id]; stop != nil {
						stop()
					}
					n.remove(id)
				}
			}
		}
	default:
		return false
	}
	return true
}
func (n *Node) state(w http.ResponseWriter) {
	n.mu.Lock()
	n.prune()
	devices := []Device{}
	pending := []request{}
	jobs := []job{}
	for id := range n.found {
		devices = append(devices, n.device(id))
	}
	for id := range n.profile.Favorites {
		if _, ok := n.found[id]; !ok {
			devices = append(devices, n.device(id))
		}
	}
	for _, q := range n.pending {
		pending = append(pending, *q)
	}
	for _, j := range n.queue {
		jobs = append(jobs, j)
	}
	data := map[string]any{"name": n.profile.Name, "id": n.id, "devices": devices, "pending": pending, "queue": jobs, "history": n.history, "clip": n.clip, "clipID": n.clipID, "pin": n.pin != "", "notice": n.notice, "inbox": n.inbox, "local": n.local}
	n.mu.Unlock()
	reply(w, data)
}
func (n *Node) desk(addr string) http.Handler {
	files, _ := fs.Sub(web.Content, "dist")
	static := http.FileServer(http.FS(files))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:")
		if r.Host != addr {
			http.NotFound(w, r)
			return
		}
		if r.Method == "GET" && (r.URL.Path == "/nearby" || r.URL.Path == "/logo-arrow.png" || strings.HasPrefix(r.URL.Path, "/assets/")) {
			if r.URL.Path == "/nearby" {
				r.URL.Path = "/"
			}
			static.ServeHTTP(w, r)
			return
		}
		if r.Method != "POST" || r.Header.Get("Origin") != "http://"+addr || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+n.token)) != 1 {
			w.WriteHeader(403)
			return
		}
		switch r.URL.Path {
		case "/state":
			n.state(w)
		case "/change":
			var c change
			if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&c) != nil || !n.change(c) {
				http.Error(w, "Could not apply change. Refresh or check the device details.", 400)
				return
			}
			reply(w, true)
		case "/send":
			name, err := url.PathUnescape(r.Header.Get("X-Jend-Name"))
			pin := r.Header.Get("X-Jend-Pin")
			if err != nil || pin != "" && !pinRE.MatchString(pin) {
				http.Error(w, "Check name or PIN (6–12 digits).", 400)
				return
			}
			id := r.Header.Get("X-Jend-To")
			select {
			case n.slots <- struct{}{}:
				defer func() { <-n.slots }()
			default:
				http.Error(w, "Busy. Try again shortly.", http.StatusTooManyRequests)
				return
			}
			err = n.submit(r.Context(), id, pin, name, r.ContentLength, r.Body, r.Header.Get("X-Jend-Clip") == "1", r.Header.Get("X-Jend-Queue") == "1")
			if err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			reply(w, true)
		default:
			http.NotFound(w, r)
		}
	})
}

type Options struct {
	SyncWith                string
	Home, Inbox, Name, Bind string
	Local                   bool
	Out                     io.Writer
}

func Run(ctx context.Context, o Options) error {
	n, err := Open(o.Home, o.Inbox, o.Name, o.Local)
	if err != nil {
		return err
	}
	defer n.Close()
	addr := o.Bind
	if addr == "" {
		addr = "0.0.0.0:0"
		if o.Local {
			addr = "127.0.0.1:0"
		}
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil || net.ParseIP(host) == nil || net.ParseIP(host).IsLoopback() != o.Local {
		return errors.New("specify an IP:port matching the selected network")
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer ln.Close()
	ui, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer ui.Close()
	peer := &http.Server{Handler: http.HandlerFunc(n.peer), ReadHeaderTimeout: 6 * time.Second, ReadTimeout: 10 * time.Minute, IdleTimeout: 15 * time.Second, MaxHeaderBytes: 8192}
	desk := &http.Server{Handler: n.desk(ui.Addr().String()), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 20 * time.Second}
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	done := make(chan error, 2)
	go func() { done <- peer.Serve(tls.NewListener(ln, n.serverTLS())) }()
	go func() { done <- desk.Serve(ui) }()
	defer peer.Close()
	defer desk.Close()
	n.work.Add(1)
	go func() { defer n.work.Done(); n.discover(ctx, ln.Addr().(*net.TCPAddr).Port) }()
	fmt.Fprintf(o.Out, "Device: %s\nFingerprint: %s\nPeer: %s\nInbox: %s\nPrivate dashboard (open on this computer only):\nhttp://%s/nearby#%s\n", n.profile.Name, n.id, ln.Addr(), n.inbox, ui.Addr(), n.token)
	if o.SyncWith != "" {
		if err = n.startClipboard(ctx, o.SyncWith, o.Out); err != nil {
			return err
		}
	}
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case err := <-done:
			return err
		case <-tick.C:
			n.tick(ctx)
		}
	}
}
