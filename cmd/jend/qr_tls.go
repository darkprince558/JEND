package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"golang.org/x/term"
)

var qrCert, qrKey, qrHost string
var qrTLS *tls.Config
var qrInsecureHTTP bool

const localQRExpiry = 5 * time.Minute

var errQRTransport = errors.New("local QR requires HTTPS. Supply --qr-cert and --qr-key, or use the JEND web transfer page. Only for non-sensitive data on a trusted network, explicitly select --qr-insecure-http")

func registerQRTransport(cmd *cobra.Command) {
	f := cmd.Flags()
	f.BoolVar(&qrInsecureHTTP, "qr-insecure-http", false, "Allow unencrypted local QR on a trusted network for this transfer")
	f.StringVar(&qrCert, "qr-cert", "", "HTTPS certificate chain trusted by your phone")
	f.StringVar(&qrKey, "qr-key", "", "Private key file for --qr-cert")
	f.StringVar(&qrHost, "qr-host", "", "DNS name covered by --qr-cert that resolves to this machine")
}
func validateQRTLS(mode string) error {
	qrTLS = nil
	if qrInsecureHTTP && (mode != "local" || qrCert != "" || qrKey != "" || qrHost != "") {
		return errors.New("--qr-insecure-http is for local QR only and cannot be combined with HTTPS settings")
	}
	if qrCert == "" && qrKey == "" && qrHost == "" {
		return nil
	}
	if mode != "local" || qrCert == "" || qrKey == "" || qrHost != "" && qrIP != "" {
		return errors.New("local HTTPS requires both --qr-cert and --qr-key. Choose --qr-host or --qr-ip")
	}
	pair, err := tls.LoadX509KeyPair(qrCert, qrKey)
	if err != nil {
		return err
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return err
	}
	host, err := localQRHost()
	if err != nil {
		return err
	}
	if err = leaf.VerifyHostname(strings.Trim(host, "[]")); err != nil {
		return err
	}
	if time.Now().Before(leaf.NotBefore) || time.Now().After(leaf.NotAfter) {
		return errors.New("QR HTTPS certificate is outside its validity window")
	}
	qrTLS = &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12}
	return nil
}
func localQRHost() (string, error) {
	if qrHost != "" {
		return directHost(qrHost)
	}
	return plainQRHost()
}

// Only an actual interactive terminal may approve plaintext without a flag.
// Neither a redirected file nor the upload approval flag grants consent.
func checkLocalQRAccess() error {
	if qrTLS != nil || qrInsecureHTTP || (!headless && term.IsTerminal(int(os.Stdin.Fd()))) {
		return nil
	}
	return errQRTransport
}

func confirmHTTP(in io.Reader, out io.Writer) bool {
	if _, err := fmt.Fprint(out, "No HTTPS certificate configured. For HTTPS, supply --qr-cert and --qr-key.\n"+
		"Unencrypted HTTP can expose the private link and file contents to others on the network.\n"+
		"Type HTTP to allow this once for non-sensitive data, or press Enter to cancel: "); err != nil {
		return false
	}
	var answer string
	_, err := fmt.Fscanln(in, &answer)
	return err == nil && answer == "HTTP"
}

// Check again after the wizard because it can select local QR without --qr.
func authorizeLocalQR() error {
	if err := checkLocalQRAccess(); err != nil {
		return err
	}
	if qrTLS == nil && !qrInsecureHTTP {
		if !confirmHTTP(os.Stdin, os.Stderr) {
			return errors.New("local QR cancelled before sharing")
		}
		qrInsecureHTTP = true
	}
	return nil
}
