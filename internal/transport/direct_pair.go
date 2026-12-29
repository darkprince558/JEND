package transport

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"strings"

	"github.com/quic-go/quic-go"
)

// DirectPair restricts the local UDP socket and the peer to literal addresses.
// Matching an address range does not prove Tailscale identity or a direct path.
type DirectPair struct{ local, peer netip.Addr }

func NewDirectPair(local, peer string) (*DirectPair, error) {
	parse := func(s string) (netip.Addr, error) {
		if strings.HasPrefix(s, "[") && strings.HasSuffix(s, "]") {
			s = s[1 : len(s)-1]
		}
		ip, err := netip.ParseAddr(s)
		if err != nil || ip.Zone() != "" {
			return netip.Addr{}, errors.New("direct binding needs two numeric IP addresses")
		}
		return ip.Unmap(), nil
	}
	l, err := parse(local)
	if err != nil {
		return nil, err
	}
	r, err := parse(peer)
	if err != nil {
		return nil, err
	}
	tail := func(ip netip.Addr) bool {
		return netip.MustParsePrefix("100.64.0.0/10").Contains(ip) || netip.MustParsePrefix("fd7a:115c:a1e0::/48").Contains(ip)
	}
	tailPair := tail(l) && tail(r) && l != r
	loopPair := l.IsLoopback() && r.IsLoopback()
	if l.BitLen() != r.BitLen() || (!tailPair && !loopPair) {
		return nil, errors.New("use distinct Tailscale IPs in the same address family or two loopback addresses for local tests")
	}
	return &DirectPair{l, r}, nil
}

func (p *DirectPair) Allows(addr net.Addr) bool {
	u, ok := addr.(*net.UDPAddr)
	return ok && u != nil && u.AddrPort().Addr().Unmap() == p.peer
}

// A 1280-byte tunnel MTU must also accommodate IP and UDP headers.
// Start at QUIC's minimum and let normal path MTU discovery probe upward.
func directPairQUICConfig() *quic.Config {
	cfg := getQuicConfig()
	cfg.InitialPacketSize = 1200
	return cfg
}

func (p *DirectPair) Listen(port string) (QUICListener, error) {
	n, err := strconv.ParseUint(port, 10, 16)
	if err != nil || n == 0 {
		return nil, errors.New("invalid direct port")
	}
	cfg, err := generateTLSConfig()
	if err != nil {
		return nil, err
	}
	return quic.ListenAddr(netip.AddrPortFrom(p.local, uint16(n)).String(), cfg, directPairQUICConfig())
}

func (p *DirectPair) Dial(ctx context.Context, address string) (*quic.Conn, error) {
	remote, err := netip.ParseAddrPort(address)
	if err != nil || remote.Addr() != p.peer || remote.Port() == 0 {
		return nil, errors.New("direct peer address changed")
	}
	sock, err := net.ListenUDP("udp", net.UDPAddrFromAddrPort(netip.AddrPortFrom(p.local, 0)))
	if err != nil {
		return nil, err
	}
	conn, err := quic.Dial(ctx, sock, net.UDPAddrFromAddrPort(remote), getTLSConfig(), directPairQUICConfig())
	if err != nil {
		_ = sock.Close()
		return nil, err
	}
	context.AfterFunc(conn.Context(), func() { _ = sock.Close() })
	return conn, nil
}
