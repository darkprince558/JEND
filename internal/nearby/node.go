// Package nearby implements the opt-in LAN inbox. Discovery is a hint.
// TLS proves possession of a device key. Users verify its fingerprint before
// saving a favorite or granting unattended receipt.
package nearby

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"filippo.io/age"
	"github.com/darkprince558/jend/internal/discovery"
	"github.com/gofrs/flock"
)

const service = "_jend-desk._tcp"
const maxSize = 512 << 20

type Favorite struct {
	Name string
	Auto bool
}
type identity struct {
	Key       []byte
	Storage   string
	Name      string
	Favorites map[string]Favorite
}
type Device struct {
	ID, Name               string
	Online, Favorite, Auto bool
}
type sighting struct {
	name, addr string
	seen       time.Time
}
type Event struct {
	When                 int64
	Action, Name, Device string
}
type Node struct {
	syncClip               *clipGrant
	work                   sync.WaitGroup
	pinVersion             uint64
	mu                     sync.Mutex
	home, inbox, id, token string
	local                  bool
	lock                   *flock.Flock
	profile                identity
	cert                   tls.Certificate
	box                    *age.X25519Identity
	found                  map[string]sighting
	pending                map[string]*request
	tickets                map[string]ticket
	queue                  map[string]job
	active                 map[string]context.CancelFunc
	history                []Event
	clip, clipID           string
	pin                    string
	failures               int
	cooldown               time.Time
	notice                 string
	slots                  chan struct{}
}

func clean(s string, n int) bool {
	return len(s) > 0 && len(s) <= n && utf8.ValidString(s) && strings.TrimSpace(s) == s && strings.IndexFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) }) < 0
}
func digest(b []byte) string { sum := sha256.Sum256(b); return hex.EncodeToString(sum[:]) }
func validID(id string) bool { _, err := hex.DecodeString(id); return len(id) == 64 && err == nil }
func save(path string, v any) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".new-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = json.NewEncoder(f).Encode(v); err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
func Open(home, inbox, name string, local bool) (*Node, error) {
	if name != "" && !clean(name, 60) {
		return nil, errors.New("choose a short device name without control characters")
	}
	for _, path := range []string{home, inbox} {
		if err := os.MkdirAll(path, 0700); err != nil {
			return nil, err
		}
	}
	n := &Node{home: home, inbox: inbox, local: local, token: rand.Text() + rand.Text(), lock: flock.New(filepath.Join(home, "lock")), found: map[string]sighting{}, pending: map[string]*request{}, tickets: map[string]ticket{}, queue: map[string]job{}, active: map[string]context.CancelFunc{}, slots: make(chan struct{}, 4)}
	ok, err := n.lock.TryLock()
	if err != nil || !ok {
		return nil, errors.New("profile already open or unavailable")
	}
	ready := false
	defer func() {
		if !ready {
			n.Close()
		}
	}()
	path := filepath.Join(home, "profile.json")
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		_, key, e := ed25519.GenerateKey(rand.Reader)
		if e != nil {
			return nil, e
		}
		box, e := age.GenerateX25519Identity()
		if e != nil {
			return nil, e
		}
		n.profile = identity{Key: key, Storage: box.String(), Name: "JEND " + rand.Text()[:5], Favorites: map[string]Favorite{}}
	} else if err != nil || json.Unmarshal(raw, &n.profile) != nil || len(n.profile.Key) != ed25519.PrivateKeySize || n.profile.Favorites == nil {
		return nil, errors.New("cannot load device profile")
	}
	if name != "" {
		n.profile.Name = name
	}
	if n.box, err = age.ParseX25519Identity(n.profile.Storage); err != nil {
		return nil, err
	}
	key := ed25519.PrivateKey(n.profile.Key)
	template := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().AddDate(1, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature}
	der, err := x509.CreateCertificate(rand.Reader, template, template, key.Public(), key)
	if err != nil {
		return nil, err
	}
	n.cert = tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, err
	}
	n.cert.Leaf = leaf
	n.id = digest(leaf.RawSubjectPublicKeyInfo)
	if err = save(path, n.profile); err != nil {
		return nil, err
	}
	if err = n.restore(); err != nil {
		return nil, err
	}
	ready = true
	return n, nil
}
func (n *Node) Close() { n.work.Wait(); _ = n.lock.Unlock() }
func (n *Node) serverTLS() *tls.Config {
	return &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{n.cert}, ClientAuth: tls.RequireAnyClientCert}
}
func (n *Node) clientTLS(id string) *tls.Config {
	// A LAN identity is a pinned SPKI, never a DNS name or public CA.
	return &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{n.cert}, InsecureSkipVerify: true, VerifyConnection: func(s tls.ConnectionState) error {
		if len(s.PeerCertificates) != 1 || digest(s.PeerCertificates[0].RawSubjectPublicKeyInfo) != id {
			return errors.New("device fingerprint changed")
		}
		return nil
	}}
}
func (n *Node) record(action, name, device string) {
	n.history = append([]Event{{time.Now().UnixMilli(), action, name, device}}, n.history...)
	if len(n.history) > 40 {
		n.history = n.history[:40]
	}
}
func (n *Node) observe(id, name, addr string) bool {
	a, err := netip.ParseAddrPort(addr)
	if err != nil || !validID(id) || id == n.id || !clean(name, 60) || a.Port() == 0 {
		return false
	}
	ip := a.Addr().Unmap()
	private := ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || netip.MustParsePrefix("100.64.0.0/10").Contains(ip)
	if n.local != ip.IsLoopback() || !private {
		return false
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if _, known := n.found[id]; !known && len(n.found) >= 256 {
		return false
	}
	n.found[id] = sighting{name, addr, time.Now()}
	return true
}
func (n *Node) discover(ctx context.Context, port int) {
	if n.local {
		return
	}
	p := discovery.NewMDNSProvider()
	if p == nil {
		return
	}
	stop, err := p.Advertise("JEND-"+n.id[:12], service, "local.", port, []string{n.id, n.profile.Name})
	if err != nil {
		n.mu.Lock()
		n.notice = "Could not advertise this device. Check local network permissions."
		n.mu.Unlock()
	} else {
		defer stop()
	}
	for ctx.Err() == nil {
		sub, cancel := context.WithTimeout(ctx, 8*time.Second)
		ch := make(chan *discovery.MDNSServiceEntry, 8)
		if p.Browse(sub, service, "local.", ch) == nil {
		loop:
			for {
				select {
				case <-sub.Done():
					break loop
				case e, ok := <-ch:
					if !ok {
						break loop
					}
					if len(e.Text) != 2 {
						continue
					}
					for _, ip := range append(e.AddrIPv4, e.AddrIPv6...) {
						if n.observe(e.Text[0], e.Text[1], net.JoinHostPort(ip.String(), strconv.Itoa(e.Port))) {
							break
						}
					}
				}
			}
		}
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}
func (n *Node) prune() {
	for k, v := range n.found {
		if time.Since(v.seen) > 35*time.Second {
			delete(n.found, k)
		}
	}
	for k, v := range n.tickets {
		if time.Now().After(v.until) {
			delete(n.tickets, k)
		}
	}
}
func (n *Node) device(id string) Device {
	seen, online := n.found[id]
	f, known := n.profile.Favorites[id]
	name := seen.name
	if known {
		name = f.Name
	}
	return Device{id, name, online, known, f.Auto}
}
