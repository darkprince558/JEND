package discovery

import (
	"net"
	"slices"
	"testing"
)

func TestExplicitAddress(t *testing.T) {
	for host, want := range map[string]string{
		"127.0.0.1":            "127.0.0.1:9123",
		"100.70.1.2":           "100.70.1.2:9123",
		"known-peer.test":      "known-peer.test:9123",
		"fd7a:115c:a1e0::123":  "[fd7a:115c:a1e0::123]:9123",
		"[fd7a:115c:a1e0::1]": "[fd7a:115c:a1e0::1]:9123",
		"fe80::1%12":          "[fe80::1%12]:9123",
	} {
		if got, err := ExplicitAddress(host, "9123"); err != nil || got != want {
			t.Errorf("host %q: got %q, %v, want %q", host, got, err, want)
		}
	}
	for _, host := range []string{"fe80::1", "host:1234", "::", "224.0.0.1", ""} {
		if _, err := ExplicitAddress(host, "9000"); err == nil {
			t.Errorf("accepted ambiguous host %q", host)
		}
	}
}

func TestRegistryAddress(t *testing.T) {
	for _, ip := range []string{"", "host.test", "0.0.0.0", "127.0.0.1", "::ffff:127.0.0.1",
		"10.0.0.3", "100.70.1.2", "169.254.1.2", "fe80::1%4", "fd7a:115c:a1e0::1", "ff02::1"} {
		if _, err := (RegistryItem{IP: ip, Port: 9000}).DirectAddress(); err == nil {
			t.Errorf("accepted registry IP %q", ip)
		}
	}
	for _, port := range []int{-1, 0, 65536} {
		if _, err := (RegistryItem{IP: "192.0.2.5", Port: port}).DirectAddress(); err == nil {
			t.Errorf("accepted port %d", port)
		}
	}
	if addr, err := (RegistryItem{IP: "2001:db8::5", Port: 1234}).DirectAddress(); err != nil || addr != "[2001:db8::5]:1234" {
		t.Errorf("IPv6 address = %q, %v", addr, err)
	}
}

func TestWindowsAdapterOrderAndNetworkChange(t *testing.T) {
	entry := &MDNSServiceEntry{
		Port:     9000,
		AddrIPv4: []net.IP{net.ParseIP("172.24.0.9"), net.ParseIP("100.70.1.2"), net.ParseIP("192.168.1.9"), net.ParseIP("192.168.1.9")},
		AddrIPv6: []net.IP{net.ParseIP("fe80::1"), net.ParseIP("fd7a:115c:a1e0::2"), net.ParseIP("2001:db8::9")},
	}
	_, wifi, _ := net.ParseCIDR("192.168.1.0/24")
	_, ethernet, _ := net.ParseCIDR("2001:db8::/64")
	want := []string{"192.168.1.9:9000", "172.24.0.9:9000", "[2001:db8::9]:9000"}
	if got := entryAddresses(entry, []net.Addr{wifi}); !slices.Equal(got, want) {
		t.Errorf("Wi-Fi: got %v, want %v", got, want)
	}
	if got := entryAddresses(entry, []net.Addr{ethernet}); len(got) == 0 || got[0] != want[2] {
		t.Errorf("expected IPv6 first after interface change, got %v", got)
	}
}
