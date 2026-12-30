package core

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/darkprince558/jend/internal/ui"
	"github.com/darkprince558/jend/pkg/protocol"
)

func testOffer(data string) FileMeta {
	return FileMeta{Name: "report.txt", Size: int64(len(data)), Hash: fmt.Sprintf("%x", sha256.Sum256([]byte(data))), Type: "file"}
}

func stageTestFile(t *testing.T, dir string, meta FileMeta) *stagedFile {
	t.Helper()
	f, err := stageFile(dir, meta)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(f.release)
	return f
}

func TestStatePersistence(t *testing.T) {
	dir := t.TempDir()
	const data = "abcdefghijk"
	meta := testOffer(data)
	f := stageTestFile(t, dir, meta)
	if other, err := stageFile(dir, meta); err == nil {
		other.release()
		t.Fatal("concurrent receiver acquired staging file")
	}
	for _, n := range []int{-1, 0, maxParallelWorkers + 1} {
		if _, err := loadOrInitState(f, meta, n); err == nil {
			t.Fatalf("accepted worker count %d", n)
		}
	}
	state, err := loadOrInitState(f, meta, 4)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := range state.Hashes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			start, size := state.bounds(i)
			b := []byte(data[start : start+size])
			if _, err := f.WriteAt(b, start); err != nil {
				t.Error(err)
				return
			}
			if err := state.checkpoint(f, i, fmt.Sprintf("%x", sha256.Sum256(b))); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	// Only the second chunk is damaged. Retain all other checkpoints.
	if _, err := f.WriteAt([]byte("!"), 2); err != nil {
		t.Fatal(err)
	}
	reloaded, err := loadOrInitState(f, meta, 8)
	if err != nil {
		t.Fatal(err)
	}
	if len(reloaded.Hashes) != 4 {
		t.Fatalf("lost saved concurrency: %v", reloaded.Hashes)
	}
	for i, hash := range reloaded.Hashes {
		if (i == 1) != (hash == "") {
			t.Errorf("unexpected checkpoint %d = %q", i, hash)
		}
	}
	if err := f.Truncate(0); err != nil {
		t.Fatal(err)
	}
	reloaded, err = loadOrInitState(f, meta, 2)
	if err != nil || len(reloaded.Hashes) != 2 || reloaded.Hashes[0] != "" || reloaded.Hashes[1] != "" {
		t.Fatalf("reused checkpoints for a missing payload: %v, %v", reloaded, err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, "ranges.json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if s, err := loadOrInitState(f, meta, 1); err != nil || len(s.Hashes) != 1 || s.Hashes[0] != "" {
		t.Fatalf("invalid checkpoint did not reset: %v, %v", s, err)
	}
}

type testStream struct {
	io.Reader
	io.Writer
}

func TestReceiveChunkBounds(t *testing.T) {
	meta := testOffer("012345")
	meta.Receipt = true
	for _, tc := range []struct {
		name string
		kind byte
		n    uint32
		data string
	}{
		{"short", protocol.TypeData, 2, "a"},
		{"early EOF", protocol.TypeData, 1, "a"},
		{"overflow", protocol.TypeData, 3, "abc"},
		{"huge", protocol.TypeData, math.MaxUint32, ""},
		{"empty", protocol.TypeData, 0, ""},
		{"cancel", protocol.TypeCancel, 0, ""},
		{"unexpected", protocol.TypeAck, 0, ""},
		{"valid", protocol.TypeData, 2, "ab"},
		{"different file", protocol.TypeData, 2, "ab"},
		{"receipt on worker", protocol.TypeData, 2, "ab"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			f := stageTestFile(t, dir, meta)
			if _, err := f.WriteString("012345"); err != nil {
				t.Fatal(err)
			}
			var incoming bytes.Buffer
			offer := meta
			offer.Receipt = tc.name == "receipt on worker"
			if tc.name == "different file" {
				offer.Hash = testOffer("abcdef").Hash
			}
			b, _ := json.Marshal(offer)
			_ = protocol.EncodeHeader(&incoming, protocol.TypeHandshake, uint32(len(b)))
			incoming.Write(b)
			_ = protocol.EncodeHeader(&incoming, tc.kind, tc.n)
			incoming.WriteString(tc.data)
			hash, err := receiveChunk(testStream{&incoming, io.Discard}, meta, f, 2, 2, func(int64) {})
			if tc.name == "valid" {
				if err != nil || hash != testOffer("ab").Hash {
					t.Fatalf("valid range: %q, %v", hash, err)
				}
			} else if err == nil || hash != "" {
				t.Fatalf("accepted invalid range: %q, %v", hash, err)
			}
			got, err := os.ReadFile(f.Name())
			if err != nil || len(got) != 6 || string(got[:2]) != "01" || string(got[4:]) != "45" {
				t.Fatalf("adjacent range corrupted: %q, %v", got, err)
			}
		})
	}
}

