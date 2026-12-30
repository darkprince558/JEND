package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestLegacyQROrigin(t *testing.T) {
	t.Setenv("JEND_IDENTITY_POOL_ID", "")
	t.Setenv("JEND_MQTT_ENDPOINT", "")
	t.Setenv("JEND_IOT_ENDPOINT", "")
	t.Setenv("JEND_QR_WEB_ORIGIN", "")
	if origin, err := legacyQROrigin(); err != nil || origin != "" {
		t.Fatalf("unexpected legacy origin for hosted QR: %q, %v", origin, err)
	}
	t.Setenv("JEND_IDENTITY_POOL_ID", "us-east-1:00000000-0000-4000-8000-000000000000")
	if origin, err := legacyQROrigin(); err != nil || origin != "" {
		t.Fatal("an S3 identity pool alone must not enable legacy QR")
	}
	t.Setenv("JEND_QR_WEB_ORIGIN", "https://qr.example/")
	if _, err := legacyQROrigin(); err == nil {
		t.Fatal("accepted an origin without a private backend")
	}
	t.Setenv("JEND_IOT_ENDPOINT", "broker.example")
	if origin, err := legacyQROrigin(); err != nil || origin != "https://qr.example" {
		t.Fatalf("private AWS QR configuration rejected: %q, %v", origin, err)
	}
	t.Setenv("JEND_IDENTITY_POOL_ID", "")
	if _, err := legacyQROrigin(); err == nil {
		t.Fatal("AWS IoT requires a pool")
	}
	t.Setenv("JEND_IOT_ENDPOINT", "")
	t.Setenv("JEND_MQTT_ENDPOINT", "wss://broker.example")
	if origin, err := legacyQROrigin(); err != nil || origin != "https://qr.example" {
		t.Fatalf("private QR configuration rejected: %q, %v", origin, err)
	}
	for _, origin := range []string{"", "http://qr.example", "https://user@qr.example", "https://qr.example/path", "https://qr.example?query", "https://qr.example#token"} {
		t.Setenv("JEND_QR_WEB_ORIGIN", origin)
		if _, err := legacyQROrigin(); err == nil {
			t.Fatalf("accepted untrusted or malformed origin %q", origin)
		}
	}
}

// Run each invocation with clean Cobra flags. A failed backend must never
// print a code, start another transport or return a successful exit status.
func TestUnavailableCloudCLI(t *testing.T) {
	if os.Getenv("JEND_TEST_CLOUD_CLI") == "1" {
		rootCmd.PersistentPreRun = nil
		rootCmd.PersistentPreRunE = nil
		rootCmd.SetArgs(os.Args[3:])
		main()
		return
	}
	signal := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer signal.Close()
	for _, test := range []struct{ args, want string }{
		{"send --s3 --incognito --text synthetic", "JEND_S3_BUCKET"},
		{"receive --incognito s3v1-abcdefghijklmnopqrstuvwxyz", "JEND_S3_BUCKET"},
		{"send --incognito --qr --qr-mode cloud --text synthetic", "failed to connect to signaler"},
		{"receive --incognito --qr --qr-mode cloud", "jend https receive"},
		{"connect --qr --qr-mode cloud", "jend chat"},
		{"connect --qr --qr-mode invalid", "--qr-mode must be"},
		{"connect --qr-mode cloud", "requires --qr"},
	} {
		t.Run(test.args, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, os.Args[0], append([]string{"-test.run=^TestUnavailableCloudCLI$", "--", "--headless"}, strings.Fields(test.args)...)...)
			cmd.Dir = t.TempDir()
			cmd.Env = append(os.Environ(), "JEND_TEST_CLOUD_CLI=1", "HOME="+cmd.Dir, "USERPROFILE="+cmd.Dir, "JEND_MQTT_ENDPOINT=", "JEND_IOT_ENDPOINT=", "JEND_QR_WEB_ORIGIN=", "JEND_IDENTITY_POOL_ID=", "JEND_S3_BUCKET=", "JEND_SIGNAL_URL=ws"+strings.TrimPrefix(signal.URL, "http"), "AWS_ENDPOINT_URL="+signal.URL)
			out, err := cmd.CombinedOutput()
			if err == nil || !strings.Contains(string(out), test.want) || strings.Contains(string(out), "Code:") || strings.Contains(string(out), "Uploaded") {
				t.Fatalf("unexpected result: %v %q", err, out)
			}
		})
	}
}
