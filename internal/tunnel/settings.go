package tunnel

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

func validLease(m signal, ticket string) bool {
	return len(ticket) == 64 && strings.Trim(ticket, "0123456789abcdef") == "" && m.Limit >= 2 && m.Limit <= 8 && m.ExpiresInMS >= 0 && m.ExpiresInMS <= 900000
}

type Settings struct {
	People int
	Window time.Duration
}

func (s Settings) validate() error {
	if s.People < 2 || s.People > 8 {
		return fmt.Errorf("people must be between 2 and 8, including you")
	}
	if s.Window < 15*time.Second || s.Window > 15*time.Minute || s.Window%time.Second != 0 {
		return fmt.Errorf("use a whole-second window between 15s and 15m")
	}
	return nil
}

func (r *room) setInvites(verb, arg string) {
	if !r.renewable {
		r.log("This room does not support renewable invitations.")
		return
	}
	if verb == "/settings" {
		r.log("People limit: %d • Invite window: %s • Open for: %s • Approval required • Relay only", r.settings.People, r.settings.Window, max(0, time.Until(r.until).Round(time.Second)))
		return
	}
	if !r.host || !r.inviting {
		r.log("Only the connected host can change invitations.")
		return
	}
	s := r.settings
	var err error
	switch verb {
	case "/open", "/reopen":
		if arg != "" {
			s.Window, err = time.ParseDuration(arg)
		}
	case "/limit":
		s.People, err = strconv.Atoi(arg)
	}
	if err != nil || s.validate() != nil {
		r.log("Use /limit 2–8 or /open 15s–15m.")
		return
	}
	seconds := int(s.Window / time.Second)
	if verb == "/lock" || (verb == "/limit" && !time.Now().Before(r.until)) {
		seconds = 0
	}
	if verb == "/limit" && seconds != 0 {
		seconds = -1
	}
	if r.write(signal{Type: "settings", Room: r.code, Limit: s.People, Seconds: seconds}) != nil {
		r.log("Could not change invitations.")
		return
	}
	r.settings.Window = s.Window
}
func (r *room) applyWindow(m signal) {
	r.settings.People = m.Limit
	if m.ExpiresInMS <= 0 {
		r.until = time.Time{}
		clear(r.requests)
		return
	}
	r.until = time.Now().Add(time.Duration(m.ExpiresInMS) * time.Millisecond)
}
func (r *room) updated(m signal) {
	r.applyWindow(m)
	if m.Type == "settings-error" {
		r.log("Limit must include all admitted members.")
		return
	}
	if m.ExpiresInMS <= 0 {
		r.log("Invites closed. Existing connections continue.")
		return
	}
	r.log("Invites open for %s. Limit: %d people. Approval required.", time.Until(r.until).Round(time.Second), m.Limit)
}

// Replace only the signaling socket. A single-use ticket keeps the original
// alias and peer links, without re-admitting anyone from a public room code.
func (r *room) renew() {
	r.refreshAt = time.Now().Add(8 * time.Second)
	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second}
	next, _, err := dialer.DialContext(r.ctx, r.endpoint, nil)
	if err != nil {
		return
	}
	next.SetReadLimit(65536)
	_ = next.SetReadDeadline(time.Now().Add(6 * time.Second))
	_ = next.SetWriteDeadline(time.Now().Add(5 * time.Second))
	var ack signal
	if next.WriteJSON(signal{Type: "join", Room: r.code, Mode: "tunnel", Intent: "join", Renewable: true, Approval: true, MemberID: r.id, Ticket: r.ticket}) != nil || next.ReadJSON(&ack) != nil || ack.Type != "renewed" || ack.ID != r.id || !ack.Approval || !validLease(ack, ack.Ticket) || ack.Ticket == r.ticket {
		_ = next.Close()
		return
	}
	_ = next.SetReadDeadline(time.Time{})
	old := r.socket
	r.socket = next
	_ = old.Close()
	r.ticket = ack.Ticket
	r.applyWindow(ack)
	r.refreshAt = time.Now().Add(210 * time.Second)
	clear(r.requests)
	for _, id := range ack.Requests {
		r.signal(signal{Type: "request", ID: id})
	}
	go r.signalLoop(next)
}

func (r *room) hostHelp() {
	if r.host && r.renewable {
		r.log("%s", strings.TrimSpace(`
  /settings                 See tunnel capacity and invite time
  /open [duration]          Reopen the same invite, e.g. /open 5m
  /lock                     Close invites without disconnecting anyone
  /limit N                  Set the people limit, including you (2–8)`))
	}
}
