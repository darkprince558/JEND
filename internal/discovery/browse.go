package discovery

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"time"
)

// FindSender returns the preferred candidate for callers using the default port.
func FindSender(code string, timeout time.Duration) (string, error) {
	addrs, err := FindSenders(context.Background(), code, "9000", timeout)
	if err != nil {
		return "", err
	}
	return addrs[0], nil
}

// FindSenders returns candidates for a single connection attempt. Refresh
// interfaces on each call so a resume after changing Wi-Fi can rediscover.
func FindSenders(ctx context.Context, code, port string, timeout time.Duration) ([]string, error) {
	addrs, err := findSenderMDNS(ctx, code, timeout)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err == nil {
		return addrs, nil
	}

	localIP, err := getLocalIPForScan()
	ip, parseErr := netip.ParseAddr(localIP)
	if err != nil || parseErr != nil || !ip.IsPrivate() {
		return nil, fmt.Errorf("no private IPv4 LAN for local discovery")
	}
	result, err := ScanSubnet(localIP, ScanListenerPort, ComputeHash(code))
	if err != nil {
		return nil, err
	}
	// The legacy probe confirms only the code hash. Its TCP discovery
	// port is not the sender's UDP transfer port. Use the CLI setting.
	addr, err := ExplicitAddress(result.IP, port)
	if err != nil {
		return nil, err
	}
	return []string{addr}, nil
}

// getLocalIPForScan returns the local IPv4 address for subnet scanning.
func getLocalIPForScan() (string, error) {
	conn, err := net.Dial("udp4", "8.8.8.8:80")
	if err != nil {
		return "", err
	}
	defer conn.Close()
	return conn.LocalAddr().(*net.UDPAddr).IP.String(), nil
}

func findSenderMDNS(parent context.Context, code string, timeout time.Duration) ([]string, error) {
	entries := make(chan *MDNSServiceEntry)
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()

	target := "hash=" + ComputeHash(code)
	if err := NewMDNSProvider().Browse(ctx, ServiceType, "local.", entries); err != nil {
		return nil, err
	}

	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case entry, ok := <-entries:
			if !ok {
				return nil, fmt.Errorf("mDNS browse ended")
			}
			if entry != nil && slices.Contains(entry.Text, target) {
				interfaces, _ := net.InterfaceAddrs()
				if addrs := entryAddresses(entry, interfaces); len(addrs) > 0 {
					return addrs, nil
				}
			}
		}
	}
}

// LookupCloud queries the global registry for the sender.
func LookupCloud(code string) (*RegistryItem, error) {
	client := NewRegistryClient()
	return client.Lookup(code)
}
