package main

import (
	"bytes"
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/darkprince558/jend/internal/config"
	"github.com/spf13/cobra"
)

// Each invocation gets fresh Cobra flags. Stop valid commands before update
// checks, clipboard access, network discovery, or any transfer can start.
func TestTransferCLI(t *testing.T) {
	if os.Getenv("JEND_TEST_PARSE") == "1" {
		rootCmd.PersistentPreRunE = func(cmd *cobra.Command, args []string) error {
			fmt.Printf("parsed %s %s %s %s", cmd.Name(), recHost, outputDir, strings.Join(args, "|"))
			os.Exit(0)
			return nil
		}
		rootCmd.SetArgs(os.Args[3:])
		main()
		return
	}

	dir := t.TempDir()
	name := "-Trip 照片.txt"
	if err := os.WriteFile(filepath.Join(dir, name), []byte("hello"), 0600); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "New photos 📷")
	folder := filepath.Join(dir, "Trip 照片")
	if err := os.Mkdir(folder, 0700); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		args  []string
		want  string
		valid bool
	}{
		{[]string{"send", "--", name}, name, true},
		{[]string{"send", folder + string(os.PathSeparator), "--", name}, folder + "|" + name, true},
		{[]string{"send", filepath.Join(dir, name)}, filepath.Join(dir, name), true},
		{[]string{"receive", "A1b2C3", "--dir", dest, "--host", "fd7a:115c:a1e0::1"}, "[fd7a:115c:a1e0::1] " + dest + " A1b2C3", true},
		{[]string{"receive", "--qr", "--port", "9090", "--qr-expire", "15m", "--qr-insecure-http"}, "parsed receive", true},
		{[]string{"send", "--qr", "--headless", "--text", "hello"}, "--qr-cert", false},
		{[]string{"receive", "--qr", "--yes", "--headless"}, "--qr-cert", false},
		{[]string{"receive", "--qr"}, "--qr-cert", false},
		{[]string{"send", "--qr", "--qr-insecure-http", "--text", "hello"}, "parsed send", true},
		{[]string{"send", "--qr-insecure-http", "--text", "hello"}, "require --qr", false},
		{[]string{"send", "--qr", "--qr-mode", "cloud", "--qr-insecure-http"}, "local QR only", false},
		{[]string{"receive", "--qr", "--qr-insecure-http", "--qr-cert", "a", "--qr-key", "b"}, "cannot be combined", false},
		{[]string{"send", "--qr", "--qr-mode", "cloud", "--text", "hello"}, "parsed send", true},
		{[]string{"receive", "--qr", "A1b2C3"}, "without --qr", false},
		{[]string{"receive", "--host", "host:1234", "code"}, "--port", false},
		{[]string{"receive", "--host", "100.101.102.103"}, "transfer code", false},
		{[]string{"receive", "--headless"}, "transfer code", false},
		{[]string{"receive", "--qr", "--host", "host"}, "--qr", false},
		{[]string{"receive", "--concurrency", "0", "code"}, "--concurrency", false},
		{[]string{"receive", "--dir=", "code"}, "--dir", false},
		{[]string{"send", "--text", "private-text", "file"}, "--text", false},
		{[]string{"send", "--text="}, "--text", false},
		{[]string{"send", "--qr", "--s3"}, "choose only one", false},
		{[]string{"send", "--tar", "--zip"}, "--tar", false},
		{[]string{"send", "--port", "65536"}, "--port", false},
		{[]string{"send", "--timeout", "0s"}, "--timeout", false},
		{[]string{"receive", "code", "--timeout", "0s"}, "--timeout", false},
		{[]string{"send", "--qr", "--qr-mode", "cluod"}, "--qr-mode", false},
		{[]string{"send", "--qr-mode", "cloud"}, "require --qr", false},
		{[]string{"send", "--qr", "--qr-mode", "cloud", "--qr-limit", "1"}, "--qr-limit", false},
		{[]string{"receive", "--qr", "--qr-expire=-1s"}, "--qr-expire", false},
		{[]string{"receive", "--qr", "--qr-cert", "missing"}, "--qr-key", false},
		{[]string{"send", "--qr", "--qr-host", "localhost"}, "--qr-key", false},
		{[]string{"send", "--qr", "--qr-mode", "cloud", "--qr-key", "a", "--qr-cert", "b"}, "local HTTPS", false},
		{[]string{"receive", "--qr", "--qr-limit=-1"}, "--qr-limit", false},
		{[]string{"send", "missing file.txt"}, "cannot send", false},
	} {
		t.Run(strings.Join(tc.args, " "), func(t *testing.T) {
			cmd := exec.Command(os.Args[0], append([]string{"-test.run=^TestTransferCLI$", "--"}, tc.args...)...)
			cmd.Dir = dir
			cmd.Env = append(os.Environ(), "JEND_TEST_PARSE=1")
			var stdout, stderr bytes.Buffer
			cmd.Stdout, cmd.Stderr = &stdout, &stderr
			err := cmd.Run()
			if tc.valid {
				if err != nil || !strings.Contains(stdout.String(), tc.want) {
					t.Fatalf("parse failed: %v, %s %s", err, stdout.String(), stderr.String())
				}
			} else if err == nil || stdout.Len() != 0 || !strings.Contains(stderr.String(), tc.want) ||
				strings.Count(stderr.String(), "Error:") != 1 || strings.Contains(stderr.String(), "private-text") {
				t.Fatalf("unexpected error output: %v, %q %q", err, stdout.String(), stderr.String())
			}
		})
	}
}

