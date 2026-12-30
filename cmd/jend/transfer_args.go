package main

import (
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/core"
	"github.com/spf13/cobra"
)

// Validate before Cobra runs the background update check or starts a transfer.
func validateTransfer(cmd *cobra.Command, qr bool, mode string, limit int, expire time.Duration) error {
	if timeout <= 0 {
		return fmt.Errorf("--timeout must be positive, for example 10m")
	}
	if port, err := strconv.ParseUint(flagPort, 10, 16); err != nil || port == 0 {
		return fmt.Errorf("--port must be a number from 1 to 65535")
	}
	if !qr && qrOptionsSet(cmd) {
		return fmt.Errorf("QR options require --qr")
	}
	if mode != "local" && mode != "cloud" {
		return fmt.Errorf("--qr-mode must be local or cloud")
	}
	if limit < 0 || expire < 0 {
		return fmt.Errorf("--qr-limit and --qr-expire must be non-negative (0 disables the limit)")
	}
	if mode == "cloud" && (cmd.Flags().Changed("qr-ip") || cmd.Flags().Changed("port")) {
		return fmt.Errorf("--qr-ip and --port only apply to local QR transfers")
	}
	if err := validateQRTLS(mode); err != nil {
		return err
	}
	if cmd.Flags().Changed("qr-ip") {
		addrs, err := net.InterfaceAddrs()
		if err != nil {
			return fmt.Errorf("checking local addresses: %w", err)
		}
		if !assignedIP(qrIP, addrs) {
			return fmt.Errorf("--qr-ip must be a Wi-Fi, Ethernet or Tailscale IP assigned to this computer")
		}
	}
	return nil
}

func qrOptionsSet(cmd *cobra.Command) bool {
	f := cmd.Flags()
	return f.Changed("qr-insecure-http") || f.Changed("qr-cert") || f.Changed("qr-key") || f.Changed("qr-host") || f.Changed("qr-mode") || f.Changed("qr-expire") || f.Changed("qr-limit") || f.Changed("qr-ip")
}

func validateDownloadLimit(mode string, limit int) error {
	if mode == "cloud" && limit > 0 {
		return fmt.Errorf("cloud downloads do not support --qr-limit. Use local mode or set --qr-expire")
	}
	return nil
}

func validateSend(cmd *cobra.Command, args []string) error {
	if loopbackOnly && (!headless || useQR || useWeb || useS3 || directBind != "" || relayURL != "") {
		return fmt.Errorf("--loopback requires a native headless send without a relay or direct bind")
	}
	if err := checkPair(cmd, args); err != nil {
		return err
	}
	if qrMode == "cloud" && !cmd.Flags().Changed("qr-limit") {
		qrLimit = 0 // Cloud downloads have no count limit.
	}
	if err := validateTransfer(cmd, useQR, qrMode, qrLimit, qrExpire); err != nil {
		return err
	}
	if err := validateDownloadLimit(qrMode, qrLimit); err != nil {
		return err
	}
	if (useQR && useWeb) || (useS3 && (useQR || useWeb)) {
		return fmt.Errorf("choose only one of --qr, --web and --s3")
	}
	if forceTar && forceZip {
		return fmt.Errorf("choose either --tar or --zip")
	}
	if cmd.Flags().Changed("text") {
		if len(args) != 0 || textContent == "" {
			return fmt.Errorf("use --text with non-empty text and no file paths")
		}
		if !useQR && !useWeb && !useS3 && len(textContent) > config.MaxTextSize {
			return fmt.Errorf("direct text exceeds 1 MiB. Send a file instead")
		}
	}
	for i, path := range args {
		info, err := os.Stat(path)
		if err != nil {
			if pathErr, ok := err.(*os.PathError); ok {
				err = pathErr.Err
			}
			return fmt.Errorf("cannot send %q: %w", path, err)
		}
		// Archive paths are relative to filepath.Dir(path). A trailing
		// separator otherwise drops the top-level directory from the bundle.
		if info.IsDir() {
			root := len(filepath.VolumeName(path)) + 1
			for len(path) > root && os.IsPathSeparator(path[len(path)-1]) {
				path = path[:len(path)-1]
			}
			args[i] = path
		} else if !info.Mode().IsRegular() {
			return fmt.Errorf("expected a regular file or directory, got %q", path)
		}
	}
	if useQR && qrMode == "local" {
		return checkLocalQRAccess()
	}
	return nil
}

