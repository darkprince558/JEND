package transport

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/pion/webrtc/v3"
)

const webTURNAuth = "https://www.jend.app/api/turn"

// A custom signaler must not trigger requests to the public JEND service.
// Local fixtures can provide their own HTTP endpoint on the loopback interface.
func webTURNEndpoint(hosted bool) string {
	endpoint, override := os.LookupEnv("JEND_TURN_AUTH_URL")
	if !override && hosted {
		return webTURNAuth
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return ""
	}
	addr, _ := netip.ParseAddr(u.Hostname())
	if u.Scheme == "https" || (u.Scheme == "http" && (addr.IsLoopback() || u.Hostname() == "localhost")) {
		return endpoint
	}
	return ""
}

var webRelayURI = regexp.MustCompile(`^turns?:([a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(:[0-9]{1,5})?(\?transport=(tcp|udp))?$`)

func validWebRelay(uri string) bool {
	if !webRelayURI.MatchString(uri) || (strings.HasPrefix(uri, "turns:") && strings.HasSuffix(uri, "=udp")) {
		return false
	}
	relay, err := turnURL(uri, "", "")
	return err == nil && relay.Port > 0 && relay.Port <= 65535
}

func fetchWebTURN(ctx context.Context, endpoint string) *webrtc.ICEServer {
	if endpoint == "" {
		return nil
	}
	client := http.Client{
		Timeout:       3500 * time.Millisecond,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	const limit = 16 << 10
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	var creds TurnCredentials
	if err != nil || len(body) > limit || json.Unmarshal(body, &creds) != nil ||
		strings.TrimSpace(creds.Username) == "" || strings.TrimSpace(creds.Password) == "" ||
		creds.TTL < 60 || creds.TTL > 86400 || len(creds.URIs) > 16 {
		return nil
	}
	server := webrtc.ICEServer{Username: creds.Username, Credential: creds.Password}
	for _, uri := range creds.URIs {
		if validWebRelay(uri) {
			server.URLs = append(server.URLs, uri)
		}
	}
	if len(server.URLs) == 0 {
		return nil
	}
	return &server
}

// Retain direct ICE when the credential service is unavailable. An explicit
// relay is authoritative: never substitute another provider or expose its
// password in an error message.
func webRTCConfiguration(ctx context.Context, hosted bool, custom *CustomTurnConfig) (webrtc.Configuration, error) {
	var relay *webrtc.ICEServer
	if custom != nil && custom.URL != "" {
		if !validWebRelay(custom.URL) || custom.Username == "" || custom.Password == "" {
			return webrtc.Configuration{}, errors.New("invalid custom TURN URL or missing credentials")
		}
		relay = &webrtc.ICEServer{URLs: []string{custom.URL}, Username: custom.Username, Credential: custom.Password}
	} else {
		relay = fetchWebTURN(ctx, webTURNEndpoint(hosted))
	}
	if err := ctx.Err(); err != nil {
		return webrtc.Configuration{}, err
	}
	var cfg webrtc.Configuration
	if os.Getenv("JEND_RELAY_ONLY") == "true" {
		if relay == nil {
			return cfg, errors.New("relay-only mode requires a working TURN service")
		}
		cfg.ICETransportPolicy = webrtc.ICETransportPolicyRelay
	} else {
		cfg.ICEServers = []webrtc.ICEServer{{URLs: []string{StunServer, "stun:stun1.l.google.com:19302"}}}
	}
	if relay != nil {
		cfg.ICEServers = append(cfg.ICEServers, *relay)
	}
	return cfg, nil
}

// Prepare ICE before subscribing to MQTT so fetching credentials does not
// delay registering a peer while its first candidates arrive. For long-lived
// QR rooms refresh on later offers before the minimum accepted TTL (60s).
type mqttICEResult struct {
	cfg     webrtc.Configuration
	refresh time.Time
}

func mqttWebRTCConfiguration(ctx context.Context) (mqttICEResult, error) {
	refresh := time.Now().Add(45 * time.Second)
	cfg, err := webRTCConfiguration(ctx, os.Getenv("JEND_MQTT_ENDPOINT") == "", nil)
	return mqttICEResult{cfg, refresh}, err
}

func (c mqttICEResult) peer(ctx context.Context) (*webrtc.PeerConnection, error) {
	if time.Now().After(c.refresh) {
		next, err := mqttWebRTCConfiguration(ctx)
		if err != nil {
			return nil, err
		}
		c = next
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return webrtc.NewPeerConnection(c.cfg)
}

// TunnelConfiguration shares the browser transfer TURN policy with the CLI.
func TunnelConfiguration(ctx context.Context, hosted bool) (webrtc.Configuration, error) {
	return webRTCConfiguration(ctx, hosted, nil)
}