func TestSenderRangeAccounting(t *testing.T) {
	for _, tc := range []struct {
		kind     byte
		fields   []int64
		expected string
	}{
		{protocol.TypeAck, []int64{-1}, ""},
		{protocol.TypeAck, []int64{7}, ""},
		{protocol.TypeRangeReq, []int64{-1, 1}, ""},
		{protocol.TypeRangeReq, []int64{1, 0}, ""},
		{protocol.TypeRangeReq, []int64{2, -1}, ""},
		{protocol.TypeRangeReq, []int64{1, math.MaxInt64}, ""},
		{protocol.TypeRangeReq, []int64{4, 2}, ""}, // short source
		{protocol.TypeRangeReq, []int64{1, 3}, "bcd"},
	} {
		var req, response bytes.Buffer
		_ = protocol.EncodeHeader(&req, tc.kind, uint32(8*len(tc.fields)))
		_ = binary.Write(&req, binary.LittleEndian, tc.fields)
		done, err := handleConnection(context.Background(), testStream{&req, &response}, strings.NewReader("abcde"), false, "report.txt", "", testOffer("abcdef").Hash, 0, 6, time.Time{}, time.Time{}, func(tea.Msg) {}, true, false)
		if tc.expected == "" {
			if done || err == nil {
				t.Fatalf("accepted invalid or incomplete request %v", tc.fields)
			}
			continue
		}
		if !done || err != nil {
			t.Fatalf("valid range failed: %v", err)
		}
		if _, err := readOffer(&response); err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		if err := receiveRange(&response, &out, 3, func(int64) {}); err != nil || out.String() != tc.expected || response.Len() != 0 {
			t.Fatalf("wrong sender range: %q, %v", out.String(), err)
		}
	}
}

func TestDownloadStateResumption(t *testing.T) {
	// net.Pipe uses memory only. Exercise both native session entry points,
	// including their real authentication, packet and encryption layers.
	for _, prefix := range []string{"abc", "bad"} {
		t.Run(prefix, func(t *testing.T) {
			dir := t.TempDir()
			const content = "abcdefgh"
			meta := testOffer(content)
			original := filepath.Join(dir, meta.Name)
			if err := os.WriteFile(original, []byte("original"), 0600); err != nil {
				t.Fatal(err)
			}
			f, err := stageFile(dir, meta)
			if err != nil {
				t.Fatal(err)
			}
			_, err = f.WriteString(prefix)
			f.release()
			if err != nil {
				t.Fatal(err)
			}
			sender, receiver := net.Pipe()
			defer receiver.Close()
			_ = receiver.SetDeadline(time.Now().Add(15 * time.Second))
			result := make(chan error, 1)
			go func() {
				defer sender.Close()
				_, err := handleConnection(context.Background(), sender, strings.NewReader(content), false, meta.Name, "local-test", meta.Hash, 0, meta.Size, time.Time{}, time.Time{}, func(tea.Msg) {}, false, false)
				result <- err
			}()
			complete := false
			done, _, hash, err := handleReceiveSession(nil, receiver, "local-test", dir, false, true, func(m tea.Msg) {
				if p, ok := m.(ui.ProgressMsg); ok && p.SentBytes == p.TotalBytes {
					complete = true
				}
			}, 4, true, nil, false, context.Background())
			if senderErr := <-result; senderErr != nil {
				t.Fatal(senderErr)
			}
			if got, err := os.ReadFile(original); err != nil || string(got) != "original" {
				t.Fatalf("existing file changed: %q, %v", got, err)
			}
			got, readErr := os.ReadFile(filepath.Join(dir, "report (1).txt"))
			if prefix == "bad" {
				if !errors.Is(err, errReceive) || done || complete || hash != "" || !os.IsNotExist(readErr) {
					t.Fatalf("corrupted resume published: done=%v, progress=%v, error=%v, file=%q", done, complete, err, got)
				}
			} else if !done || !complete || hash != meta.Hash || err != nil || readErr != nil || string(got) != content {
				t.Fatalf("valid resume: done=%v, progress=%v, error=%v, file=%q", done, complete, err, got)
			}
		})
	}
}

