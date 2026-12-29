package signaling

import (
	"context"
	"errors"
	"testing"

	mqtt "github.com/eclipse/paho.mqtt.golang"
)

type pendingToken struct{ mqtt.Token }

func (pendingToken) Done() <-chan struct{} { return nil }

func TestCanceledMQTTWait(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	client := &IoTClient{done: ctx.Done()}
	if err := client.wait(pendingToken{}); !errors.Is(err, context.Canceled) {
		t.Fatalf("waiting on outstanding operation returned %v", err)
	}
}
