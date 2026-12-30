package tunnel

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/darkprince558/jend/internal/osutils"
	"github.com/pion/webrtc/v3"
)

const (
	frame  = 16384
	block  = 256 * 1024
	window = 8 * block
)

type control struct {
	Type    string `json:"type"`
	ID      string `json:"id,omitempty"`
	Name    string `json:"name,omitempty"`
	Text    string `json:"text,omitempty"`
	Private bool   `json:"private,omitempty"`
	Size    int64  `json:"size"`
	Bytes   int64  `json:"bytes"`
}

type incoming struct {
	offer    control
	file     *osutils.IncomingFile
	received int64
	activity time.Time
}

type outgoing struct {
	offer        control
	file         *os.File
	sent, credit int64
	activity     time.Time
}

type queuedFile struct {
	path    string
	info    os.FileInfo
	private bool
}

type channel interface {
	Send([]byte) error
	SendText(string) error
	BufferedAmount() uint64
}

type peer struct {
	r             *room
	id, name      string
	started       time.Time
	pc            *webrtc.PeerConnection
	dc            channel
	ready, closed bool
	in            *incoming
	out           *outgoing
	queue         []queuedFile
	pending       map[string]time.Time
}

func (p *peer) route() string {
	if p.pc == nil || p.pc.SCTP() == nil {
		return "Negotiating"
	}
	pair, err := p.pc.SCTP().Transport().ICETransport().GetSelectedCandidatePair()
	if err != nil || pair == nil || pair.Local == nil || pair.Remote == nil {
		return "Unknown route"
	}
	if pair.Local.Typ == webrtc.ICECandidateTypeRelay || pair.Remote.Typ == webrtc.ICECandidateTypeRelay {
		return "Relayed"
	}
	return "Direct"
}

func (p *peer) bind(dc *webrtc.DataChannel) {
	if dc.Label() != "jend-tunnel" || !dc.Ordered() || dc.MaxRetransmits() != nil || dc.MaxPacketLifeTime() != nil {
		go dc.Close()
		return
	}
	emit := func(f func()) {
		p.r.event(func() {
			if !p.closed {
				f()
			}
		})
	}
	// Pion dispatches OnOpen asynchronously. A fast remote hello can arrive
	// first, so initialize from either callback, once, on the room event loop.
	opened := func() bool {
		if p.dc == nil {
			p.dc = dc
			return p.send(control{Type: "hello", Name: p.r.me})
		}
		if p.dc != dc {
			p.drop("Unexpected channel")
			return false
		}
		return true
	}
	dc.OnOpen(func() { emit(func() { opened() }) })
	dc.OnClose(func() { emit(func() { p.drop("Disconnected") }) })
	dc.OnError(func(error) { emit(func() { p.drop("Connection interrupted") }) })
	dc.OnMessage(func(m webrtc.DataChannelMessage) {
		emit(func() {
			if !opened() {
				return
			}
			if m.IsString {
				var c control
				if len(m.Data) <= 32768 && json.Unmarshal(m.Data, &c) == nil && p.control(c) {
					return
				}
			} else if p.binary(m.Data) {
				return
			}
			p.drop("Invalid transfer")
		})
	})
}

func (p *peer) close() {
	if p.closed {
		return
	}
	p.closed = true
	if p.in != nil {
		p.in.file.Abort()
	}
	if p.out != nil {
		p.out.file.Close()
	}
	p.pc.Close()
}

func (p *peer) drop(reason string) {
	if p.closed {
		return
	}
	p.close()
	delete(p.r.peers, p.id)
	p.r.log("%s: %s", reason, p.name)
	if p.out != nil || p.in != nil || len(p.pending) > 0 {
		p.r.log("Pending deliveries to or from %s are unconfirmed.", p.name)
	}
	if p.r.target == p.id {
		p.r.log("Recipient left. Choose /to all or another guest before sending.")
	}
}

