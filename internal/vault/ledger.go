// Package vault contains an offline, single-owner storage component. The
// caller must authenticate and encrypt before using it. It is never reachable
// from transfer codes, the signaler, the agent bridge or the browser.
package vault

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"

	"github.com/gofrs/flock"
)

// Checkpoint is held independently by the owner. A disk hash chain by itself
// cannot detect replacement by an older, internally consistent backup.
type Checkpoint struct {
	Sequence uint64
	Digest   [32]byte
}

var ErrConflict = errors.New("vault checkpoint mismatch")
var ErrRecord = errors.New("invalid vault record")

const maxRecord = 4 << 20
const header = 8 + 32 + 4
const magic = "JEND-LEDGER-1\n"

type Ledger struct {
	mu     sync.Mutex
	dir    string
	lock   *flock.Flock
	head   Checkpoint
	closed bool
}

// OpenLedger requires the last externally trusted head. Zero means an empty
// ledger only. An interrupted write is never silently discarded or accepted.
func OpenLedger(dir string, expected Checkpoint) (*Ledger, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	st, err := os.Lstat(dir)
	if err != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 {
		return nil, ErrDenied
	}
	l := &Ledger{dir: dir, lock: flock.New(filepath.Join(dir, "ledger.lock"))}
	if ok, err := l.lock.TryLock(); err != nil || !ok {
		return nil, ErrDenied
	}
	if err := l.verify(expected, nil); err != nil {
		l.Close()
		return nil, err
	}
	l.head = expected
	return l, nil
}
func (l *Ledger) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return nil
	}
	l.closed = true
	return l.lock.Unlock()
}
func (l *Ledger) path() string { return filepath.Join(l.dir, "revisions") }
func (l *Ledger) verify(expected Checkpoint, output io.Writer) error {
	st, err := os.Lstat(l.path())
	if os.IsNotExist(err) && expected == (Checkpoint{}) {
		return nil
	}
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0077 != 0 {
		return ErrConflict
	}
	f, err := os.Open(l.path())
	if err != nil {
		return err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(actual, st) {
		return ErrConflict
	}
	var r io.Reader = f
	if output != nil {
		r = io.TeeReader(f, output)
	}
	return verifyStream(r, expected)
}
func verifyStream(r io.Reader, expected Checkpoint) error {
	var head Checkpoint
	b := make([]byte, len(magic))
	if _, e := io.ReadFull(r, b); e != nil || string(b) != magic {
		return ErrRecord
	}
	for {
		var h [header]byte
		_, e := io.ReadFull(r, h[:])
		if e == io.EOF {
			break
		}
		if e != nil || binary.BigEndian.Uint64(h[:8]) != head.Sequence+1 || !bytes.Equal(h[8:40], head.Digest[:]) {
			return ErrRecord
		}
		n := binary.BigEndian.Uint32(h[40:])
		if n < 16 || n > maxRecord {
			return ErrRecord
		}
		sum := sha256.New()
		sum.Write(h[:])
		if _, err := io.CopyN(sum, r, int64(n)); err != nil {
			return ErrRecord
		}
		head.Sequence++
		copy(head.Digest[:], sum.Sum(nil))
	}
	if head != expected {
		return ErrConflict
	}
	return nil
}
func (l *Ledger) Append(expected Checkpoint, envelope []byte) (Checkpoint, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed {
		return Checkpoint{}, ErrDenied
	}
	if expected != l.head {
		return Checkpoint{}, ErrConflict
	}
	if len(envelope) < 16 || len(envelope) > maxRecord {
		return Checkpoint{}, ErrRecord
	}
	if err := l.verify(expected, nil); err != nil {
		return Checkpoint{}, err
	}
	h := make([]byte, header+len(envelope))
	binary.BigEndian.PutUint64(h, expected.Sequence+1)
	copy(h[8:], expected.Digest[:])
	binary.BigEndian.PutUint32(h[40:], uint32(len(envelope)))
	copy(h[header:], envelope)
	flags := os.O_WRONLY | os.O_APPEND
	if expected.Sequence == 0 {
		flags |= os.O_CREATE | os.O_EXCL
	}
	f, err := os.OpenFile(l.path(), flags, 0600)
	if err != nil {
		return Checkpoint{}, err
	}
	if expected.Sequence == 0 {
		_, err = io.WriteString(f, magic)
	}
	if err == nil {
		_, err = f.Write(h)
	}
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return Checkpoint{}, err
	}
	l.head = Checkpoint{expected.Sequence + 1, sha256.Sum256(h)}
	return l.head, nil
}

// Snapshot writes only the opaque ledger. Discard the output on any error.
func (l *Ledger) Snapshot(w io.Writer) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.closed || l.head.Sequence == 0 {
		return ErrDenied
	}
	return l.verify(l.head, w)
}

// Restore only publishes a completely verified backup in a new, empty store.
func Restore(dir string, r io.Reader, expected Checkpoint) error {
	if expected.Sequence == 0 {
		return ErrRecord
	}
	l, err := OpenLedger(dir, Checkpoint{})
	if err != nil {
		return err
	}
	defer l.Close()
	f, err := os.CreateTemp(dir, ".restore-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = verifyStream(io.TeeReader(r, f), expected)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Link(f.Name(), l.path())
}
