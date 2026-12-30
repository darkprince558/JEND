package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/darkprince558/jend/internal/core"
)

func TestQRConsent(t *testing.T) {
	for _, answer := range []string{"\n", "", "y\n", "yes\n", "http\n", "HTTP please\n", "HTTP\n"} {
		var message bytes.Buffer
		if confirmHTTP(strings.NewReader(answer), &message) != (answer == "HTTP\n") || !strings.Contains(message.String(), "Unencrypted HTTP") {
			t.Errorf("unexpected QR HTTP consent for %q", answer)
		}
	}
}

func TestQRLocalDefaults(t *testing.T) {
	if qrLimit != 1 || recQRLimit != 1 || qrExpire != 5*time.Minute || recQRExpire != 5*time.Minute || qrInsecureHTTP {
		t.Fatal("expected one share for five minutes and no plaintext consent")
	}
}

func TestQRHTTPSConfig(t *testing.T) {
	oldCert, oldKey, oldHost, oldIP, oldConfig, oldHTTP := qrCert, qrKey, qrHost, qrIP, qrTLS, qrInsecureHTTP
	t.Cleanup(func() {
		qrCert, qrKey, qrHost, qrIP, qrTLS, qrInsecureHTTP = oldCert, oldKey, oldHost, oldIP, oldConfig, oldHTTP
	})
	// Reuse the standard library's loopback fixture certificate.
	fixture := httptest.NewTLSServer(http.NotFoundHandler())
	pair := fixture.TLS.Certificates[0]
	fixture.Close()
	dir := t.TempDir()
	write := func(name string, der []byte, kind string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	der, err := x509.MarshalPKCS8PrivateKey(pair.PrivateKey)
	if err != nil {
		t.Fatal(err)
	}
	qrHost, qrIP, qrInsecureHTTP = "127.0.0.1", "", false
	qrCert = write("fixture.pem", pair.Certificate[0], "CERTIFICATE")
	qrKey = write("key.pem", der, "PRIVATE KEY")
	if err := validateQRTLS("local"); err != nil {
		t.Fatal(err)
	}
	if qrTLS == nil || qrTLS.MinVersion < tls.VersionTLS12 {
		t.Fatal("expected HTTPS")
	}
	if err := authorizeLocalQR(); err != nil {
		t.Fatal(err)
	}
	for _, url := range []string{
		core.NewQRServer(core.QRServerConfig{TLS: qrTLS}).URL(qrHost),
		core.NewQRUploadServer(core.QRUploadServerConfig{TLS: qrTLS}).URL(qrHost),
	} {
		if !strings.HasPrefix(url, "https://127.0.0.1:") {
			t.Fatal("local QR did not advertise HTTPS")
		}
	}
	server := httptest.NewUnstartedServer(http.NotFoundHandler())
	server.TLS = qrTLS
	server.StartTLS()
	defer server.Close()
	resp, err := server.Client().Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.TLS == nil || len(resp.TLS.VerifiedChains) == 0 {
		t.Fatal("expected verified TLS connection")
	}
	qrHost = "unrelated.invalid"
	if validateQRTLS("local") == nil || qrTLS != nil {
		t.Fatal("mismatched hostname retained TLS settings")
	}
}
