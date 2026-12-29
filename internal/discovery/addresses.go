package discovery

import (
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
)

var (
	sharedIPv4 = netip.MustParsePrefix("100.64.0.0/10")
	tailnetULA = netip.MustParsePrefix("fd7a:115c:a1e0::/48")
)

// AutomaticIP rejects ambiguous routes. Shared IPv4 space can also belong
// to an ISP. Neither prefix establishes the identity of a tailnet peer.
func AutomaticIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.Zone() == "" && ip.IsGlobalUnicast() &&
		!sharedIPv4.Contains(ip) && !tailnetULA.Contains(ip)
}

// ExplicitAddress accepts names (including MagicDNS) and scoped IPv6 literals.
// Keep --port separate even when the user supplies a bracketed IPv6 address.
func ExplicitAddress(host, port string) (string, error) {
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return "", fmt.Errorf("invalid --port, expected 1 through 65535")
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		ip = ip.Unmap()
		if ip.Is6() && ip.IsLinkLocalUnicast() && ip.Zone() == "" {
			return "", fmt.Errorf("link-local IPv6 needs the receiver's interface zone (e.g. fe80::1%%12)")
		}
		if ip.IsUnspecified() || ip.IsMulticast() {
			return "", fmt.Errorf("--host must identify one peer")
		}
		host = ip.String()
	} else if host == "" || strings.ContainsAny(host, "[]:/% \t\r\n") {
		return "", fmt.Errorf("invalid --host, supply the port separately with --port")
	}
	return net.JoinHostPort(host, port), nil
}

// DirectAddress treats registry data as a hint. A remote record cannot
// redirect the receiver to loopback, private LAN services or a DNS name.
func (item RegistryItem) DirectAddress() (string, error) {
	ip, err := netip.ParseAddr(item.IP)
	ip = ip.Unmap()
	if err != nil || !AutomaticIP(ip) || ip.IsPrivate() || item.Port < 1 || item.Port > 65535 {
		return "", fmt.Errorf("unusable registry endpoint")
	}
	return netip.AddrPortFrom(ip, uint16(item.Port)).String(), nil
}

// Prefer on-link interfaces, retaining other usable addresses for failover.
// A Windows host may announce several virtual adapters before its Wi-Fi IP.
// The provider doesn't supply a receiving interface for link-local IPv6.
func entryAddresses(entry *MDNSServiceEntry, interfaces []net.Addr) []string {
	if entry.Port < 1 || entry.Port > 65535 {
		return nil
	}
	var local, other []string
	seen := make(map[netip.Addr]bool)
	for _, family := range [][]net.IP{entry.AddrIPv4, entry.AddrIPv6} {
		for _, raw := range family {
			ip, ok := netip.AddrFromSlice(raw)
			ip = ip.Unmap()
			if !ok || !AutomaticIP(ip) || seen[ip] {
				continue
			}
			seen[ip] = true
			addr := netip.AddrPortFrom(ip, uint16(entry.Port)).String()
			onLink := false
			for _, iface := range interfaces {
				if subnet, ok := iface.(*net.IPNet); ok && subnet.Contains(raw) {
					onLink = true
					break
				}
			}
			if onLink {
				local = append(local, addr)
			} else {
				other = append(other, addr)
			}
		}
	}
	return append(local, other...)
}
