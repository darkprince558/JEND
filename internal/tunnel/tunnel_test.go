package tunnel

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRoomCode(t *testing.T) {
	c := "00112233445566778899"
	for _, in := range []string{c, "https://www.jend.app/connect#code=" + c} {
		if got, err := roomCode(in, "/connect"); err != nil || got != c {
			t.Fatal(got, err)
		}
	}
	for _, in := range []string{"https://www.jend.app/tunnel#code=" + c, "123456", c + "ff", " ", "https://other.invalid/connect#code=" + c, "https://www.jend.app/connect#code=" + c + "&code=" + c} {
		if _, err := roomCode(in, "/connect"); err == nil {
			t.Fatal("unexpected invite", in)
		}
	}
	t.Setenv("JEND_TUNNEL_URL", "ws://example.org/api/ws")
	if _, err := endpoint(); err == nil {
		t.Fatal("cleartext public signaling")
	}
}

func TestChatFailsClosed(t *testing.T) {
	t.Setenv("JEND_TURN_AUTH_URL", "")
	t.Setenv("JEND_RELAY_ONLY", "")
	if _, err := configuration(context.Background(), false, true); err == nil {
		t.Fatal("no relay should fail group chat")
	}
	if _, err := configuration(context.Background(), false, false); err != nil {
		t.Fatal(err)
	}
	relay := "a=candidate:123 1 udp 2000 192.0.2.1 33333 typ relay raddr 198.51.100.1 rport 55555\r\n"
	public := hideRelated(relay)
	if strings.Contains(public, "198.51.100.1") || !relayOnly(public) {
		t.Fatal("related address leaked")
	}
	for _, sdp := range []string{"", relay, public + strings.Replace(public, "typ relay", "typ host", 1), strings.Replace(public, "192.0.2.1", "local-device.local", 1)} {
		if relayOnly(sdp) {
			t.Fatal("unsafe route accepted")
		}
	}
}

type capture struct {
	signals []control
	frames  [][]byte
}

func (c *capture) BufferedAmount() uint64 { return 0 }
func (c *capture) Send(b []byte) error    { c.frames = append(c.frames, bytes.Clone(b)); return nil }
func (c *capture) SendText(s string) error {
	var m control
	if err := json.Unmarshal([]byte(s), &m); err != nil {
		return err
	}
	c.signals = append(c.signals, m)
	return nil
}

func fake(r *room, id string) *peer {
	p := &peer{name: alias(id), id: id, r: r, dc: &capture{}, pending: map[string]time.Time{}, ready: true}
	r.peers[id] = p
	return p
}

func TestTwoWayStreaming(t *testing.T) {
	t.Chdir(t.TempDir())
	r := &room{peers: map[string]*peer{}, out: io.Discard}
	a, b := fake(r, "abcdef"), fake(r, "fedcba")
	left, right := a.dc.(*capture), b.dc.(*capture)
	a.ready = false
	if !a.control(control{Type: "hello", Name: "Guest-forged"}) || a.name != "Guest-abcdef" {
		t.Fatal("spoofed alias")
	}
	r.command("/to Guest-abcdef")
	for _, n := range []int{window + block + 137, 0} {
		data := bytes.Repeat([]byte{0xd3}, n)
		const name = "transfer 1.txt"
		if err := os.WriteFile(name, data, 0600); err != nil {
			t.Fatal(err)
		}
		r.command(`/file transfer\ 1.txt`)
		if len(left.signals) != 1 || len(right.signals) != 0 {
			t.Fatal("wrong recipient")
		}
		offer := left.signals[0]
		left.signals = nil
		if !b.control(offer) || b.in == nil || b.in.file != nil || b.binary([]byte("unsolicited")) {
			t.Fatal("approval bypassed")
		}
		b.decision(true)
		if len(right.signals) == 0 || !a.control(right.signals[0]) {
			t.Fatal("approval failed")
		}
		right.signals = right.signals[1:]
		if n > window && len(left.frames)*frame != window {
			t.Fatal("window exceeded")
		}
		if n > window && a.control(control{Type: "saved", ID: offer.ID, Bytes: int64(n)}) {
			t.Fatal("early receipt accepted")
		}
		// A reverse chat message and its receipt can pass during a transfer.
		b.message("hello", true)
		if !a.control(right.signals[len(right.signals)-1]) || !b.control(left.signals[0]) || len(b.pending) != 0 {
			t.Fatal("chat interrupted")
		}
		right.signals = right.signals[:len(right.signals)-1]
		left.signals = nil
		for len(left.frames) > 0 || len(right.signals) > 0 {
			for _, chunk := range left.frames {
				if !b.binary(chunk) {
					t.Fatal("data rejected")
				}
			}
			left.frames = nil
			for _, notice := range right.signals {
				if !a.control(notice) {
					t.Fatal("receipt rejected")
				}
			}
			right.signals = nil
		}
		if a.out != nil || b.in != nil {
			t.Fatal("incomplete transfer")
		}
		path := filepath.Join("jend_received", name)
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, data) {
			t.Fatal("invalid file", err)
		}
		if err = os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
}

func TestApprovalAndAbort(t *testing.T) {
	t.Chdir(t.TempDir())
	var log bytes.Buffer
	r := &room{out: &log, peers: map[string]*peer{}}
	p := fake(r, "001122")
	for _, name := range []string{"../escape", "bad\\name", "cmd\x1b[2J", "a\u202em", "foo/bar"} {
		if !p.control(control{Type: "offer", Name: name, ID: randomHex(12)}) || p.in != nil {
			t.Fatal(name)
		}
	}
	id := randomHex(12)
	if !p.control(control{Type: "offer", Name: "demo.sh", ID: id, Size: 1 << 40}) {
		t.Fatal("large offer rejected")
	}
	r.command("/accept")
	if !p.binary(make([]byte, frame)) {
		t.Fatal("first frame rejected")
	}
	if _, err := os.Stat("jend_received/demo.sh.jend-quarantine"); err != nil {
		t.Fatal(err)
	}
	p.control(control{Type: "abort", ID: id})
	if names, err := os.ReadDir("jend_received"); err != nil || len(names) != 0 {
		t.Fatal("partial left on disk", err)
	}
	r.command("/to nobody")
	r.command("must not broadcast")
	for _, m := range p.dc.(*capture).signals {
		if m.Type == "text" {
			t.Fatal("private message fell back to broadcast")
		}
	}
}

func TestStagedDrop(t *testing.T) {
	r := &room{out: io.Discard, peers: map[string]*peer{}}
	p := fake(r, "aabbcc")
	path := filepath.Join(t.TempDir(), "report name.txt")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	r.command(`"` + path + `"`)
	if r.staged != path || len(p.dc.(*capture).signals) != 0 {
		t.Fatal("drop disclosed before confirmation")
	}
	r.command("/send")
	if p.out == nil || p.out.offer.Name != "report name.txt" {
		t.Fatal("unexpected offer")
	}
	defer p.out.file.Close()
	if r.staged != "" {
		t.Fatal("retained local path")
	}
}
