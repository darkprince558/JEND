package signaling

import (
	"strings"
	"testing"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

type subscriptionClient struct {
	mqtt.Client
	grant map[string]byte
}

func (s subscriptionClient) Subscribe(string, byte, mqtt.MessageHandler) mqtt.Token {
	return subscriptionToken{grant: s.grant}
}

type subscriptionToken struct {
	mqtt.Token
	grant map[string]byte
}

func (s subscriptionToken) Result() map[string]byte { return s.grant }
func (s subscriptionToken) Error() error            { return nil }
func (s subscriptionToken) Done() <-chan struct{} {
	ch := make(chan struct{})
	close(ch)
	return ch
}

func TestMQTTSubscriptionRequiresBrokerGrant(t *testing.T) {
	const topic = "jend/signal/private-invite"
	for _, tc := range []struct {
		grants map[string]byte
		ok     bool
	}{
		{map[string]byte{topic: 0}, true},
		{map[string]byte{topic: 1}, true},
		{map[string]byte{topic: 0x80}, false},
		{map[string]byte{"different-topic": 1}, false},
		{nil, false},
	} {
		client := IoTClient{client: subscriptionClient{grant: tc.grants}}
		err := client.Subscribe(topic, nil)
		if (err == nil) != tc.ok || (err != nil && strings.Contains(err.Error(), "private-invite")) {
			t.Fatalf("unexpected SUBACK result %v", err)
		}
	}
}
