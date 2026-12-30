package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHTTPSPrivateInput(t *testing.T) {
	cmd := newHTTPSCommand()
	cmd.SetIn(strings.NewReader("private-link\r\n"))
	if link, err := httpsLink(cmd, nil); link != "private-link" || err != nil {
		t.Error("private link read failed")
	}
	send, _, err := cmd.Find([]string{"send"})
	if err != nil {
		t.Fatal(err)
	}
	send.SetIn(strings.NewReader("héllo\n"))
	if _, text, data, err := httpsInput(send, nil, ""); err != nil || !text || string(data) != "héllo\n" {
		t.Error("piped text not preserved")
	}
	if err = send.Flags().Set("text", "hi"); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err = httpsInput(send, []string{"x"}, "hi"); err == nil {
		t.Error("accepted conflicting input")
	}
}

func TestHTTPSNoClobber(t *testing.T) {
	dir := t.TempDir()
	original, err := saveHTTPS(dir, "photo.jpg", []byte("first"))
	if err != nil {
		t.Fatal(err)
	}
	next, err := saveHTTPS(dir, "photo.jpg", []byte("second"))
	if err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(original); err != nil || string(data) != "first" || next == original {
		t.Fatal("original was overwritten")
	}
	for _, name := range []string{"../../escape", "C:\\x", ".bashrc", "\x1b[2J", "a\u202egpj.exe", "file:stream"} {
		path, err := saveHTTPS(dir, name, nil)
		if err != nil || filepath.Dir(path) != dir || !strings.HasPrefix(filepath.Base(path), "received") {
			t.Errorf("unsafe name %q", name)
		}
	}
}
