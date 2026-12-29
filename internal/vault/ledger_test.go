//go:build !windows

package vault

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestOfflineLedger(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "owner")
	l, e := OpenLedger(dir, Checkpoint{})
	if e != nil {
		t.Fatal(e)
	}
	if _, e = OpenLedger(dir, Checkpoint{}); !errors.Is(e, ErrDenied) {
		t.Fatal("opened twice")
	}
	one, e := l.Append(Checkpoint{}, bytes.Repeat([]byte{8}, 64))
	if e != nil {
		t.Fatal(e)
	}
	var old, now bytes.Buffer
	if e = l.Snapshot(&old); e != nil {
		t.Fatal(e)
	}
	var wg sync.WaitGroup
	results := make(chan Checkpoint, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			h, e := l.Append(one, bytes.Repeat([]byte{4}, 64))
			if e == nil {
				results <- h
			} else if !errors.Is(e, ErrConflict) {
				t.Error(e)
			}
		}()
	}
	wg.Wait()
	close(results)
	if len(results) != 1 {
		t.Fatal("concurrent overwrite")
	}
	two := <-results
	if e = l.Snapshot(&now); e != nil {
		t.Fatal(e)
	}
	l.Close()
	if _, e = l.Append(two, make([]byte, 32)); !errors.Is(e, ErrDenied) {
		t.Fatal("closed ledger writable")
	}
	if _, e = OpenLedger(dir, one); !errors.Is(e, ErrConflict) {
		t.Fatal("stale checkpoint")
	}
	modified := bytes.Clone(now.Bytes())
	modified[len(modified)-1] ^= 1
	for _, bad := range [][]byte{old.Bytes(), modified, now.Bytes()[:now.Len()-3], append(bytes.Clone(now.Bytes()), 1)} {
		dst := filepath.Join(t.TempDir(), "new")
		if Restore(dst, bytes.NewReader(bad), two) == nil {
			t.Fatal("accepted bad backup")
		}
		if _, err := os.Stat(filepath.Join(dst, "revisions")); !os.IsNotExist(err) {
			t.Fatal("partial restore visible")
		}
	}
	dst := filepath.Join(t.TempDir(), "new")
	if e = Restore(dst, &now, two); e != nil {
		t.Fatal(e)
	}
	if e = Restore(dst, &old, one); e == nil {
		t.Fatal("overwrote current ledger")
	}
	l, e = OpenLedger(dst, two)
	if e != nil {
		t.Fatal(e)
	}
	defer l.Close()
	if _, e = l.Append(two, make([]byte, 5)); !errors.Is(e, ErrRecord) {
		t.Fatal("bad envelope")
	}
}
