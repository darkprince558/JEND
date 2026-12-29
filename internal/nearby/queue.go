package nearby

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"filippo.io/age"
)

// Each job is attempted once after rediscovery. Mark it before sending so
// losing a receipt or crashing never silently delivers a duplicate.
type job struct {
	ID, Target string
	File       Offer
	Expires    int64
	Tried      bool
}

func (n *Node) path(id string) string { return filepath.Join(n.home, "drop-"+id) }
func (n *Node) remove(id string) {
	delete(n.queue, id)
	_ = os.Remove(n.path(id) + ".json")
	_ = os.Remove(n.path(id) + ".age")
}
func (n *Node) restore() error {
	entries, err := os.ReadDir(n.home)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, "drop-") || !strings.HasSuffix(name, ".json") {
			continue
		}
		raw, e := os.ReadFile(filepath.Join(n.home, name))
		var j job
		if e != nil || json.Unmarshal(raw, &j) != nil || name != "drop-"+j.ID+".json" || len(j.ID) != 26 || !j.File.valid() || j.File.Clip {
			return errors.New("invalid queue entry")
		}
		if _, ok := n.profile.Favorites[j.Target]; !ok || j.Expires <= time.Now().Unix() {
			n.remove(j.ID)
			continue
		}
		n.queue[j.ID] = j
	}
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, "drop-") && strings.HasSuffix(name, ".age") {
			id := strings.TrimSuffix(strings.TrimPrefix(name, "drop-"), ".age")
			if len(id) == 26 {
				if _, exists := n.queue[id]; !exists {
					_ = os.Remove(n.path(id) + ".age")
				}
			}
		}
	}
	return nil
}
func (n *Node) submit(ctx context.Context, id, pin, name string, size int64, r io.Reader, clip, queue bool) error {
	n.mu.Lock()
	n.prune()
	d := n.device(id)
	addr := n.found[id].addr
	sender := n.profile.Name
	n.mu.Unlock()
	o := Offer{Name: name, Size: size, From: sender, Hash: strings.Repeat("0", 64), Clip: clip}
	if !o.valid() || !validID(id) || (!d.Online && (!d.Favorite || !queue || clip || pin != "")) {
		return errors.New("check device, file name and size. Offline delivery requires a favorite and no PIN or clipboard")
	}
	if clip {
		b, err := io.ReadAll(io.LimitReader(r, size+1))
		if err != nil || int64(len(b)) != size {
			return errors.New("incomplete clipboard")
		}
		o.Hash = digest(b)
		return n.deliver(ctx, id, addr, pin, o, strings.NewReader(string(b)))
	}
	jid := rand.Text()
	path := n.path(jid) + ".age"
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	keep := false
	defer func() {
		if !keep {
			_ = os.Remove(path)
		}
	}()
	h := sha256.New()
	encrypted, err := age.Encrypt(f, n.box.Recipient())
	if err != nil {
		_ = f.Close()
		return err
	}
	copied, e := io.Copy(io.MultiWriter(encrypted, h), io.LimitReader(r, size+1))
	finish := encrypted.Close()
	if closeErr := f.Close(); e != nil || finish != nil || closeErr != nil || copied != size {
		return errors.New("could not stage file")
	}
	o.Hash = hex.EncodeToString(h.Sum(nil))
	j := job{jid, id, o, time.Now().Add(24 * time.Hour).Unix(), false}
	if d.Online {
		err := n.ship(ctx, j, addr, pin)
		n.mu.Lock()
		if err == nil {
			n.record("Delivered", name, d.Name)
		} else {
			n.record("Unconfirmed", name, d.Name)
		}
		n.mu.Unlock()
		return err
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	var total int64
	for _, x := range n.queue {
		total += x.File.Size
	}
	if _, ok := n.profile.Favorites[id]; !ok || len(n.queue) >= 32 || total+size > 2<<30 {
		return errors.New("favorite removed or queue full")
	}
	if err = save(n.path(jid)+".json", j); err != nil {
		return err
	}
	n.queue[jid] = j
	keep = true
	n.record("Queued", name, d.Name)
	return nil
}
func (n *Node) ship(ctx context.Context, j job, addr, pin string) error {
	f, err := os.Open(n.path(j.ID) + ".age")
	if err != nil {
		return err
	}
	defer f.Close()
	plain, err := age.Decrypt(f, n.box)
	if err != nil {
		return err
	}
	return n.deliver(ctx, j.Target, addr, pin, j.File, plain)
}
func (n *Node) tick(ctx context.Context) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.prune()
	for id, j := range n.queue {
		if n.active[id] != nil {
			continue
		}
		if j.Expires <= time.Now().Unix() {
			n.remove(id)
			n.record("Expired", j.File.Name, n.device(j.Target).Name)
			continue
		}
		peer, ok := n.found[j.Target]
		if j.Tried || !ok || len(n.active) >= 2 {
			continue
		}
		j.Tried = true
		if save(n.path(id)+".json", j) != nil {
			continue
		}
		n.queue[id] = j
		transfer, cancel := context.WithCancel(ctx)
		n.active[id] = cancel
		n.work.Add(1)
		go func() {
			defer n.work.Done()
			defer cancel()
			err := n.ship(transfer, j, peer.addr, "")
			n.mu.Lock()
			defer n.mu.Unlock()
			delete(n.active, id)
			if _, exists := n.queue[id]; !exists {
				return
			}
			name := n.device(j.Target).Name
			if err != nil {
				n.record("Check recipient before retry", j.File.Name, name)
				return
			}
			n.remove(id)
			n.record("Delivered", j.File.Name, name)
		}()
	}
}
