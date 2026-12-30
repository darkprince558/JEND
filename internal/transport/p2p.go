package transport

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/darkprince558/jend/internal/discovery"
	"github.com/darkprince558/jend/internal/signaling"
	mqtt "github.com/eclipse/paho.mqtt.golang"
	"github.com/pion/ice/v2"
)

// Signaler abstracts the signaling channel (MQTT)
type Signaler interface {
	Subscribe(topic string, handler mqtt.MessageHandler) error
	Publish(topic string, payload []byte) error
}

var NewAgentFunc = NewICEAgent

// P2PManager handles the establishment of a P2P connection via ICE and a signaling channel
type P2PManager struct {
	subscribe  func(func([]byte)) error
	publish    func([]byte) error
	Agent      *ice.Agent
	TurnConfig *CustomTurnConfig
}

// NewP2PManager creates a manager for a specific transfer session
func NewP2PManager(sig Signaler, code string, turnCfg *CustomTurnConfig) *P2PManager {
	return &P2PManager{
		subscribe: func(handle func([]byte)) error {
			return sig.Subscribe("jend/signal/"+code, func(_ mqtt.Client, msg mqtt.Message) { handle(msg.Payload()) })
		},
		publish:    func(b []byte) error { return sig.Publish("jend/signal/"+code, b) },
		TurnConfig: turnCfg,
	}
}

// EstablishConnection performs the ICE handshake to setup a P2P connection.
// It acts as the Offerer if isOfferer is true (Receiver role), otherwise as Answerer (Sender role).
func (m *P2PManager) EstablishConnection(ctx context.Context, isOfferer bool) (net.PacketConn, error) {
	// 1. Create ICE Agent
	agent, err := NewAgentFunc(ctx, isOfferer, m.TurnConfig)
	if err != nil {
		return nil, err
	}
	m.Agent = agent

	connected := false
	defer func() {
		if !connected {
			_ = agent.Close()
		}
	}()

	relayOnly := os.Getenv("JEND_RELAY_ONLY") == "true"
	localType, peerType := signaling.TypeOffer, signaling.TypeAnswer
	connect := agent.Dial
	if !isOfferer {
		localType, peerType = peerType, localType
		connect = agent.Accept
	}

	// Keep credentials together. A partial message must never block
	// cancellation or get paired with a different message's password.
	credentials := make(chan signaling.SignalMessage, 1)
	err = m.subscribe(func(data []byte) {
		var peer signaling.SignalMessage
		if ctx.Err() != nil || json.Unmarshal(data, &peer) != nil || peer.Type != peerType {
			return
		}
		if peer.Ufrag != "" && peer.Pwd != "" {
			select {
			case credentials <- peer:
			default:
			}
		}
		if peer.Candidate != "" {
			c, err := ice.UnmarshalCandidate(peer.Candidate)
			if err != nil {
				return
			}
			ip, err := netip.ParseAddr(c.Address())
			if err == nil && discovery.AutomaticIP(ip) {
				// Pion accepts trickled candidates before the checks begin.
				_ = agent.AddRemoteCandidate(c)
			}
		}
	})
	if err != nil {
		return nil, fmt.Errorf("signaling subscription failed: %w", err)
	}

	publish := func(msg signaling.SignalMessage) error {
		msg.Type = localType
		payload, err := json.Marshal(msg)
		if err != nil {
			return err
		}
		return m.publish(payload)
	}
	if err := agent.OnCandidate(func(c ice.Candidate) {
		if c != nil && ctx.Err() == nil {
			candidate := c.Marshal()
			if relayOnly {
				if c.Type() != ice.CandidateTypeRelay {
					return
				}
				candidate, _, _ = strings.Cut(candidate, " raddr ")
			}
			if err := publish(signaling.SignalMessage{Candidate: candidate}); err != nil && ctx.Err() == nil {
				fmt.Println("Warning: ICE candidate publication failed")
			}
		}
	}); err != nil {
		return nil, err
	}

	ufrag, pwd, err := agent.GetLocalUserCredentials()
	if err != nil {
		return nil, err
	}
	local := signaling.SignalMessage{Ufrag: ufrag, Pwd: pwd}
	if isOfferer {
		if err := publish(local); err != nil {
			return nil, fmt.Errorf("publish ICE offer: %w", err)
		}
	}

	// An MQTT host may still be subscribing when the first offer arrives. Retry
	// the same offer twice without creating another ICE agent or session.
	var retry <-chan time.Time
	if isOfferer {
		retry = time.After(2 * time.Second)
	}
	var peer signaling.SignalMessage
	for retries := 0; peer.Ufrag == ""; {
		select {
		case peer = <-credentials:
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-retry:
			if err := publish(local); err != nil {
				return nil, fmt.Errorf("retry ICE offer: %w", err)
			}
			retries++
			retry = nil
			if retries < 2 {
				retry = time.After(2 * time.Second)
			}
		}
	}
	if !isOfferer {
		if err := publish(local); err != nil {
			return nil, fmt.Errorf("publish ICE answer: %w", err)
		}
	}

	// Signaling messages are not retained. Gather only after both peers have
	// subscribed so a sender started earlier doesn't lose its candidates.
	if err := agent.GatherCandidates(); err != nil {
		return nil, err
	}
	conn, err := connect(ctx, peer.Ufrag, peer.Pwd)
	if err != nil {
		return nil, fmt.Errorf("ICE checks failed: %w", err)
	}
	connected = true
	return &IcePacketConn{Conn: conn}, nil
}

// SelectedRoute describes the nominated pair, not merely configured servers.
func (m *P2PManager) SelectedRoute() string {
	if m.Agent != nil {
		pair, err := m.Agent.GetSelectedCandidatePair()
		if err == nil && pair != nil && pair.Local != nil && pair.Remote != nil {
			return iceRoute(pair.Local.Type(), pair.Remote.Type())
		}
	}
	return "ICE connected (relay status unknown)"
}

func iceRoute(local, remote ice.CandidateType) string {
	if local == ice.CandidateTypeRelay || remote == ice.CandidateTypeRelay {
		return "ICE selected a TURN relay"
	}
	return "ICE connected without a TURN relay"
}

// IcePacketConn wraps *ice.Conn to satisfy net.PacketConn.
type IcePacketConn struct {
	*ice.Conn
}

func (c *IcePacketConn) ReadFrom(p []byte) (n int, addr net.Addr, err error) {
	n, err = c.Read(p)
	return n, c.RemoteAddr(), err
}

func (c *IcePacketConn) WriteTo(p []byte, addr net.Addr) (n int, err error) {
	return c.Write(p)
}