func (p *peer) check(now time.Time) {
	if !p.ready && now.Sub(p.started) > 35*time.Second {
		p.drop("Could not connect")
		return
	}
	for id, t := range p.pending {
		if now.Sub(t) > 30*time.Second {
			delete(p.pending, id)
			p.r.log("Delivery unconfirmed: %s (%s)", p.name, id[:6])
		}
	}
	if (p.in != nil && p.in.file != nil && now.Sub(p.in.activity) > 2*time.Minute) || (p.out != nil && p.out.credit >= 0 && now.Sub(p.out.activity) > 2*time.Minute) {
		p.drop("Transfer stalled")
	}
}

func (p *peer) send(c control) bool {
	b, err := json.Marshal(c)
	if err != nil || len(b) > 32768 {
		return false
	}
	if p.dc.BufferedAmount() > window*2 || p.dc.SendText(string(b)) != nil {
		p.drop("Could not send")
		return false
	}
	return true
}

func (p *peer) message(text string, private bool) {
	id := randomHex(12)
	if len(p.pending) >= 1024 {
		p.r.log("Waiting for delivery receipts from %s.", p.name)
		return
	}
	if len(text) > 16384 || !p.send(control{Type: "text", ID: id, Text: text, Private: private}) {
		p.r.log("Message not sent to %s. Try a shorter message.", p.name)
		return
	}
	p.pending[id] = time.Now()
	p.r.log("Sent to %s (%s)", p.name, id[:6])
}

var itemID = regexp.MustCompile("^[0-9a-f]{24}$")

func safeName(name string) bool {
	return len(name) > 0 && len(name) <= 255 && utf8.ValidString(name) && strings.TrimSpace(name) != "" &&
		!strings.ContainsAny(name, "/:\\") && filepath.IsLocal(name) && name != "." && name != ".." && name == terminal(name)
}

func terminal(text string) string {
	return strings.Map(func(c rune) rune {
		if unicode.IsControl(c) || unicode.In(c, unicode.Cf, unicode.Zl, unicode.Zp) {
			return '�'
		}
		return c
	}, text)
}

func (p *peer) control(c control) bool {
	if !p.ready {
		if c.Type != "hello" {
			return false
		}
		// Display only the server-assigned temporary alias, never peer claims.
		p.ready = true
		p.r.log("Connected: %s • %s", p.name, p.route())
		return true
	}
	if !itemID.MatchString(c.ID) {
		return false
	}
	switch c.Type {
	case "text":
		if len(c.Text) > 32768 {
			return false
		}
		label := p.name
		if c.Private {
			label += " (private)"
		}
		p.r.log("%s: %s", label, terminal(c.Text))
		return p.send(control{Type: "read", ID: c.ID})
	case "read":
		if _, ok := p.pending[c.ID]; ok {
			delete(p.pending, c.ID)
			p.r.log("Delivered: %s (%s)", p.name, c.ID[:6])
		}
		return true
	case "offer":
		if p.in != nil {
			return false
		}
		if !safeName(c.Name) || c.Size < 0 || c.Size > 1<<53-1 {
			return p.send(control{Type: "decline", ID: c.ID})
		}
		p.in = &incoming{offer: c}
		scope := ""
		if c.Private {
			scope = " (private)"
		}
		p.r.log("Offer: %s %q (%d bytes)%s • /accept %s or /decline %s", p.name, c.Name, c.Size, scope, p.name, p.name)
		return true
	case "abort":
		if p.in != nil && p.in.offer.ID == c.ID {
			p.in.file.Abort()
			p.in = nil
			p.r.log("Transfer canceled by %s", p.name)
		}
		return true
	}
	out := p.out
	if out == nil || out.offer.ID != c.ID {
		return true
	}
	out.activity = time.Now()
	switch c.Type {
	case "accept":
		if out.credit != -1 {
			return false
		}
		out.credit = 0
	case "credit":
		if out.credit < 0 || c.Bytes != out.credit+block || c.Bytes > out.sent || c.Bytes >= out.offer.Size {
			return false
		}
		out.credit = c.Bytes
	case "saved":
		if out.credit < 0 || c.Bytes != out.offer.Size || out.sent != out.offer.Size {
			return false
		}
		p.r.log("Received: %s by %s", out.offer.Name, p.name)
		p.next()
		return true
	case "decline":
		p.r.log("Declined: %s by %s", out.offer.Name, p.name)
		p.next()
		return true
	default:
		return false
	}
	return p.pump()
}

