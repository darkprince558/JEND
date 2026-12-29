package nearby

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/atotto/clipboard"
)

// A temporary local grant, separate from file auto-save. The user selects
// one previously verified key on each end. Never persist, log or queue text.
type clipGrant struct {
	peer, previous string
	until          time.Time
	read           func() (string, error)
	write          func(string) error
}

func (n *Node) enableClip(peer string, read func() (string, error), write func(string) error) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if _, known := n.profile.Favorites[peer]; !known || !validID(peer) || n.pin != "" {
		return errors.New("match both device fingerprints and add each other as favorites first")
	}
	initial, e := read()
	if e != nil {
		return errors.New("clipboard unavailable")
	}
	n.syncClip = &clipGrant{peer, digest([]byte(initial)), time.Now().Add(2 * time.Minute), read, write}
	return nil
}
func (n *Node) allowed(peer string) bool {
	_, known := n.profile.Favorites[peer]
	return known && n.pin == "" && n.syncClip != nil && n.syncClip.peer == peer && time.Now().Before(n.syncClip.until)
}
func (n *Node) acceptText(peer, text string) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if !n.allowed(peer) || len(text) == 0 || len(text) > 48000 || !utf8.ValidString(text) || strings.ContainsRune(text, 0) {
		return false
	}
	g := n.syncClip
	current, err := g.read()
	// Don't overwrite a concurrent local copy before it has been observed.
	if err != nil || digest([]byte(current)) != g.previous || g.write(text) != nil {
		return false
	}
	g.previous = digest([]byte(text))
	return true
}
func (n *Node) syncOnce(ctx context.Context, peer string) error {
	n.mu.Lock()
	n.prune()
	if !n.allowed(peer) {
		n.mu.Unlock()
		return context.Canceled
	}
	g := n.syncClip
	text, err := g.read()
	if err != nil {
		n.mu.Unlock()
		return err
	}
	hash := digest([]byte(text))
	if hash == g.previous {
		n.mu.Unlock()
		return nil
	}
	g.previous = hash
	addr := n.found[peer].addr
	o := Offer{Name: "Clipboard.txt", Size: int64(len(text)), Hash: hash, From: n.profile.Name, Clip: true, Sync: true}
	n.mu.Unlock()
	if text == "" || !o.valid() || strings.ContainsRune(text, 0) || !utf8.ValidString(text) {
		return nil
	}
	if addr == "" {
		return errors.New("device offline")
	}
	return n.deliver(ctx, peer, addr, "", o, strings.NewReader(text))
}
func (n *Node) startClipboard(ctx context.Context, id string, out io.Writer) error {
	if err := n.enableClip(id, clipboard.ReadAll, clipboard.WriteAll); err != nil {
		return err
	}
	fmt.Fprintln(out, "Clipboard sync active for two minutes. New copied text can include passwords. Ctrl+C stops sharing.")
	n.work.Add(1)
	go func() {
		defer n.work.Done()
		defer func() { n.mu.Lock(); n.syncClip = nil; n.mu.Unlock(); fmt.Fprintln(out, "Clipboard sync stopped.") }()
		run, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			select {
			case <-run.Done():
				return
			case <-tick.C:
				attempt, stop := context.WithTimeout(run, 5*time.Second)
				err := n.syncOnce(attempt, id)
				stop()
				if err != nil {
					fmt.Fprintln(out, "Clipboard unavailable, revoked or not confirmed. No automatic retries.")
					return
				}
			}
		}
	}()
	return nil
}
