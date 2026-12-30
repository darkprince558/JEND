// Package tunnel hosts interactive many-to-many WebRTC file and message sessions.
package tunnel

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/darkprince558/jend/internal/transport"
	"github.com/gorilla/websocket"
	"github.com/pion/webrtc/v3"
)

const hosted = "wss://www.jend.app/api/ws"

var codePattern = regexp.MustCompile("^[a-f0-9]{20}$")
var uuidPattern = regexp.MustCompile("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")

func randomHex(n int) string {
	b := make([]byte, n)
	// Since Go 1.24, crypto/rand.Read fills b completely or terminates the process.
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func alias(id string) string { return "Guest-" + id[:6] }

func roomCode(input, path string) (string, error) {
	if input == "" {
		return randomHex(10), nil
	}
	s := strings.TrimSpace(input)
	if u, err := url.Parse(s); err == nil && u.User == nil && u.RawQuery == "" && u.Path == path {
		addr, _ := netip.ParseAddr(u.Hostname())
		local := addr.IsLoopback() || u.Hostname() == "localhost"
		official := u.Host == "jend.app" || u.Host == "www.jend.app"
		params, err := url.ParseQuery(u.Fragment)
		if err == nil && len(params["code"]) == 1 && ((u.Scheme == "https" && (local || official)) || (u.Scheme == "http" && local)) {
			s = params.Get("code")
		}
	}
	s = strings.ToLower(s)
	if !codePattern.MatchString(s) {
		return "", errors.New("expected a 20-character room code or corresponding invite link")
	}
	return s, nil
}

func endpoint() (string, error) {
	s := os.Getenv("JEND_TUNNEL_URL")
	if s == "" {
		return hosted, nil
	}
	u, err := url.Parse(s)
	if err == nil && u.User == nil && u.Hostname() != "" && u.Fragment == "" {
		addr, _ := netip.ParseAddr(u.Hostname())
		if u.Scheme == "wss" || (u.Scheme == "ws" && (addr.IsLoopback() || u.Hostname() == "localhost")) {
			return s, nil
		}
	}
	return "", errors.New("use a secure WebSocket URL or loopback for local testing")
}

type signal struct {
	Type        string   `json:"type"`
	ExpiresInMS int      `json:"expiresInMs,omitempty"`
	Room        string   `json:"room,omitempty"`
	Mode        string   `json:"mode,omitempty"`
	Intent      string   `json:"intent,omitempty"`
	To          string   `json:"to,omitempty"`
	From        string   `json:"from,omitempty"`
	ID          string   `json:"id,omitempty"`
	Peers       []string `json:"peers,omitempty"`
	SDP         string   `json:"sdp,omitempty"`
}

// Only the event loop mutates room and peer state. The bounded queue
// backpressures WebRTC callbacks instead of accumulating an entire file.
type room struct {
	ctx               context.Context
	events            chan func()
	socket            *websocket.Conn
	out               io.Writer
	cfg               webrtc.Configuration
	code, me, target  string
	staged            string
	private, inviting bool
	peers             map[string]*peer
}

func (r *room) log(format string, args ...any) { fmt.Fprintf(r.out, format+"\n", args...) }
func (r *room) event(fn func()) {
	select {
	case r.events <- fn:
	case <-r.ctx.Done():
	}
}

func (r *room) write(m signal) error {
	_ = r.socket.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return r.socket.WriteJSON(m)
}

func (r *room) signalLoop() {
	for {
		var m signal
		if err := r.socket.ReadJSON(&m); err != nil {
			r.event(func() { r.inviting = false; r.log("Invites closed. Existing connections can continue.") })
			return
		}
		r.event(func() { r.signal(m) })
	}
}

func configuration(ctx context.Context, public, private bool) (webrtc.Configuration, error) {
	cfg, err := transport.TunnelConfiguration(ctx, public)
	if err != nil {
		return cfg, err
	}
	if private {
		cfg.ICETransportPolicy = webrtc.ICETransportPolicyRelay
		var servers []webrtc.ICEServer
		for _, s := range cfg.ICEServers {
			if len(s.URLs) > 0 && (strings.HasPrefix(s.URLs[0], "turn:") || strings.HasPrefix(s.URLs[0], "turns:")) {
				servers = append(servers, s)
			}
		}
		cfg.ICEServers = servers
		if len(servers) == 0 {
			return cfg, errors.New("chat requires a working TURN relay, no direct connection was attempted")
		}
	} else if !public && os.Getenv("JEND_TURN_AUTH_URL") == "" {
		cfg.ICEServers = nil
	}
	return cfg, nil
}

func Run(parent context.Context, mode, input string, in io.Reader, out io.Writer) error {
	private := mode == "group-chat"
	path := "/tunnel"
	if private {
		path = "/connect"
	}
	code, err := roomCode(input, path)
	if err != nil {
		return err
	}
	endpoint, err := endpoint()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	cfg, err := configuration(ctx, endpoint == hosted, private)
	if err != nil {
		return err
	}
	dialer := websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	ws, _, err := dialer.DialContext(ctx, endpoint, nil)
	if err != nil {
		return errors.New("could not reach room signaling")
	}
	defer ws.Close()
	stop := context.AfterFunc(ctx, func() { ws.Close() })
	defer stop()
	ws.SetReadLimit(65536)
	r := &room{ctx: ctx, events: make(chan func(), 64), socket: ws, out: out, cfg: cfg, private: private, inviting: true, code: code, peers: map[string]*peer{}}
	defer func() {
		cancel()
		for _, p := range r.peers {
			p.close()
		}
	}()
	intent := "join"
	if input == "" {
		intent = "create"
	}
	if err := r.write(signal{Type: "join", Mode: mode, Room: code, Intent: intent}); err != nil {
		return errors.New("could not join room")
	}
	var init signal
	_ = ws.SetReadDeadline(time.Now().Add(15 * time.Second))
	if err := ws.ReadJSON(&init); err != nil {
		if websocket.IsCloseError(err, 4004) {
			return errors.New("invite has expired or does not exist")
		}
		if websocket.IsCloseError(err, 4008) {
			return errors.New("room is full")
		}
		return errors.New("could not open room, check the invite and signaling service")
	}
	_ = ws.SetReadDeadline(time.Time{})
	if init.Type != "members" || !uuidPattern.MatchString(init.ID) || len(init.Peers) > 7 {
		return errors.New("invalid room assignment")
	}
	r.me = alias(init.ID)
	r.log("Room: %s", code)
	r.log("Keep invites private. New guests can join for another %d seconds.", (init.ExpiresInMS+999)/1000)
	if endpoint == hosted {
		r.log("Invite: https://www.jend.app%s#code=%s", path, code)
	}
	if private {
		r.log("Relay-only chat. Text, filenames and file contents can identify you.")
	} else {
		r.log("Direct connections can expose your IP address to others in this tunnel.")
	}
	r.log("You: %s • /help for controls • sending to everyone", r.me)
	for _, id := range init.Peers {
		r.connect(id, "")
	}
	go r.signalLoop()
	lines := make(chan string)
	go func() {
		defer close(lines)
		reader := bufio.NewReaderSize(in, 65536)
		for {
			line, more, err := reader.ReadLine()
			if err != nil {
				return
			}
			if more {
				for more && err == nil {
					_, more, err = reader.ReadLine()
				}
				r.event(func() { r.log("Input too long. Send it as a file.") })
				continue
			}
			select {
			case lines <- string(line):
			case <-ctx.Done():
				return
			}
		}
	}()
	ticks := time.NewTicker(time.Second)
	defer ticks.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case line, ok := <-lines:
			if !ok || !r.command(line) {
				return nil
			}
		case fn := <-r.events:
			fn()
		case now := <-ticks.C:
			for _, p := range r.peers {
				p.check(now)
			}
			if !r.inviting && len(r.peers) == 0 {
				return errors.New("no remaining participants, open a new room")
			}
		}
	}
}

