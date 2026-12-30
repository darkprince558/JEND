package transport

import (
	"context"
	"encoding/json"
	"net"
	"testing"
	"time"

	"github.com/darkprince558/jend/internal/signaling"
	mqtt "github.com/eclipse/paho.mqtt.golang"
	"github.com/pion/ice/v2"
)

// MockSignaler captures MQTT traffic without a network broker.
type MockSignaler struct {
	SubscribeChan chan string
	PublishChan   chan []byte
	Handler       mqtt.MessageHandler
}

func NewMockSignaler() *MockSignaler {
	return &MockSignaler{
		SubscribeChan: make(chan string, 1),
		PublishChan:   make(chan []byte, 10),
	}
}

func (m *MockSignaler) Subscribe(topic string, handler mqtt.MessageHandler) error {
	m.Handler = handler
	m.SubscribeChan <- topic
	return nil
}

func (m *MockSignaler) Publish(topic string, payload []byte) error {
	m.PublishChan <- payload
	return nil
}

func TestP2PManager_SignalFlow(t *testing.T) {
	// 1. Setup
	mockSig := NewMockSignaler()
	code := "test-code"
	mgr := NewP2PManager(mockSig, code, nil)

	// Override Agent creation
	originalFunc := NewAgentFunc
	defer func() { NewAgentFunc = originalFunc }()
	checking := make(chan struct{}, 1)
	NewAgentFunc = func(context.Context, bool, *CustomTurnConfig) (*ice.Agent, error) {
		agent, err := ice.NewAgent(&ice.AgentConfig{
			MulticastDNSMode: ice.MulticastDNSModeDisabled,
			CandidateTypes:   []ice.CandidateType{ice.CandidateTypeHost},
			IPFilter:         func(net.IP) bool { return false },
		})
		if err != nil {
			return nil, err
		}
		err = agent.OnConnectionStateChange(func(state ice.ConnectionState) {
			if state == ice.ConnectionStateChecking {
				checking <- struct{}{}
			}
		})
		return agent, err
	}

	// 2. Start (Establish Connection context)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()

	// Run in goroutine
	done := make(chan error, 1)
	go func() {
		_, err := mgr.EstablishConnection(ctx, true)
		done <- err
	}()

	// 3. Verify Subscription (Wait for channel)
	expectedTopic := "jend/signal/test-code"
	select {
	case topic := <-mockSig.SubscribeChan:
		if topic != expectedTopic {
			t.Errorf("Expected subscription to %s, got %s", expectedTopic, topic)
		}
	case err := <-done:
		t.Fatalf("EstablishConnection returned early: %v", err)
	case <-ctx.Done():
		t.Fatal("Timed out waiting for Subscribe")
	}

	// 4. Verify Initial Offer Publish (Since we are Offerer)
	select {
	case payload := <-mockSig.PublishChan:
		var msg signaling.SignalMessage
		if err := json.Unmarshal(payload, &msg); err != nil {
			t.Errorf("Failed to unmarshal published message: %v", err)
		}
		if msg.Type != signaling.TypeOffer || msg.Ufrag == "" || msg.Pwd == "" {
			t.Errorf("Expected Offer message, got %s", msg.Type)
		}
	case <-ctx.Done():
		t.Fatal("Timed out waiting for Offer Publish")
	}

	// 5. Simulate Incoming Answer
	answerMsg := signaling.SignalMessage{
		Type:  signaling.TypeAnswer,
		Ufrag: "remote-ufrag",
		Pwd:   "remote-pwd",
	}
	payload, _ := json.Marshal(answerMsg)
	mockMsg := &mockMessage{payload: payload}

	// Delivery to the callback alone cannot prove the answer was used.
	// Observe ICE checking the remote credentials before cancellation.
	if mockSig.Handler == nil {
		t.Fatal("missing signal handler")
	}
	mockSig.Handler(nil, mockMsg)
	select {
	case <-checking:
	case err := <-done:
		t.Fatalf("ICE ended before checking the answer: %v", err)
	case <-ctx.Done():
		t.Fatal("answer never reached ICE")
	}
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("connected without any candidates")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ICE did not stop on cancellation")
	}
}

// Helper for MQTT mock
type mockMessage struct {
	payload []byte
}

func (m *mockMessage) Duplicate() bool   { return false }
func (m *mockMessage) Qos() byte         { return 0 }
func (m *mockMessage) Retained() bool    { return false }
func (m *mockMessage) Topic() string     { return "" }
func (m *mockMessage) MessageID() uint16 { return 0 }
func (m *mockMessage) Payload() []byte   { return m.payload }
func (m *mockMessage) Ack()              {}
