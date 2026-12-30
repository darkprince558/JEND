package audit

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func temporaryHistory(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "history.jsonl")
	SetLogPathOverride(path)
	t.Cleanup(func() { SetLogPathOverride("") })
	return path
}

func contents(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestMinimalHistory(t *testing.T) {
	path := temporaryHistory(t)
	// Pass unexpected strings so the on-disk schema cannot grow into a
	// second source of arbitrary names, network addresses or error details.
	when := time.Date(2026, 3, 30, 21, 42, 21, 1, time.FixedZone("example", -4*3600))
	if err := WriteEntry(LogEntry{
		ID: "sample-code", Role: "192.0.2.9", Status: "failed to write sample.txt", Timestamp: when,
	}); err != nil {
		t.Fatal(err)
	}
	var row map[string]string
	if err := json.Unmarshal([]byte(contents(t, path)), &row); err != nil {
		t.Fatal(err)
	}
	if len(row) != 4 || !recordID.MatchString(row["id"]) || row["role"] != "unknown" || row["status"] != "unknown" || row["timestamp"] != "2026-03-31T00:00:00Z" {
		t.Fatalf("unexpected receipt: %v", row)
	}
	if runtime.GOOS != "windows" {
		st, err := os.Stat(path)
		if err != nil || st.Mode().Perm()&0077 != 0 {
			t.Fatal("history should be owner-only")
		}
	}
}

func TestLegacyHistoryRedaction(t *testing.T) {
	path := temporaryHistory(t)
	old := "{\"id\":\"sample-id\",\"timestamp\":\"2026-03-30T20:45:30Z\",\"file_name\":\"sample.txt\",\"file_hash\":\"sample-hash\",\"code\":\"sample-code\",\"error\":\"sample-error\",\"peer\":\"192.0.2.9\",\"role\":\"sender\",\"status\":\"failed\"}\n"
	if err := os.WriteFile(path, []byte(old), 0644); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := ShowHistory(&out); err != nil {
		t.Fatal(err)
	}
	if err := ShowDetail(&out, "old-1"); err != nil {
		t.Fatal(err)
	}
	display := out.String()
	if strings.Contains(display, "sample") || strings.Contains(display, "192.0.2.9") || strings.Contains(display, "20:45") || !strings.Contains(display, "--redact") {
		t.Fatal(display)
	}
	if contents(t, path) != old {
		t.Error("viewing old history must leave records intact")
	}
	if runtime.GOOS != "windows" {
		st, err := os.Stat(path)
		if err != nil || st.Mode().Perm()&0077 != 0 {
			t.Fatal("expected legacy mode to be tightened")
		}
	}
	if err := WriteEntry(LogEntry{Role: "receiver", Status: "success"}); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(contents(t, path), old) {
		t.Fatal("append changed a prior record")
	}
	if err := RedactHistory(); err != nil {
		t.Fatal(err)
	}
	safe := contents(t, path)
	if strings.Contains(safe, "sample") || strings.Contains(safe, "192.0.2.9") || strings.Contains(safe, "20:45") || !strings.Contains(safe, "failed") || !strings.Contains(safe, "success") {
		t.Fatal(safe)
	}
	if err := RedactHistory(); err != nil {
		t.Fatal(err)
	}
	if safe != contents(t, path) {
		t.Fatal("redaction must be idempotent")
	}
	entries, err := LoadHistory()
	if err != nil || len(entries) != 2 || HasLegacy(entries) {
		t.Fatal("unexpected redacted records", err)
	}
	if err := WriteEntry(LogEntry{Role: "sender", Status: "success"}); err != nil {
		t.Fatal(err)
	}
	if err := DeleteEntry(entries[0]); err != nil {
		t.Fatal(err)
	}
	if again, err := LoadHistory(); err != nil || len(again) != 2 {
		t.Fatal("newer receipt was lost")
	}
	if err := ClearHistory(); err != nil {
		t.Fatal(err)
	}
	if err := ClearHistory(); err != nil {
		t.Fatal("clear should be idempotent")
	}
}

func TestCancelMalformedRedaction(t *testing.T) {
	path := temporaryHistory(t)
	old := "{\"timestamp\":\"2026-03-30T20:45:30Z\",\"id\":\"old\"}\nmalformed\n"
	if err := os.WriteFile(path, []byte(old), 0600); err != nil {
		t.Fatal(err)
	}
	if err := RedactHistory(); err == nil || contents(t, path) != old {
		t.Fatal("malformed history was replaced")
	}
}
