package transport

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/darkprince558/jend/internal/signaling"
	mqtt "github.com/eclipse/paho.mqtt.golang"
	"github.com/pion/webrtc/v3"
)

// WebRTCConnectServer manages a persistent DataChannel between the CLI and a Web Client
type WebRTCConnectServer struct {
	signaler *signaling.IoTClient
	token    string
	mu       sync.Mutex
	pcs      map[string]*webrtc.PeerConnection
	dcs      map[string]*webrtc.DataChannel

	OnMessage func(content string)
	OnFile    func(fileName string, size int64, data []byte)
}

func NewWebRTCConnectServer(signaler *signaling.IoTClient, token string) *WebRTCConnectServer {
	return &WebRTCConnectServer{
		signaler: signaler,
		token:    token,
		pcs:      make(map[string]*webrtc.PeerConnection),
		dcs:      make(map[string]*webrtc.DataChannel),
	}
}

// Run listens for incoming WebRTC offers from web clients (like phones).
func (s *WebRTCConnectServer) Run(ctx context.Context, onReady func()) error {
	topic := fmt.Sprintf("jend/signal/connect-%s", s.token)

	initial, err := mqttWebRTCConfiguration(ctx)
	if err != nil {
		return err
	}
	err = s.signaler.Subscribe(topic, func(client mqtt.Client, msg mqtt.Message) {
		var raw map[string]interface{}
		if err := json.Unmarshal(msg.Payload(), &raw); err != nil {
			return
		}
		msgType, _ := raw["type"].(string)

		switch msgType {
		case "offer":
			var offer sdpMessage
			if err := json.Unmarshal(msg.Payload(), &offer); err == nil {
				go s.handleOffer(ctx, topic, offer, initial)
			}
		case "ice":
			var ice iceMessage
			if err := json.Unmarshal(msg.Payload(), &ice); err == nil {
				s.mu.Lock()
				pc, ok := s.pcs[ice.SessionID]
				s.mu.Unlock()
				if ok && pc != nil {
					_ = pc.AddICECandidate(webrtc.ICECandidateInit{Candidate: ice.Candidate})
				}
			}
		}
	})
	if err != nil {
		return err
	}

	// Publish the invite only after TURN setup and the MQTT subscription.
	if ctx.Err() == nil && onReady != nil {
		onReady()
	}
	<-ctx.Done()

	s.mu.Lock()
	for _, pc := range s.pcs {
		_ = pc.Close()
	}
	s.mu.Unlock()

	return nil
}

