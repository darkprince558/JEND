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
	Renewable   bool     `json:"renewable,omitempty"`
	Seconds     int      `json:"seconds"`
	Limit       int      `json:"limit,omitempty"`
	MemberID    string   `json:"memberId,omitempty"`
	Ticket      string   `json:"ticket,omitempty"`
	Requests    []string `json:"requests,omitempty"`
	Approval    bool     `json:"approval,omitempty"`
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
	renewable                    bool
	id, ticket, endpoint         string
	settings                     Settings
	until, refreshAt, configured time.Time
	ctx                          context.Context
	events                       chan func()
	socket                       *websocket.Conn
	out                          io.Writer
	cfg                          webrtc.Configuration
	code, me, target             string
	staged                       string
	host, inviting               bool
	requests                     map[string]string
	awaitingOffer                map[string]time.Time
	peers                        map[string]*peer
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

func (r *room) signalLoop(socket *websocket.Conn) {
	for {
		var m signal
		if err := socket.ReadJSON(&m); err != nil {
			r.event(func() {
				if r.socket != socket {
					return
				}
				r.inviting = false
				clear(r.requests)
				if websocket.IsCloseError(err, websocket.CloseInternalServerErr, websocket.CloseTryAgainLater) {
					r.log("Room signaling service unavailable. Invites closed. Existing connections can continue.")
				} else {
					r.log("Invites closed. Existing connections can continue.")
				}
			})
			return
		}
		r.event(func() {
			if r.socket == socket {
				r.signal(m)
			}
		})
	}
}

func configuration(ctx context.Context, public bool) (webrtc.Configuration, error) {
	cfg, err := transport.TunnelConfiguration(ctx, public)
	if err != nil {
		return cfg, err
	}
	// The transport helper supports ordinary transfers too. Room clients
	// must never use its direct-ICE fallback, even with a custom signaler.
	cfg.ICETransportPolicy = webrtc.ICETransportPolicyRelay
	var servers []webrtc.ICEServer
	for _, server := range cfg.ICEServers {
		var urls []string
		for _, url := range server.URLs {
			if strings.HasPrefix(url, "turn:") || strings.HasPrefix(url, "turns:") {
				urls = append(urls, url)
			}
		}
		if len(urls) > 0 {
			server.URLs = urls
			servers = append(servers, server)
		}
	}
	cfg.ICEServers = servers
	if len(servers) == 0 {
		return cfg, errors.New("a working TURN relay is required, no direct connection was attempted")
	}
	return cfg, nil
}

// Wait for a host decision before creating any WebRTC connections.
// An older signaler might return "members" immediately. Refuse its
// assignment unless it explicitly supports mandatory host approval.
func (r *room) admission(mode string) (signal, error) {
	intent := "join"
	if r.host {
		intent = "create"
	}
	if err := r.write(signal{Type: "join", Renewable: r.renewable, Limit: r.settings.People, Seconds: int(r.settings.Window / time.Second), Mode: mode, Room: r.code, Intent: intent, Approval: true}); err != nil {
		return signal{}, errors.New("could not join room")
	}
	_ = r.socket.SetReadDeadline(time.Now().Add(15 * time.Second))
	var waiting string
	for {
		var m signal
		if err := r.socket.ReadJSON(&m); err != nil {
			switch {
			case r.ctx.Err() != nil:
				return signal{}, r.ctx.Err()
			case websocket.IsCloseError(err, websocket.CloseInternalServerErr, websocket.CloseTryAgainLater):
				return signal{}, errors.New("room signaling service unavailable, try again shortly")
			case websocket.IsCloseError(err, 4004):
				return signal{}, errors.New("invite has expired or the host has left")
			case websocket.IsCloseError(err, 4008):
				return signal{}, errors.New("room is full")
			case websocket.IsCloseError(err, 4009):
				return signal{}, errors.New("room conflict, retry to generate a new ID")
			case websocket.IsCloseError(err, 4010):
				return signal{}, errors.New("join request declined or closed")
			case websocket.IsCloseError(err, 4012):
				return signal{}, errors.New("host approval requires updated room clients and signaling")
			case waiting != "":
				return signal{}, errors.New("approval window ended before admission, ask for a fresh invite")
			default:
				return signal{}, errors.New("could not open room, check the invite and signaling service")
			}
		}
		if m.Type == "pending" {
			if r.host || waiting != "" || !uuidPattern.MatchString(m.ID) || m.ExpiresInMS <= 0 || m.ExpiresInMS > 900000 {
				return signal{}, errors.New("invalid approval request")
			}
			waiting = m.ID
			r.ticket = m.Ticket
			_ = r.socket.SetReadDeadline(time.Now().Add(time.Duration(m.ExpiresInMS) * time.Millisecond))
			r.log("Waiting for host approval as %s. Confirm this alias with the host separately. Ctrl+C to cancel.", alias(m.ID))
			continue
		}
		if m.Type != "members" || !m.Approval {
			return signal{}, errors.New("this service did not confirm host approval support, update both clients and signaling")
		}
		if !uuidPattern.MatchString(m.ID) || len(m.Peers) > 7 ||
			(r.host && len(m.Peers) != 0) || (!r.host && (waiting != m.ID || len(m.Peers) == 0)) {
			return signal{}, errors.New("invalid room assignment")
		}
		// Never accept a peer list with duplicate or ambiguous temporary names.
		names := map[string]bool{alias(m.ID): true}
		for _, id := range m.Peers {
			if !uuidPattern.MatchString(id) || names[alias(id)] {
				return signal{}, errors.New("invalid room assignment")
			}
			names[alias(id)] = true
		}
		_ = r.socket.SetReadDeadline(time.Time{})
		return m, nil
	}
}