func TestRejectUnsafePartial(t *testing.T) {
	for _, link := range []func(string, string) error{os.Symlink, os.Link} {
		dir := t.TempDir()
		meta := testOffer("payload")
		target := filepath.Join(dir, "existing")
		if err := os.WriteFile(target, []byte("original"), 0600); err != nil {
			t.Fatal(err)
		}
		f, err := stageFile(dir, meta)
		if err != nil {
			t.Fatal(err)
		}
		f.release()
		if err := os.Remove(f.Name()); err != nil {
			t.Fatal(err)
		}
		if err := link(target, f.Name()); err != nil {
			t.Logf("link unsupported: %v", err)
			continue
		}
		if f, err := stageFile(dir, meta); err == nil {
			f.release()
			t.Fatal("opened linked partial for writing")
		}
	}
}

func TestParallelResumeStillRequiresFinalHash(t *testing.T) {
	dir := t.TempDir()
	meta := testOffer("correct!")
	f := stageTestFile(t, dir, meta)
	path := filepath.Join(dir, meta.Name)
	if err := os.WriteFile(path, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	state, err := loadOrInitState(f, meta, 2)
	if err != nil {
		t.Fatal(err)
	}
	// Locally consistent checkpoints are not proof of the sender's checksum.
	for i, chunk := range []string{"corr", "upt!"} {
		start, _ := state.bounds(i)
		if _, err := f.WriteAt([]byte(chunk), start); err != nil {
			t.Fatal(err)
		}
		if err := state.checkpoint(f, i, testOffer(chunk).Hash); err != nil {
			t.Fatal(err)
		}
	}
	if err := downloadParallel(nil, f, meta, func(m tea.Msg) {
		if _, ok := m.(ui.ProgressMsg); ok {
			t.Fatal("premature completion")
		}
	}, "", 4); err != nil {
		t.Fatal(err)
	}
	if final, err := f.verifyAndPublish(dir, meta); err == nil || final != "" {
		t.Fatalf("published corrupted bytes at %q", final)
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "original" {
		t.Fatalf("existing file changed: %q, %v", got, err)
	}
	if _, err := os.Stat(f.Name()); !os.IsNotExist(err) {
		t.Fatal("retained corrupt partial as resumable data")
	}
}

func TestInvalidOffer(t *testing.T) {
	meta := testOffer("payload")
	for _, name := range []string{"", "..", ".", "/tmp/file", "../file", "nested/file", `..\file`, "a\x00b"} {
		meta.Name = name
		var incoming bytes.Buffer
		b, _ := json.Marshal(meta)
		_ = protocol.EncodeHeader(&incoming, protocol.TypeHandshake, uint32(len(b)))
		incoming.Write(b)
		if _, err := readOffer(&incoming); !errors.Is(err, errReceive) {
			t.Fatalf("accepted unsafe name %q: %v", name, err)
		}
	}
}

func TestPublicationFailurePreservesPartial(t *testing.T) {
	dir := t.TempDir()
	meta := testOffer("payload")
	f := stageTestFile(t, dir, meta)
	if _, err := f.WriteString("payload"); err != nil {
		t.Fatal(err)
	}
	if final, err := f.verifyAndPublish(filepath.Join(dir, "missing"), meta); err == nil || final != "" {
		t.Fatalf("reported success despite missing directory: %q", final)
	}
	if got, err := os.ReadFile(f.Name()); err != nil || string(got) != "payload" {
		t.Fatalf("lost verified file: %q, %v", got, err)
	}
}
