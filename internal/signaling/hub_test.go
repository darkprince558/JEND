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
