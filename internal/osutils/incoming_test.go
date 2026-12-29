package osutils

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestIncomingApprovalAndIntegrity(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "demo.txt")
	if err := os.WriteFile(path, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	check := func() {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != "original" {
			t.Fatal("existing file changed")
		}
	}
	decline := func(string, int64, string) bool { return false }
	if _, err := BeginIncoming(dir, "demo.txt", 3, "", decline); err == nil {
		t.Fatal("accepted refusal")
	}
	check()
	sub := filepath.Join(dir, "missing")
	if _, err := BeginIncoming(sub, "demo.txt", 3, "", decline); err == nil {
		t.Fatal("accepted refusal")
	}
	if _, err := os.Stat(sub); !os.IsNotExist(err) {
		t.Fatal("directory created before acceptance")
	}
	for _, name := range []string{"..", "../outside", "a\\b", "sub/name", "a:ads", ""} {
		if _, err := BeginIncoming(dir, name, 0, "", nil); err == nil {
			t.Fatalf("accepted %q", name)
		}
	}
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte("abc")))
	for _, data := range []string{"ab", "abcd", "xyz", "abc"} {
		f, err := BeginIncoming(dir, "demo.txt", 3, hash, nil)
		if err != nil {
			t.Fatal(err)
		}
		if f.Name() != "demo (1).txt" {
			t.Fatal(f.Name())
		}
		_, err = f.Write([]byte(data))
		if err == nil {
			err = f.Finish()
		}
		f.Abort()
		if (err == nil) != (data == "abc") {
			t.Fatalf("unexpected result for %s: %v", data, err)
		}
		b, readErr := os.ReadFile(filepath.Join(dir, f.Name()))
		if data == "abc" && (readErr != nil || string(b) != data) {
			t.Fatal("missing result")
		}
		if data != "abc" && !os.IsNotExist(readErr) {
			t.Fatal("invalid file retained")
		}
		check()
	}
}
func TestIncomingEmptyAndCancelled(t *testing.T) {
	dir := t.TempDir()
	f, err := BeginIncoming(dir, "empty", 0, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.Finish(); err != nil {
		t.Fatal(err)
	}
	g, err := BeginIncoming(dir, "interrupted", 8, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	g.Abort()
	if _, err = os.Stat(filepath.Join(dir, g.Name())); !os.IsNotExist(err) {
		t.Fatal("incomplete file retained")
	}
}
