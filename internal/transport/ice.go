package transport

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"time"

	"github.com/darkprince558/jend/internal/config"
	"github.com/darkprince558/jend/internal/discovery"
	"github.com/pion/ice/v2"
)

const (
	StunServer = config.DefaultSTUNServer
	AuthAPI    = config.DefaultAPIEndpoint + "/turn-auth"
)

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

// NewICEAgent creates an ICE agent. The owner closes the agent or its ICE connection.
func NewICEAgent(ctx context.Context, isControlling bool, customTurn *CustomTurnConfig) (*ice.Agent, error) {
	// 1. Configure ICE Servers
	//nolint:staticcheck // ice/v2 requires ice.URL which is deprecated
	urls := []*ice.URL{}

	// STUN
	//nolint:staticcheck // ice/v2 requires ice.URL which is deprecated in favor of stun.URI, but ice/v2 still uses it.
	stunURL, err := ice.ParseURL(StunServer)
	if err != nil {
		return nil, fmt.Errorf("failed to parse stun url: %w", err)
	}
	urls = append(urls, stunURL)

	// TURN Configuration
	if customTurn != nil && customTurn.URL != "" {
		relay, err := turnURL(customTurn.URL, customTurn.Username, customTurn.Password)
		if err != nil {
			return nil, err
		}
		urls = append(urls, relay)
	} else {
		client := &http.Client{Timeout: 5 * time.Second}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, AuthAPI, nil)
		if err != nil {
			return nil, err
		}
		if resp, err := client.Do(req); err == nil {
			defer resp.Body.Close() //nolint:errcheck
			var creds TurnCredentials
			if resp.StatusCode == http.StatusOK && json.NewDecoder(resp.Body).Decode(&creds) == nil &&
				creds.Username != "" && creds.Password != "" {
				for _, uri := range creds.URIs {
					if relay, err := turnURL(uri, creds.Username, creds.Password); err == nil {
						urls = append(urls, relay)
					}
				}
			}
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if len(urls) == 1 {
			fmt.Println("Warning: no local TURN credentials available. Trying host and STUN candidates.")
		}
	}

	// Optional passive TCP candidates.
	var tcpMux ice.TCPMux
	tcpListener, err := net.ListenTCP("tcp", &net.TCPAddr{Port: 0}) // dynamic port
	if err == nil {
		tcpMux = ice.NewTCPMuxDefault(ice.TCPMuxParams{
			Listener: tcpListener,
		})
	}

	agentCfg := &ice.AgentConfig{
		Urls:           urls,
		CandidateTypes: []ice.CandidateType{ice.CandidateTypeHost, ice.CandidateTypeServerReflexive, ice.CandidateTypeRelay},
		NetworkTypes: []ice.NetworkType{
			ice.NetworkTypeUDP4,
			ice.NetworkTypeUDP6,
			ice.NetworkTypeTCP4,
			ice.NetworkTypeTCP6,
		},
		Lite: false,
		IPFilter: func(ip net.IP) bool {
			addr, ok := netip.AddrFromSlice(ip)
			return ok && discovery.AutomaticIP(addr)
		},
	}

	if tcpMux != nil {
		agentCfg.TCPMux = tcpMux
	}

	agent, err := ice.NewAgent(agentCfg)
	if err != nil {
		if tcpListener != nil {
			_ = tcpListener.Close()
		}
		return nil, fmt.Errorf("failed to create ice agent: %w", err)
	}

	// Pion does not own a supplied mux. This one is private to this agent.
	if tcpMux != nil {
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
