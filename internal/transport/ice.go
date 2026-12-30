package transport

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strings"

	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/discovery"
	"github.com/pion/ice/v2"
	"github.com/pion/webrtc/v3"
)

const StunServer = config.DefaultSTUNServer

// TurnCredentials represents the ephemeral credentials returned by the TURN Auth API.
type TurnCredentials struct {
	Username string   `json:"username"`
	Password string   `json:"password"`
	TTL      int      `json:"ttl"`
	URIs     []string `json:"uris"`
}

// CustomTurnConfig holds user-provided TURN credentials
type CustomTurnConfig struct {
	URL      string
	Username string
	Password string
}

func turnURL(uri, username, password string) (*ice.URL, error) { //nolint:staticcheck
	if !strings.HasPrefix(uri, "turn:") && !strings.HasPrefix(uri, "turns:") {
		return nil, fmt.Errorf("expected turn: or turns: relay URL")
	}
	url, err := ice.ParseURL(uri) //nolint:staticcheck
	if err != nil {
		return nil, fmt.Errorf("invalid TURN relay URL")
	}
	url.Username, url.Password = username, password
	return url, nil
}

// Native ICE uses the same short-lived credentials and validation as web
// transfers. Private signalers must explicitly opt into a TURN issuer.
func hostedNativeTURN() bool {
	return os.Getenv("JEND_NATIVE_SIGNAL_URL") == "" &&
		HostedICE(false)
}

func nativeICEConfig(ctx context.Context, customTurn *CustomTurnConfig) (*ice.AgentConfig, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	servers, err := webRTCConfiguration(ctx, hostedNativeTURN(), customTurn)
	if err != nil {
		return nil, err
	}
	cfg := &ice.AgentConfig{
		MulticastDNSMode: ice.MulticastDNSModeDisabled,
		NetworkTypes:     []ice.NetworkType{ice.NetworkTypeUDP4, ice.NetworkTypeUDP6},
		IPFilter: func(ip net.IP) bool {
			addr, ok := netip.AddrFromSlice(ip)
			return ok && discovery.AutomaticIP(addr)
		},
	}
	if servers.ICETransportPolicy == webrtc.ICETransportPolicyRelay {
		// TURN over TCP/TLS still provides a relayed UDP candidate. Neither
		// local listening sockets nor active direct TCP are needed here.
		cfg.CandidateTypes = []ice.CandidateType{ice.CandidateTypeRelay}
		cfg.DisableActiveTCP = true
	} else {
		cfg.CandidateTypes = []ice.CandidateType{ice.CandidateTypeHost, ice.CandidateTypeServerReflexive, ice.CandidateTypeRelay}
		cfg.NetworkTypes = append(cfg.NetworkTypes, ice.NetworkTypeTCP4, ice.NetworkTypeTCP6)
	}
	for _, server := range servers.ICEServers {
		for _, uri := range server.URLs {
			if strings.HasPrefix(uri, "stun:") {
				stunURL, err := ice.ParseURL(uri) //nolint:staticcheck
				if err != nil {
					return nil, fmt.Errorf("invalid STUN URL")
				}
				cfg.Urls = append(cfg.Urls, stunURL)
				continue
			}
			password, _ := server.Credential.(string)
			relay, err := turnURL(uri, server.Username, password)
			if err != nil {
				return nil, err
			}
			cfg.Urls = append(cfg.Urls, relay)
		}
	}
	return cfg, nil
}

// NewICEAgent creates an ICE agent. The owner closes the agent or its ICE connection.
func NewICEAgent(ctx context.Context, _ bool, customTurn *CustomTurnConfig) (*ice.Agent, error) {
	cfg, err := nativeICEConfig(ctx, customTurn)
	if err != nil {
		return nil, err
	}
	if !cfg.DisableActiveTCP {
		if listener, err := net.ListenTCP("tcp", &net.TCPAddr{}); err == nil {
			cfg.TCPMux = ice.NewTCPMuxDefault(ice.TCPMuxParams{Listener: listener})
		}
	}
	agent, err := ice.NewAgent(cfg)
	if err != nil {
		if cfg.TCPMux != nil {
			_ = cfg.TCPMux.Close()
		}
		return nil, fmt.Errorf("failed to create ICE agent: %w", err)
	}

	// Pion does not own a supplied mux. This one is private to this agent.
	if tcpMux := cfg.TCPMux; tcpMux != nil {
		if err := agent.OnConnectionStateChange(func(state ice.ConnectionState) {
			if state == ice.ConnectionStateClosed {
				_ = tcpMux.Close()
			}
		}); err != nil {
			_ = tcpMux.Close()
			_ = agent.Close()
			return nil, err
		}
	}
	return agent, nil
}