func validateReceive(cmd *cobra.Command, args []string) error {
	if receiveWeb && (recUseQR || directBind != "" || cmd.Flags().Changed("host") || len(args) != 1) {
		return fmt.Errorf("use --web with one web transfer code and no direct-host or QR options")
	}
	if err := checkPair(cmd, args); err != nil {
		return err
	}
	if err := validateTransfer(cmd, recUseQR, recQRMode, recQRLimit, recQRExpire); err != nil {
		return err
	}
	if recUseQR && (len(args) != 0 || cmd.Flags().Changed("host")) {
		return fmt.Errorf("--qr opens a browser upload page. To join a sender use 'jend receive CODE' without --qr")
	}
	if len(args) > 1 || (len(args) == 1 && strings.TrimSpace(args[0]) == "") {
		return fmt.Errorf("provide one transfer code, for example 'jend receive CODE'")
	}
	if len(args) == 0 && !recUseQR && (headless || cmd.Flags().Changed("host")) {
		return fmt.Errorf("provide a transfer code or use --qr for browser uploads")
	}
	if outputDir == "" {
		return fmt.Errorf("--dir requires an output directory")
	}
	if concurrency <= 0 {
		return fmt.Errorf("--concurrency must be positive")
	}
	if cmd.Flags().Changed("host") {
		host, err := directHost(recHost)
		if err != nil {
			return err
		}
		recHost = host
	}
	if recUseQR && recQRMode == "local" {
		return checkLocalQRAccess()
	}
	return nil
}

// QR URLs need IPv6 brackets. ExplicitAddress accepts either form and will
// preserve scope IDs, including Windows interface indexes.
func directHost(raw string) (string, error) {
	host := strings.TrimSpace(raw)
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
	}
	if addr, err := netip.ParseAddr(host); err == nil && addr.Is6() && !strings.ContainsAny(addr.Zone(), "[]:/\\") && strings.IndexFunc(addr.Zone(), unicode.IsControl) < 0 {
		return "[" + addr.String() + "]", nil
	}
	if host == "" || strings.ContainsAny(host, ":/\\[]?#@%") || strings.IndexFunc(host, unicode.IsSpace) >= 0 || strings.IndexFunc(host, unicode.IsControl) >= 0 {
		return "", fmt.Errorf("--host expects a hostname or IP address. Specify the port separately with --port")
	}
	return host, nil
}

// Only advertise an address owned by this computer. A remote address could
// disclose the secret link to another server when scanned.
func assignedIP(raw string, addrs []net.Addr) bool {
	ip, err := netip.ParseAddr(raw)
	if err != nil || !ip.IsGlobalUnicast() || ip.Zone() != "" {
		return false
	}
	for _, address := range addrs {
		if network, ok := address.(*net.IPNet); ok && network.IP.Equal(net.IP(ip.AsSlice())) {
			return true
		}
	}
	return false
}

func plainQRHost() (string, error) {
	if qrIP != "" {
		return directHost(qrIP)
	}
	host, err := core.GetLocalIP()
	if err != nil || host == "" {
		return "", fmt.Errorf("no local IPv4 address found. Select a local address with --qr-ip or use --qr-mode cloud")
	}
	return host, nil
}

// Never consume redirected stdin when the user explicitly chose a source.
func sendInput(paths []string, text string, stdin *os.File, direct bool) (string, error) {
	if len(paths) > 0 || text != "" {
		return text, nil
	}
	info, err := stdin.Stat()
	if err != nil {
		return "", fmt.Errorf("checking stdin: %w", err)
	}
	if info.Mode()&os.ModeCharDevice != 0 {
		return "", nil // Interactive menu or headless missing-input error.
	}
	return readTransferText(stdin, direct)
}

func readTransferText(r io.Reader, direct bool) (string, error) {
	if direct {
		r = io.LimitReader(r, config.MaxTextSize+1)
	}
	data, err := io.ReadAll(r)
	if err != nil {
		return "", fmt.Errorf("reading stdin: %w", err)
	}
	if direct && len(data) > config.MaxTextSize {
		return "", fmt.Errorf("direct text exceeds 1 MiB. Send a file instead")
	}
	if len(data) == 0 {
		return "", fmt.Errorf("empty stdin. Provide a path, --text or non-empty piped input")
	}
	return string(data), nil
}
