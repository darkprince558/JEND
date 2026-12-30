// Package audit stores minimal, local transfer receipts. Sensitive transfer
// inputs and error messages do not belong in the history schema.
package audit

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/gofrs/flock"
)

type LogEntry struct {
	ID        string    `json:"id"`
	Timestamp time.Time `json:"timestamp"` // UTC day only
	Role      string    `json:"role"`
	Status    string    `json:"status"`
	Legacy    bool      `json:"-"`
}

const LegacyNotice = "Older records may still contain private details on disk. Run jend history --redact to remove those details."

func HasLegacy(entries []LogEntry) bool {
	return slices.ContainsFunc(entries, func(e LogEntry) bool { return e.Legacy })
}

var recordID = regexp.MustCompile("^h-[0-9a-f]{16}$")

func newID() string {
	var id [8]byte
	_, _ = rand.Read(id[:]) // Go 1.24+ fills the buffer or terminates.
	return "h-" + hex.EncodeToString(id[:])
}

func (e *LogEntry) minimize() {
	e.Timestamp = e.Timestamp.UTC().Truncate(24 * time.Hour)
	if e.Role != "sender" && e.Role != "receiver" {
		e.Role = "unknown"
	}
	if e.Status != "success" && e.Status != "failed" {
		e.Status = "unknown"
	}
}

var logPathOverride string

func SetLogPathOverride(path string) { logPathOverride = path }

func GetLogPath() (string, error) {
	if logPathOverride != "" {
		return logPathOverride, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(home, ".jend")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !info.IsDir() {
		return "", errors.New("history requires a private .jend directory")
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		if err := os.Chmod(dir, 0700); err != nil {
			return "", err
		}
	}
	return filepath.Join(dir, "history.jsonl"), nil
}

// Queue local operations before polling the cross-process file lock. A
// writer that immediately starts its next entry must not repeatedly jump
// ahead of every other writer sleeping in flock's retry interval.
var historyGate = make(chan struct{}, 1)

func withLock(read bool, action func(string) error) error {
	path, err := GetLogPath()
	if err != nil {
		return err
	}
	lock := flock.New(path+".lock", flock.SetPermissions(0600))
	try := lock.TryLockContext
	if read {
		try = lock.TryRLockContext
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	select {
	case historyGate <- struct{}{}:
		defer func() { <-historyGate }()
	case <-ctx.Done():
		return fmt.Errorf("history queue: %w", ctx.Err())
	}
	ok, err := try(ctx, 100*time.Millisecond)
	if err != nil {
		return fmt.Errorf("history lock: %w", err)
	}
	if !ok {
		return errors.New("timed out waiting for history lock")
	}
	defer lock.Unlock() //nolint:errcheck
	return action(path)
}

const maxRecords = 1000

func WriteEntry(entry LogEntry) error {
	entry.ID = newID()
	if entry.Timestamp.IsZero() {
		entry.Timestamp = time.Now()
	}
	entry.minimize()
	return withLock(false, func(path string) error {
		entries, err := loadHistoryInternal(path)
		if err != nil {
			return err
		}
		if len(entries) >= maxRecords {
			return rewriteHistoryInternal(path, append([]LogEntry{entry}, entries[:maxRecords-1]...))
		}
		f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		if err := json.NewEncoder(f).Encode(entry); err != nil {
			_ = f.Close()
			return err
		}
		return f.Close()
	})
}

// RedactHistory preserves the minimal receipts and removes legacy columns.
// A malformed record or failed rewrite leaves the original file intact.
func RedactHistory() error {
	return withLock(false, func(path string) error {
		entries, err := loadHistoryInternal(path)
		if err != nil || !HasLegacy(entries) {
			return err
		}
		return rewriteHistoryInternal(path, entries)
	})
}

// DeleteEntry reloads under the write lock so a concurrent transfer isn't lost.
func DeleteEntry(entry LogEntry) error {
	return withLock(false, func(path string) error {
		entries, err := loadHistoryInternal(path)
		if err != nil {
			return err
		}
		i := slices.Index(entries, entry)
		if i < 0 {
			return errors.New("history changed, reopen the viewer")
		}
		return rewriteHistoryInternal(path, slices.Delete(entries, i, i+1))
	})
}

func ClearHistory() error {
	return withLock(false, func(path string) error {
		err := os.Remove(path)
		if os.IsNotExist(err) {
			return nil
		}
		return err
	})
}

func GetEntry(id string) (LogEntry, error) {
	entries, err := LoadHistory()
	if err != nil {
		return LogEntry{}, err
	}
	var found LogEntry
	matches := 0
	for _, e := range entries {
		if e.ID == id {
			return e, nil
		}
		if id != "" && strings.HasPrefix(e.ID, id) {
			matches++
			found = e
		}
	}
	if matches > 1 {
		return LogEntry{}, errors.New("ambiguous ID, use the full history ID")
	}
	if found.ID == "" {
		return LogEntry{}, errors.New("entry not found")
	}
	return found, nil
}

func LoadHistory() ([]LogEntry, error) {
	var entries []LogEntry
	err := withLock(true, func(path string) error {
		var loadErr error
		entries, loadErr = loadHistoryInternal(path)
		return loadErr
	})
	return entries, err
}

func loadHistoryInternal(path string) ([]LogEntry, error) {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("history must be a regular file")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close() //nolint:errcheck
	if runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		if err := f.Chmod(0600); err != nil {
			return nil, err
		}
	}
	var entries []LogEntry
	scanner := bufio.NewScanner(f)
	scanner.Buffer(nil, 1024*1024)
	for scanner.Scan() {
		var e LogEntry
		if err := json.Unmarshal(scanner.Bytes(), &e); err != nil || e.Timestamp.IsZero() {
			return nil, fmt.Errorf("invalid history record on line %d, no changes made", len(entries)+1)
		}
		e.minimize()
		// Old IDs and free-form fields never reach the viewer. Give legacy
		// rows a local reference until they are explicitly redacted.
		canonical, err := json.Marshal(e)
		if err != nil {
			return nil, err
		}
		if !recordID.MatchString(e.ID) || !bytes.Equal(canonical, scanner.Bytes()) {
			e.ID = fmt.Sprintf("old-%d", len(entries)+1)
			e.Legacy = true
		}
		entries = append(entries, e)
	}
	if err := scanner.Err(); err != nil {
		return nil, err
	}
	// Preserve newest-first order for transfers within one UTC day.
	slices.Reverse(entries)
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].Timestamp.After(entries[j].Timestamp) })
	return entries, nil
}

func rewriteHistoryInternal(path string, entries []LogEntry) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".history-*")
	if err != nil {
		return err
	}
	defer func() { _ = f.Close(); _ = os.Remove(f.Name()) }()
	enc := json.NewEncoder(f)
	for i := len(entries) - 1; i >= 0; i-- {
		e := entries[i]
		e.minimize()
		if e.Legacy || !recordID.MatchString(e.ID) {
			e.ID = newID()
		}
		if err := enc.Encode(e); err != nil {
			return err
		}
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