func Run(parent context.Context, mode, input string, in io.Reader, out io.Writer) error {
	return RunWithSettings(parent, mode, input, in, out, Settings{People: 8, Window: 270 * time.Second})
}
func RunWithSettings(parent context.Context, mode, input string, in io.Reader, out io.Writer, settings Settings) error {
	if err := settings.validate(); err != nil {
		return err
	}
	path := "/tunnel"
	if mode == "group-chat" {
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
	cfg, err := configuration(ctx, endpoint == hosted)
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
	r := &room{renewable: mode == "tunnel", settings: settings, endpoint: endpoint, configured: time.Now(), ctx: ctx, events: make(chan func(), 64), socket: ws, out: out, cfg: cfg, host: input == "", requests: make(map[string]string), inviting: true, code: code, peers: map[string]*peer{}}
	defer func() {
		cancel()
		_ = r.socket.Close()
		for _, p := range r.peers {
			p.close()
		}
	}()
	// The server starts a guest's socket lease before host approval.
	// Reserve the full renewal margin even after a long approval wait.
	r.refreshAt = time.Now().Add(210 * time.Second)
	init, err := r.admission(mode)
	if err != nil {
		return err
	}
	r.me = alias(init.ID)
	if r.renewable {
		if init.Ticket != "" {
			r.ticket = init.Ticket
		}
		if !validLease(init, r.ticket) {
			return errors.New("update the tunnel signaling service for renewable invites")
		}
		r.id = init.ID
		r.applyWindow(init)
	}
	if r.host {
		r.log("Room: %s", code)
		r.log("Keep invites private. Approve only guests you verify separately. Requests close in %d seconds.", (init.ExpiresInMS+999)/1000)
		if endpoint == hosted {
			r.log("Invite: https://www.jend.app%s#code=%s", path, code)
		}
	}
	r.log("Relay-only room. Text, filenames and file contents can identify you.")
	r.log("You: %s • /help for controls • sending to everyone", r.me)
	for _, id := range init.Peers {
		r.connect(id, "")
	}
	r.hostHelp()
	go r.signalLoop(ws)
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
			if r.inviting && r.renewable {
				if !r.until.IsZero() && !now.Before(r.until) {
					r.until = time.Time{}
					clear(r.requests)
					if r.host {
						r.log("Invites closed. Use /open to admit new people.")
					}
				}
				if now.After(r.refreshAt) {
					r.renew()
				}
			}
			r.checkApprovals(now)
			for _, p := range r.peers {
				p.check(now)
			}
			if !r.inviting && len(r.peers) == 0 {
				return errors.New("no remaining participants, open a new room")
			}
		}
	}
}

// A guest without TURN access may never send an offer. The normal peer
// timeout only starts after an offer, so track approved requests separately.
func (r *room) checkApprovals(now time.Time) {
	for id, deadline := range r.awaitingOffer {
		if !now.Before(deadline) {
			delete(r.awaitingOffer, id)
			r.log("%s could not connect. Ask them to check relay access and rejoin.", alias(id))
		}
	}
}

func (r *room) signal(m signal) {
	if r.renewable && (m.Type == "settings" || m.Type == "settings-error") {
		r.updated(m)
		return
	}
	if m.Type == "request" || m.Type == "withdraw" {
		if !r.host || !r.inviting || !uuidPattern.MatchString(m.ID) {
			return
		}
		name := alias(m.ID)
		if m.Type == "withdraw" {
			if r.requests[name] == m.ID {
				delete(r.requests, name)
				r.log("Join request closed for %s.", name)
			}
			return
		}
		if name == r.me || r.requests[name] != "" || len(r.requests) >= 7 {
			return
		}
		for _, p := range r.peers {
			if p.name == name {
				return
			}
		}
		r.requests[name] = m.ID
		r.log("Join request: %s. Confirm this alias separately, then /approve %s or /deny %s.", name, name, name)
		return
	}
	if !uuidPattern.MatchString(m.From) || m.SDP == "" {
		return
	}
	switch m.Type {
	case "offer":
		delete(r.awaitingOffer, m.From)
		r.connect(m.From, m.SDP)
	case "answer":
		p := r.peers[m.From]
		if p == nil || p.pc.RemoteDescription() != nil || p.pc.SignalingState() != webrtc.SignalingStateHaveLocalOffer {
			return
		}
		if !relayOnly(m.SDP) || p.pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: m.SDP}) != nil {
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
	// Both modes can outlive the issuer's minimum accepted credential TTL.
	// Long guest approval waits count against the credentials as well.
	if time.Since(r.configured) > 45*time.Second {
		cfg, err := configuration(r.ctx, r.endpoint == hosted)
		if err != nil {
			r.log("Could not refresh relay credentials.")
			return
		}
		r.cfg = cfg
		r.configured = time.Now()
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
		if !relayOnly(sdp) {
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
			wire := hideRelated(local.SDP)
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
				p.drop("Room relay unavailable")
				return
			}
			if r.write(signal{Type: local.Type.String(), Room: r.code, To: id, SDP: wire}) != nil {
				p.drop("Signaling unavailable")
			}
		})
	}()
}

// Pion includes an underlying socket address as raddr even for relay
// candidates. Do not disclose that related address to other room members.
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
