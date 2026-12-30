package audit

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestAuditLogLifecycle(t *testing.T) {
	// Setup temporary directory for testing
	tmpDir := t.TempDir()
	logFile := filepath.Join(tmpDir, "test_history.jsonl")
	SetLogPathOverride(logFile)
	defer SetLogPathOverride("") // Cleanup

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

	// Append enough entries to exercise retention.
	for i := 0; i < 1100; i++ {
		// We set timestamp to be monotonic so sorting is stable
		e := LogEntry{
			ID:        fmt.Sprintf("p-%d", i),
			Timestamp: time.Now().Add(time.Duration(i) * 24 * time.Hour),
		}
		if err := WriteEntry(e); err != nil {
			t.Fatalf("WriteEntry loop failed at %d: %v", i, err)
		}
	}

	// 4. Verify Pruning
	entries, err = LoadHistory()
	if err != nil {
		t.Fatalf("LoadHistory after prune failed: %v", err)
	}
	if len(entries) > 1000 {
		t.Errorf("Pruning failed. Expected <= 1000 entries, got %d", len(entries))
	}
	if len(entries) != maxRecords || !entries[0].Timestamp.After(entries[1].Timestamp) {
		t.Error("pruning did not preserve newest receipts")
	}

	// 5. Test Clear
	if err := ClearHistory(); err != nil {
		t.Fatalf("ClearHistory failed: %v", err)
	}

	// Verify Cleared
	entries, err = LoadHistory()
	if err != nil {
		t.Logf("LoadHistory after clear error: %v", err)
	}
	if len(entries) != 0 {
		t.Errorf("History not cleared. Got %d entries", len(entries))
	}

	// Verify file gone
	if _, err := os.Stat(logFile); !os.IsNotExist(err) {
		t.Error("Log file still exists after clear")
	}
}

func TestEntryMarshaling(t *testing.T) {
	entry := LogEntry{
		ID:        "test-id",
		Timestamp: time.Now(),
		Role:      "sender",
		Status:    "success",
	}

	data, err := json.Marshal(entry)
	if err != nil {
		t.Fatalf("Failed to marshal: %v", err)
	}

	var decoded LogEntry
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatalf("Failed to unmarshal: %v", err)
	}

	if decoded.ID != entry.ID {
		t.Errorf("Expected ID %s, got %s", entry.ID, decoded.ID)
	}
}

func TestConcurrentWrites(t *testing.T) {
	// Setup temporary directory for testing
	tmpDir := t.TempDir()
	logFile := filepath.Join(tmpDir, "pru_history.jsonl")
	SetLogPathOverride(logFile)
	defer SetLogPathOverride("")

	const numGoroutines = 10
	const entriesPerGoroutine = 50

	errCh := make(chan error, numGoroutines)

	for i := 0; i < numGoroutines; i++ {
		go func(id int) {
			for j := 0; j < entriesPerGoroutine; j++ {
				entry := LogEntry{
					ID:        fmt.Sprintf("worker-%d-%d", id, j),
					Timestamp: time.Now(),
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
			t.Fatal(err)
		}
	}

	// Verify count
	entries, err := LoadHistory()
	if err != nil {
		t.Fatalf("LoadHistory failed: %v", err)
	}

	expected := numGoroutines * entriesPerGoroutine
	if len(entries) != expected {
		t.Errorf("Expected %d entries, got %d", expected, len(entries))
	}
}
