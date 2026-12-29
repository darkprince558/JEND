package signaling

import "testing"

func TestPairedSignaling(t *testing.T) {
	h := NewHub()
	client := func(room string) *Client { return &Client{room: room, send: make(chan []byte, 4)} }
	a, b, third, other := client("Room42"), client("Room42"), client("Room42"), client("room42")
	for _, c := range []*Client{a, b, third, other} {
		h.add(c)
	}
	for _, c := range []*Client{a, b} {
		if len(c.send) != 1 || string(<-c.send) != `{"type":"peer-joined"}` {
			t.Fatal("missing peer announcement")
		}
	}
	if _, ok := <-third.send; ok {
		t.Fatal("third peer accepted")
	}
	for _, src := range []*Client{other, third, a} {
		h.forward(BroadcastMsg{Sender: src, Room: a.room, Data: []byte("one")})
	}
	if len(b.send) != 1 || len(a.send) != 0 || len(other.send) != 0 {
		t.Fatal("unexpected signal delivery")
	}
	for _, c := range []*Client{a, b, third, other} {
		h.remove(c)
	}
	if len(h.rooms) != 0 {
		t.Fatal("room leak")
	}
}

func TestBrowserInvites(t *testing.T) {
	h := NewHub()
	client := func(intent, mode string) *Client {
		return &Client{room: "ABC123", send: make(chan []byte, 4), intent: intent, mode: mode}
	}
	host, guest := client("create", "transfer"), client("join", "transfer")
	h.add(host)
	for _, tc := range []struct {
		c    *Client
		want int
	}{{client("create", "transfer"), 4009}, {client("join", "chat"), 4005}} {
		h.add(tc.c)
		if tc.c.rejection != tc.want {
			t.Fatal("incorrect rejection", tc.c.rejection)
		}
	}
	h.add(guest)
	if len(h.rooms[host.room]) != 2 {
		t.Fatal("valid invitation failed")
	}
	h.remove(host)
	if len(h.rooms) != 0 {
		t.Fatal("disconnected pair left open")
	}
	h.remove(guest)
	stale := client("join", "transfer")
	h.add(stale)
	if stale.rejection != 4004 || len(h.rooms) > 0 {
		t.Fatal("spent code became an open room")
	}
}
