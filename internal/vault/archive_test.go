package vault

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestArchiveConsentAndRestore(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "archive.age")
	const pass = "synthetic long test phrase"
	items := []Item{{"東京.txt", []byte("synthetic item contents")}, {"second", nil}}
	if Seal(path, "short", items) == nil {
		t.Fatal("short password")
	}
	if e := Seal(path, pass, items); e != nil {
		t.Fatal(e)
	}
	if Seal(path, pass, items) == nil {
		t.Fatal("overwrote archive")
	}
	raw, e := os.ReadFile(path)
	if e != nil || bytes.Contains(raw, items[0].Data) || bytes.Contains(raw, []byte(items[0].Name)) {
		t.Fatal("plaintext in archive")
	}
	if _, e := Unlock(path, pass+"!"); e == nil {
		t.Fatal("wrong password")
	}
	got, e := Unlock(path, pass)
	if e != nil || len(got) != 2 || !bytes.Equal(got[0].Data, items[0].Data) {
		t.Fatal("restore")
	}
	dir := filepath.Join(root, "restore")
	if e := Extract(dir, got); e != nil {
		t.Fatal(e)
	}
	if Extract(dir, got) == nil {
		t.Fatal("overwrote destination")
	}
	raw[len(raw)-1] ^= 1
	if e = os.WriteFile(path, raw, 0600); e != nil {
		t.Fatal(e)
	}
	if _, e = Unlock(path, pass); e == nil {
		t.Fatal("modified archive accepted")
	}
	for _, name := range []string{"../outside", "a/b", "bad\\name", "..", "a:b", "a\nb"} {
		if Extract(dir+"2", []Item{{Name: name}}) == nil {
			t.Fatal(name)
		}
	}
}
