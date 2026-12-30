package audit

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"
)

func TestAuditLogLifecycle(t *testing.T) {
	logFile := temporaryHistory(t)
	// 1. Test Write
	entry1 := LogEntry{ID: "1", Role: "sender", Status: "success"}
	if err := WriteEntry(entry1); err != nil {
		t.Fatalf("WriteEntry failed: %v", err)
	}

	// 2. Test Load
	entries, err := LoadHistory()
	if err != nil {
		t.Fatalf("LoadHistory failed: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("Expected 1 entry, got %d", len(entries))
	}
	if !recordID.MatchString(entries[0].ID) {
		t.Errorf("Expected an independent local ID, got %s", entries[0].ID)
	}

	// Seed the boundary in one write rather than re-reading a growing log
	// on every iteration. The final public write must prune exactly one row.
	var seed bytes.Buffer
	enc := json.NewEncoder(&seed)
	first := time.Date(2022, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < maxRecords; i++ {
		if err := enc.Encode(LogEntry{ID: fmt.Sprintf("h-%016x", i), Timestamp: first.AddDate(0, 0, i), Role: "sender", Status: "success"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(logFile, seed.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	if err := WriteEntry(LogEntry{Role: "receiver", Status: "failed", Timestamp: first.AddDate(0, 0, maxRecords)}); err != nil {
		t.Fatal(err)
	}
	entries, err = LoadHistory()
	if err != nil || len(entries) != maxRecords {
		t.Fatalf("retained %d entries (%v)", len(entries), err)
	}
	for i, entry := range entries {
		if entry.Legacy || !entry.Timestamp.Equal(first.AddDate(0, 0, maxRecords-i)) {
			t.Fatalf("incorrect receipt at index %d: %+v", i, entry)
		}
	}
	if entries[0].Role != "receiver" || entries[0].Status != "failed" {
		t.Fatal("latest receipt did not survive pruning")
	}
	// 5. Test Clear
	if err := ClearHistory(); err != nil {
		t.Fatalf("ClearHistory failed: %v", err)
	}

	// Verify Cleared
	entries, err = LoadHistory()
	if err != nil {
		t.Fatalf("LoadHistory after clear error: %v", err)
	}
	if len(entries) != 0 {
		t.Errorf("History not cleared. Got %d entries", len(entries))
	}

	// Verify file gone
	if _, err := os.Stat(logFile); !os.IsNotExist(err) {
		t.Error("Log file still exists after clear")
	}
}

func TestConcurrentWrites(t *testing.T) {
	temporaryHistory(t)
	const numGoroutines = 10
	const entriesPerGoroutine = 50
	first := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)

	errCh := make(chan error, numGoroutines)

	for i := 0; i < numGoroutines; i++ {
		go func(id int) {
			for j := 0; j < entriesPerGoroutine; j++ {
				entry := LogEntry{
					Timestamp: first.AddDate(0, 0, id*entriesPerGoroutine+j),
					Role:      "sender",
					Status:    "success",
				}
				if err := WriteEntry(entry); err != nil {
					errCh <- fmt.Errorf("worker %d failed: %v", id, err)
					return
				}
			}
			errCh <- nil
		}(i)
	}

	for i := 0; i < numGoroutines; i++ {
		if err := <-errCh; err != nil {
			t.Error(err)
		}
	}

	// All writers must exit before the fixture can be released.
	entries, err := LoadHistory()
	if err != nil {
		t.Fatalf("LoadHistory failed: %v", err)
	}

	expected := numGoroutines * entriesPerGoroutine
	if len(entries) != expected {
		t.Fatalf("Expected %d entries, got %d", expected, len(entries))
	}
	ids := make(map[string]bool, expected)
	for i, entry := range entries {
		if ids[entry.ID] || !recordID.MatchString(entry.ID) || !entry.Timestamp.Equal(first.AddDate(0, 0, expected-1-i)) {
			t.Fatalf("duplicate or missing receipt at position %d", i)
		}
		ids[entry.ID] = true
	}
}
