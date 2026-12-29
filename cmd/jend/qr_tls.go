package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"strings"
	"time"

	"github.com/spf13/cobra"
)

var qrCert, qrKey, qrHost string
var qrTLS *tls.Config

func registerQRTransport(cmd *cobra.Command) {
	f := cmd.Flags()
	f.StringVar(&qrCert, "qr-cert", "", "HTTPS certificate chain trusted by your phone")
	f.StringVar(&qrKey, "qr-key", "", "Private key file for --qr-cert")
	f.StringVar(&qrHost, "qr-host", "", "DNS name covered by --qr-cert that resolves to this machine")
}
func validateQRTLS(mode string) error {
	qrTLS = nil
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