func TestDirectHost(t *testing.T) {
	for input, want := range map[string]string{
		" 100.101.102.103 ":      "100.101.102.103",
		"desktop.example.ts.net": "desktop.example.ts.net",
		"fe80::abcd%12":          "[fe80::abcd%12]",
		"[fe80::1%en0]":          "[fe80::1%en0]",
		"https://host":           "", "[::1]:9000": "", "": "", "name\nother": "",
	} {
		if got, err := directHost(input); got != want || (err != nil) != (want == "") {
			t.Errorf("directHost(%q) = %q, %v", input, got, err)
		}
	}
}

func TestAssignedIP(t *testing.T) {
	addrs := []net.Addr{
		&net.IPNet{IP: net.ParseIP("100.101.102.103")},
		&net.IPNet{IP: net.ParseIP("fd7a:115c:a1e0::1")},
		&net.IPNet{IP: net.ParseIP("127.0.0.1")},
	}
	for ip, want := range map[string]bool{
		"100.101.102.103": true, "fd7a:115c:a1e0::1": true,
		"100.101.102.104": false, "other.example": false, "127.0.0.1": false,
	} {
		if assignedIP(ip, addrs) != want {
			t.Errorf("unexpected QR address decision for %q", ip)
		}
	}
}

func TestExplicitInputWins(t *testing.T) {
	file, err := os.CreateTemp(t.TempDir(), "redirect")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.WriteString("piped"); err != nil {
		t.Fatal(err)
	}
	if _, err := file.Seek(0, 0); err != nil {
		t.Fatal(err)
	}
	if text, err := sendInput([]string{"report.pdf"}, "", file, true); text != "" || err != nil {
		t.Fatalf("path overridden: %q %v", text, err)
	}
	if text, err := sendInput(nil, "explicit", file, true); text != "explicit" || err != nil {
		t.Fatalf("text overridden: %q %v", text, err)
	}
	if text, err := sendInput(nil, "", file, true); text != "piped" || err != nil {
		t.Fatalf("stdin consumed early: %q %v", text, err)
	}
}

func TestReadTransferText(t *testing.T) {
	if _, err := readTransferText(strings.NewReader(""), true); err == nil {
		t.Fatal("empty pipe accepted")
	}
	data := strings.Repeat("x", config.MaxTextSize)
	if text, err := readTransferText(strings.NewReader(data), true); err != nil || text != data {
		t.Fatal("text at limit rejected or changed")
	}
	reader := strings.NewReader(data + "xx")
	if _, err := readTransferText(reader, true); err == nil || reader.Len() != 1 {
		t.Fatal("expected bounded read and rejection above the direct limit")
	}
}

func TestQRDisplayAndExpiry(t *testing.T) {
	if got := terminalText("résumé 照片\x1b[2J\r\u202e"); got != "résumé 照片�[2J��" {
		t.Fatalf("unexpected terminal output: %q", got)
	}
	ctx, cancel := cloudQRContext(time.Millisecond)
	defer cancel()
	select {
	case <-ctx.Done():
		if ctx.Err() != context.DeadlineExceeded {
			t.Fatal(ctx.Err())
		}
	case <-time.After(time.Second):
		t.Fatal("cloud expiry ignored")
	}
}