func (r *room) signal(m signal) {
	if !uuidPattern.MatchString(m.From) || m.SDP == "" {
		return
	}
	switch m.Type {
	case "offer":
		r.connect(m.From, m.SDP)
	case "answer":
		p := r.peers[m.From]
		if p == nil || p.pc.RemoteDescription() != nil || p.pc.SignalingState() != webrtc.SignalingStateHaveLocalOffer {
			return
		}
		if !r.validRemote(m.SDP) || p.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: m.SDP}) != nil {
			p.drop("Invalid answer")
		}
	}
}

func (r *room) connect(id, sdp string) {
	r.negotiate(id, sdp, true)
}

func (r *room) negotiate(id, sdp string, retry bool) {
	if !uuidPattern.MatchString(id) || len(r.peers) >= 7 || r.peers[id] != nil || alias(id) == r.me {
		return
	}
	for _, p := range r.peers {
		if p.name == alias(id) {
			r.log("Duplicate alias. Ask the guest to rejoin.")
			return
		}
	}
	pc, err := webrtc.NewPeerConnection(r.cfg)
	if err != nil {
		r.log("Connection setup failed.")
		return
	}
	p := &peer{r: r, id: id, pc: pc, name: alias(id), started: time.Now(), pending: map[string]time.Time{}}
	r.peers[id] = p
	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed {
			r.event(func() { p.drop("Disconnected") })
		}
	})
	var desc webrtc.SessionDescription
	if sdp == "" {
		var dc *webrtc.DataChannel
		dc, err = pc.CreateDataChannel("jend-tunnel", nil)
		if err == nil {
			p.bind(dc)
			desc, err = pc.CreateOffer(nil)
		}
	} else {
		pc.OnDataChannel(p.bind)
		if !r.validRemote(sdp) {
			p.drop("Rejected peer routes")
			return
		}
		err = pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: sdp})
		if err == nil {
			desc, err = pc.CreateAnswer(nil)
		}
	}
	complete := webrtc.GatheringCompletePromise(pc)
	if err != nil || pc.SetLocalDescription(desc) != nil {
		p.drop("Negotiation failed")
		return
	}
	go func() {
		select {
		case <-r.ctx.Done():
			return
		case <-complete:
		}
		r.event(func() {
			if r.peers[id] != p {
				return
			}
			local := pc.LocalDescription()
			if local == nil {
				p.drop("Could not discover routes")
				return
			}
			wire := local.SDP
			if r.private {
				wire = hideRelated(wire)
				if !relayOnly(wire) {
					// A burst of joins can exhaust a relay's initial allocation.
					// Nothing has gone on the wire yet. Retry once with a fresh
					// peer connection, keeping the same relay-only policy.
					if retry && r.inviting && !strings.Contains(wire, "a=candidate:") {
						p.close()
						delete(r.peers, id)
						r.log("Retrying relay for %s…", p.name)
						time.AfterFunc(600*time.Millisecond, func() {
							r.event(func() {
								if r.inviting {
									r.negotiate(id, sdp, false)
								}
							})
						})
						return
					}
					p.drop("Chat relay unavailable")
					return
				}
			}
			if r.write(signal{Type: local.Type.String(), Room: r.code, To: id, SDP: wire}) != nil {
				p.drop("Signaling unavailable")
			}
		})
	}()
}

func (r *room) validRemote(sdp string) bool { return !r.private || relayOnly(sdp) }

// Pion includes an underlying socket address as raddr even for relay
// candidates. Do not disclose that related address to other chat members.
var related = regexp.MustCompile(` raddr [^ \r\n]+ rport [0-9]+`)

func hideRelated(sdp string) string { return related.ReplaceAllString(sdp, " raddr 0.0.0.0 rport 0") }
func relayOnly(sdp string) bool {
	found := false
	for _, line := range strings.Split(sdp, "\n") {
		if !strings.HasPrefix(line, "a=candidate:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 8 || fields[6] != "typ" || fields[7] != "relay" {
			return false
		}
		if ip, err := netip.ParseAddr(fields[4]); err != nil || ip.Zone() != "" {
			return false
		}
		for i, field := range fields {
			if field == "raddr" && (i+1 == len(fields) || (fields[i+1] != "0.0.0.0" && fields[i+1] != "::")) {
				return false
			}
		}
		found = true
	}
	return found
}