// Credit covers at most two MiB beyond what the peer has committed to disk.
// Each peer owns independent send and receive lanes, including approval.
func (p *peer) pump() bool {
	out := p.out
	var buf [frame]byte
	for out.sent < out.offer.Size && out.sent-out.credit < window {
		part := buf[:min(frame, out.offer.Size-out.sent)]
		if _, err := io.ReadFull(out.file, part); err != nil {
			p.r.log("File read interrupted: %s", out.offer.Name)
			if !p.send(control{Type: "abort", ID: out.offer.ID}) {
				return false
			}
			p.next()
			return true
		}
		// Bound native SCTP buffering even if an untrusted peer fabricates credit.
		if p.dc.BufferedAmount() > window*2 {
			return false
		}
		if err := p.dc.Send(part); err != nil {
			return false
		}
		out.sent += int64(len(part))
	}
	return true
}

func (p *peer) enqueue(item queuedFile) {
	if len(p.queue) >= 1000 {
		p.r.log("Send queue full for %s", p.name)
		return
	}
	p.queue = append(p.queue, item)
	if p.out == nil {
		p.next()
	} else {
		p.r.log("Queued for %s", p.name)
	}
}

func (p *peer) next() {
	if p.out != nil {
		p.out.file.Close()
		p.out = nil
	}
	for len(p.queue) > 0 {
		item := p.queue[0]
		p.queue = p.queue[1:]
		now, err := os.Stat(item.path)
		if err != nil || !os.SameFile(now, item.info) || !now.Mode().IsRegular() {
			p.r.log("Queued file no longer available.")
			continue
		}
		f, err := os.Open(item.path)
		if err != nil {
			p.r.log("Could not open file.")
			continue
		}
		stat, err := f.Stat()
		if err != nil || !os.SameFile(stat, item.info) || !stat.Mode().IsRegular() || !safeName(stat.Name()) || stat.Size() > 1<<53-1 {
			f.Close()
			p.r.log("Choose a regular file with a supported name.")
			continue
		}
		offer := control{Type: "offer", ID: randomHex(12), Name: stat.Name(), Size: stat.Size(), Private: item.private}
		p.out = &outgoing{file: f, offer: offer, credit: -1}
		if p.send(offer) {
			p.r.log("Offered %q to %s", offer.Name, p.name)
		}
		return
	}
}

func (p *peer) decision(accept bool) {
	in := p.in
	if in == nil || in.file != nil {
		return
	}
	if accept {
		name := in.offer.Name
		if osutils.IsDangerousExtension(name) {
			name += ".jend-quarantine"
		}
		file, err := osutils.BeginIncoming("jend_received", name, in.offer.Size, "", nil)
		if err == nil {
			in.file = file
			in.activity = time.Now()
			if !p.send(control{Type: "accept", ID: in.offer.ID}) {
				return
			}
			p.r.log("Receiving %q from %s", file.Name(), p.name)
			if in.offer.Size == 0 {
				p.finish()
			}
			return
		}
		p.r.log("Could not open a destination in jend_received.")
	}
	p.in = nil
	p.send(control{Type: "decline", ID: in.offer.ID})
	p.r.log("Declined offer from %s", p.name)
}

func (p *peer) binary(data []byte) bool {
	in := p.in
	if in == nil || in.file == nil || len(data) == 0 || int64(len(data)) != min(frame, in.offer.Size-in.received) {
		return false
	}
	if _, err := in.file.Write(data); err != nil {
		p.drop("Disk write failed")
		return false
	}
	in.received += int64(len(data))
	in.activity = time.Now()
	if in.received == in.offer.Size {
		p.finish()
	} else if in.received%block == 0 {
		return p.send(control{Type: "credit", ID: in.offer.ID, Bytes: in.received})
	}
	return true
}

func (p *peer) finish() {
	in := p.in
	if err := in.file.Finish(); err != nil {
		p.drop("Could not save the file")
		return
	}
	p.in = nil
	p.r.log("Saved: %s in jend_received from %s", in.file.Name(), p.name)
	p.send(control{Type: "saved", ID: in.offer.ID, Bytes: in.received})
}
