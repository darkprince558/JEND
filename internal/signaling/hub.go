package signaling

import "regexp"

type BroadcastMsg struct {
	Sender *Client
	Room   string
	Data   []byte
}

type Hub struct {
	rooms      map[string]map[*Client]bool
	unregister chan *Client
	join       chan *Client
	broadcast  chan BroadcastMsg
}

func NewHub() *Hub {
	return &Hub{rooms: make(map[string]map[*Client]bool), unregister: make(chan *Client), join: make(chan *Client), broadcast: make(chan BroadcastMsg)}
}

var validRoom = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")

// The hub owns room membership and send-channel closure. A connection can
// join once. A full room never forwards signaling to a third client.
func (h *Hub) add(c *Client) {
	members := h.rooms[c.room]
	if !validRoom.MatchString(c.room) || len(members) >= 2 {
		close(c.send)
		return
	}
	if members == nil {
		members = make(map[*Client]bool)
		h.rooms[c.room] = members
	}
	members[c] = true
	if len(members) == 2 {
		// The offerer could be either the first or second peer to join.
		for member := range members {
			h.enqueue(member, []byte(`{"type":"peer-joined"}`))
		}
	}
}

func (h *Hub) remove(c *Client) {
	members := h.rooms[c.room]
	if members[c] {
		delete(members, c)
		close(c.send)
		if len(members) == 0 {
			delete(h.rooms, c.room)
		}
	}
}

func (h *Hub) enqueue(c *Client, data []byte) {
	select {
	case c.send <- data:
	default:
		h.remove(c)
	}
}

func (h *Hub) forward(msg BroadcastMsg) {
	members := h.rooms[msg.Room]
	if !members[msg.Sender] {
		return
	}
	for c := range members {
		if c != msg.Sender {
			h.enqueue(c, msg.Data)
		}
	}
}

func (h *Hub) Run() {
	for {
		select {
		case client := <-h.join:
			h.add(client)
		case client := <-h.unregister:
			h.remove(client)
		case message := <-h.broadcast:
			h.forward(message)
		}
	}
}