func (s *WebRTCConnectServer) handleOffer(ctx context.Context, topic string, offer sdpMessage, initial mqttICEResult) {
	sessionID := offer.SessionID
	pc, err := initial.peer(ctx)
	if err != nil {
		return
	}

	s.mu.Lock()
	s.pcs[sessionID] = pc
	s.mu.Unlock()

	pc.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateFailed || state == webrtc.PeerConnectionStateClosed {
			s.mu.Lock()
			delete(s.pcs, sessionID)
			delete(s.dcs, sessionID)
			s.mu.Unlock()
			_ = pc.Close()
		}
	})

	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c == nil {
			return
		}
		msg := iceMessage{
			Type:      "ice-server",
			Candidate: c.ToJSON().Candidate,
			SessionID: sessionID,
		}
		if c.ToJSON().SDPMid != nil {
			msg.SDPMid = *c.ToJSON().SDPMid
		}
		if c.ToJSON().SDPMLineIndex != nil {
			msg.SDPMIndex = *c.ToJSON().SDPMLineIndex
		}
		payload, _ := json.Marshal(msg)
		_ = s.signaler.Publish(topic, payload)
	})

	// Wait for the data channel to be established
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		s.mu.Lock()
		s.dcs[sessionID] = dc
		s.mu.Unlock()

		var isReceivingFile bool
		var meta fileMetaMessage
		var fileBuffer []byte

		dc.OnMessage(func(msg webrtc.DataChannelMessage) {
			if msg.IsString {
				strData := string(msg.Data)

				if isReceivingFile && strData == "EOF" {
					if s.OnFile != nil && int64(len(fileBuffer)) == meta.Size {
						s.OnFile(meta.Name, meta.Size, fileBuffer)
					}
					isReceivingFile = false
					fileBuffer = nil
					return
				}

				if strings.HasPrefix(strData, "{") {
					var rawMeta fileMetaMessage
					if err := json.Unmarshal(msg.Data, &rawMeta); err == nil && rawMeta.Type == "meta" {
						if rawMeta.IsText {
							if s.OnMessage != nil {
								s.OnMessage(rawMeta.TextPreview)
							}
						} else {
							// This legacy callback holds the entire file in memory.
							if rawMeta.Size < 0 || rawMeta.Size > 64<<20 || s.OnFile == nil {
								isReceivingFile = false
								fileBuffer = nil
								return
							}
							isReceivingFile = true
							meta = rawMeta
							fileBuffer = nil
						}
					}
				}
			} else {
				if isReceivingFile {
					if int64(len(msg.Data)) > meta.Size-int64(len(fileBuffer)) {
						isReceivingFile = false
						fileBuffer = nil
						return
					}
					fileBuffer = append(fileBuffer, msg.Data...)
				}
			}
		})
	})

	_ = pc.SetRemoteDescription(webrtc.SessionDescription{
		Type: webrtc.SDPTypeOffer,
		SDP:  offer.SDP,
	})

	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		_ = pc.Close()
		return
	}
	_ = pc.SetLocalDescription(answer)

	answerMsg := sdpMessage{
		Type:      "answer",
		SDP:       answer.SDP,
		SessionID: sessionID,
	}
	payload, _ := json.Marshal(answerMsg)
	_ = s.signaler.Publish(topic, payload)
}

func (s *WebRTCConnectServer) openChannels() ([]*webrtc.DataChannel, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var channels []*webrtc.DataChannel
	for _, dc := range s.dcs {
		if dc.ReadyState() == webrtc.DataChannelStateOpen {
			channels = append(channels, dc)
		}
	}
	if len(channels) == 0 {
		return nil, fmt.Errorf("no browser connected")
	}
	return channels, nil
}

// SendMessage sends a text message to all connected clients.
func (s *WebRTCConnectServer) SendMessage(content string) error {
	channels, err := s.openChannels()
	if err != nil {
		return err
	}
	metaBytes, err := json.Marshal(fileMetaMessage{Type: "meta", IsText: true, TextPreview: content})
	if err != nil {
		return err
	}
	for _, dc := range channels {
		if err := dc.SendText(string(metaBytes)); err != nil {
			return err
		}
	}
	return nil
}

// SendFile sends a file to all connected clients
func (s *WebRTCConnectServer) SendFile(filePath string) error {
	openDcs, err := s.openChannels()
	if err != nil {
		return err
	}
	file, err := os.Open(filePath)
	if err != nil {
		return err
	}
	defer file.Close()

	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("choose a regular file")
	}
	meta := fileMetaMessage{
		Type:   "meta",
		IsText: false,
		Name:   filepath.Base(filePath),
		Size:   info.Size(),
	}
	metaBytes, err := json.Marshal(meta)
	if err != nil {
		return err
	}

	for _, dc := range openDcs {
		if err := dc.SendText(string(metaBytes)); err != nil {
			return err
		}
	}

	buf := make([]byte, 16*1024)
	for {
		n, err := file.Read(buf)
		if n > 0 {
			for _, dc := range openDcs {
				if err := dc.Send(buf[:n]); err != nil {
					return err
				}
			}
			time.Sleep(1 * time.Millisecond) // primitive rate limit
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}

	for _, dc := range openDcs {
		if err := dc.SendText("EOF"); err != nil {
			return err
		}
	}

	return nil
}
