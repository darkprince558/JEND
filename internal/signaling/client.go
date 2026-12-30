package signaling

import (
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

const (
	writeWait      = 10 * time.Second
	pongWait       = 60 * time.Second
	pingPeriod     = (pongWait * 9) / 10
	maxMessageSize = 512000
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
	CheckOrigin: func(r *http.Request) bool {
		return true // Allow all origins for the public signaling server
	},
}

// Client is a middleman between the websocket connection and the hub.
type Client struct {
	hub *Hub

	// The websocket connection.
	conn *websocket.Conn

	// Buffered channel of outbound messages.
	send chan []byte

	// The room code this client is currently in
	room      string
	intent    string
	mode      string
	rejection int
}

type wsMessage struct {
	Room    string      `json:"room"`
	Type    string      `json:"type"`
	Intent  string      `json:"intent,omitempty"`
	Mode    string      `json:"mode,omitempty"`
	Payload interface{} `json:"payload"`
}

// readPump pumps messages from the websocket connection to the hub.
func (c *Client) readPump() {
	defer func() {
		c.hub.unregister <- c
		c.conn.Close()
	}()
	c.conn.SetReadLimit(maxMessageSize)
	if err := c.conn.SetReadDeadline(time.Now().Add(pongWait)); err != nil {
		return
	}
	c.conn.SetPongHandler(func(string) error { return c.conn.SetReadDeadline(time.Now().Add(pongWait)) })
	for {
		_, message, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("error: %v", err)
			}
			break
		}

		var msg wsMessage
		if err := json.Unmarshal(message, &msg); err != nil {
			continue
		}

		if len(msg.Room) == 8 && (msg.Mode == "transfer" || c.mode == "transfer") && validRoom.MatchString(msg.Room) {
			msg.Room = strings.ToUpper(msg.Room)
		}
		approval := c.mode == "transfer" && c.intent == "create" && (msg.Type == "approval-pending" || msg.Type == "approval-declined")
		if msg.Type == "join" {
			if c.room != "" || !validRoom.MatchString(msg.Room) {
				return
			}
			c.room = msg.Room
			c.intent, c.mode = msg.Intent, msg.Mode
			c.hub.join <- c
		} else if c.room != "" && msg.Room == c.room && (msg.Type == "offer" || msg.Type == "answer" || msg.Type == "candidate" || approval) {
			// Broadcast message to other peer in the room
			c.hub.broadcast <- BroadcastMsg{
				Sender: c,
				Room:   msg.Room,
				Data:   message,
			}
		}
	}
}

// writePump pumps messages from the hub to the websocket connection.
func (c *Client) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		c.conn.Close()
	}()
	for {
		select {
		case message, ok := <-c.send:
			if err := c.conn.SetWriteDeadline(time.Now().Add(writeWait)); err != nil {
				return
			}
			if !ok {
				// The hub closed the channel.
				var reason []byte
				if c.rejection != 0 {
					reason = websocket.FormatCloseMessage(c.rejection, "")
				}
				_ = c.conn.WriteMessage(websocket.CloseMessage, reason)
				return
			}

			// Each WebSocket frame contains one JSON object, even during ICE bursts.
			if err := c.conn.WriteMessage(websocket.TextMessage, message); err != nil {
				return
			}
		case <-ticker.C:
			if err := c.conn.SetWriteDeadline(time.Now().Add(writeWait)); err != nil {
				return
			}
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

// ServeWs handles websocket requests from the peer.
func ServeWs(hub *Hub, w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Println(err)
		return
	}
	client := &Client{hub: hub, conn: conn, send: make(chan []byte, 256)}

	// Allow collection of memory referenced by the caller by doing all work in new goroutines.
	go client.writePump()
	go client.readPump()
}
